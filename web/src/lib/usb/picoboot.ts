// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A21: Pico (RP2040/RP2350) im BOOTSEL-Modus per WebUSB beschreiben – über die PICOBOOT-Schnittstelle
// der Boot-ROM (wie picotool). Gebraucht am Handy: dort gibt es kein Laufwerk zum Draufziehen.
// Ablauf: UF2 → 4-KB-Sektoren (Lücken mit 0xFF wie die Boot-ROM) → löschen + schreiben → zurücklesen
// und vergleichen → erst dann Neustart. Weicht etwas ab: Abbruch, KEIN Neustart, Board bleibt im
// BOOTSEL und kann sofort noch einmal beschrieben werden. Sektoren außerhalb des UF2 bleiben unberührt.
import { t } from '../i18n';
import type { FlashCallbacks } from './types';

export const PICOBOOT_MAGIC = 0x431fd10b;
/** Befehle (pico-sdk boot/picoboot.h); Bit 7 = Daten kommen vom Board (IN) */
export const PC = {
  EXCLUSIVE_ACCESS: 0x01,
  REBOOT: 0x02,
  FLASH_ERASE: 0x03,
  READ: 0x84,
  WRITE: 0x05,
  EXIT_XIP: 0x06,
  ENTER_CMD_XIP: 0x07,
  REBOOT2: 0x0a,
  GET_INFO: 0x8b,
} as const;
const IF_RESET = 0x41;
const IF_CMD_STATUS = 0x42;

export const FLASH_START = 0x10000000;
export const FLASH_END = 0x11000000; // 16 MB – mehr Flash hat kein unterstütztes Board
export const SECTOR = 4096;

export type PicoChip = 'rp2040' | 'rp2350';
/** USB-PID der Boot-ROM im BOOTSEL-Modus (VID 0x2e8a) */
export const BOOTSEL_PID: Record<number, PicoChip> = { 0x0003: 'rp2040', 0x000f: 'rp2350' };
const FAMILY: Record<number, string> = { 0xe48bff56: 'rp2040', 0xe48bff59: 'rp2350-arm', 0xe48bff5a: 'rp2350-riscv', 0xe48bff57: 'absolute' };
const FAMILY_ABSOLUTE = 0xe48bff57;
const ACCEPTS: Record<PicoChip, string[]> = { rp2040: ['rp2040'], rp2350: ['rp2350-arm', 'rp2350-riscv'] };

const hex = (n: number) => '0x' + n.toString(16).padStart(8, '0');

/** 32-Byte-Befehl: dMagic, dToken, bCmdId, bCmdSize, 2 frei, dTransferLength, 16 Byte Argumente */
export function picoCommand(token: number, id: number, transferLength: number, args: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (args.length > 16) throw new Error('PICOBOOT: args > 16');
  const b = new Uint8Array(32);
  const v = new DataView(b.buffer);
  v.setUint32(0, PICOBOOT_MAGIC, true);
  v.setUint32(4, token >>> 0, true);
  v.setUint8(8, id);
  v.setUint8(9, args.length);
  v.setUint32(12, transferLength >>> 0, true);
  b.set(args, 16);
  return b;
}
/** Argumente als uint32 (LE) – die Boot-ROM prüft bCmdSize genau */
export function u32(...w: number[]): Uint8Array {
  const b = new Uint8Array(4 * w.length);
  const v = new DataView(b.buffer);
  w.forEach((x, i) => v.setUint32(4 * i, x >>> 0, true));
  return b;
}

export interface SectorPlan {
  chip: PicoChip;
  family: string;
  /** aufsteigend, je 4096 Byte, nicht abgedeckte Teile = 0xFF */
  sectors: { addr: number; data: Uint8Array }[];
  /** Nutzdaten aus dem UF2 (ohne Füllbytes) */
  payload: number;
}

/**
 * UF2 → Sektoren für diesen Chip. Wirft (vor jedem Schreiben), wenn die Datei kaputt ist, nicht zum
 * Chip passt oder außerhalb des Flash schreiben will. „absolute“-Blöcke (RP2350-Erratum E10: ein
 * Platzhalter-Block am Anfang) und Blöcke mit „nicht für den Flash“ werden übersprungen.
 */
export function uf2Sectors(data: Uint8Array, chip: PicoChip): SectorPlan {
  if (data.length < 512 || data.length % 512) throw new Error(t('The firmware file is not a valid UF2 file. Nothing was written.'));
  const map = new Map<number, Uint8Array>();
  let family = '';
  let payload = 0;
  for (let o = 0; o < data.length; o += 512) {
    const v = new DataView(data.buffer, data.byteOffset + o, 512);
    if (v.getUint32(0, true) !== 0x0a324655 || v.getUint32(4, true) !== 0x9e5d5157 || v.getUint32(508, true) !== 0x0ab16f30)
      throw new Error(t('The firmware file is not a valid UF2 file. Nothing was written.'));
    const flags = v.getUint32(8, true);
    const addr = v.getUint32(12, true);
    const size = v.getUint32(16, true);
    if (flags & 0x1) continue; // „not main flash“
    if (flags & 0x2000) {
      const fam = v.getUint32(28, true);
      if (fam === FAMILY_ABSOLUTE) continue;
      const name = FAMILY[fam] ?? hex(fam);
      if (!ACCEPTS[chip].includes(name)) throw new Error(t('Wrong board: the board is an {chip}, the firmware is for {family}. Nothing was written.', { chip: chip.toUpperCase(), family: name }));
      family ||= name;
    }
    if (size === 0) continue;
    if (size > 476 || addr < FLASH_START || addr + size > FLASH_END)
      throw new Error(t('The firmware file writes outside the flash ({addr}). Nothing was written.', { addr: hex(addr) }));
    for (let i = 0; i < size; ) {
      const a = addr + i;
      const sec = a - (a % SECTOR);
      let s = map.get(sec);
      if (!s) map.set(sec, (s = new Uint8Array(SECTOR).fill(0xff)));
      const n = Math.min(size - i, sec + SECTOR - a);
      s.set(data.subarray(o + 32 + i, o + 32 + i + n), a - sec);
      i += n;
    }
    payload += size;
  }
  if (!map.size) throw new Error(t('The firmware file contains nothing for the flash. Nothing was written.'));
  const sectors = [...map.entries()].sort((a, b) => a[0] - b[0]).map(([addr, d]) => ({ addr, data: d }));
  return { chip, family: family || chip, sectors, payload };
}

/** Das Stück USBDevice, das PICOBOOT braucht (Tests geben ein nachgebautes Board hinein). */
export type PicoDevice = Pick<
  USBDevice,
  'vendorId' | 'productId' | 'opened' | 'configuration' | 'configurations' | 'open' | 'close' | 'selectConfiguration' | 'claimInterface' | 'releaseInterface' | 'transferIn' | 'transferOut' | 'controlTransferOut' | 'controlTransferIn' | 'clearHalt'
>;

/** Board im BOOTSEL-Modus? Dann Chip, sonst undefined. */
export function bootselChip(dev: Pick<USBDevice, 'vendorId' | 'productId' | 'configuration' | 'configurations'>): PicoChip | undefined {
  if (dev.vendorId !== 0x2e8a) return undefined;
  const chip = BOOTSEL_PID[dev.productId];
  return chip && picobootInterface(dev) ? chip : undefined;
}
function picobootInterface(dev: Pick<USBDevice, 'configuration' | 'configurations'>) {
  const ifs = dev.configuration?.interfaces ?? dev.configurations?.[0]?.interfaces ?? [];
  return ifs.find((i) => i.alternates[0]?.interfaceClass === 0xff && i.alternates[0].endpoints.filter((e) => e.type === 'bulk').length >= 2);
}

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<T>((_, rej) => (timer = setTimeout(() => rej(Object.assign(new Error(t('The board does not answer ({what}).', { what })), { timeout: true })), ms))),
  ]).finally(() => clearTimeout(timer));
}

export class Picoboot {
  private token = 1;
  private iface = -1;
  private epIn = 0;
  private epOut = 0;
  constructor(
    readonly dev: PicoDevice,
    private timeoutMs = 10_000,
  ) {}

  async open() {
    const d = this.dev;
    if (!d.opened) await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    const i = picobootInterface(d);
    if (!i) throw new Error(t('This Pico is not in BOOTSEL mode (no PICOBOOT interface).'));
    this.iface = i.interfaceNumber;
    const eps = i.alternates[0].endpoints;
    this.epIn = eps.find((e) => e.direction === 'in' && e.type === 'bulk')!.endpointNumber;
    this.epOut = eps.find((e) => e.direction === 'out' && e.type === 'bulk')!.endpointNumber;
    await d.claimInterface(this.iface);
    await this.reset();
  }

  /** Schnittstelle zurücksetzen (nach einem Fehler/Abbruch hängt sonst ein Endpunkt) */
  async reset() {
    await this.dev.controlTransferOut({ requestType: 'vendor', recipient: 'interface', request: IF_RESET, value: 0, index: this.iface });
    await this.dev.clearHalt('in', this.epIn).catch(() => undefined);
    await this.dev.clearHalt('out', this.epOut).catch(() => undefined);
  }

  async close() {
    await this.dev.releaseInterface(this.iface).catch(() => undefined);
    await this.dev.close().catch(() => undefined);
  }

  private async fail(name: string): Promise<never> {
    let code = -1;
    try {
      const r = await this.dev.controlTransferIn({ requestType: 'vendor', recipient: 'interface', request: IF_CMD_STATUS, value: 0, index: this.iface }, 16);
      if (r.data && r.data.byteLength >= 8) code = r.data.getUint32(4, true);
    } catch {
      /* Status nicht lesbar */
    }
    await this.reset().catch(() => undefined);
    throw new Error(t('The board refused the command {cmd} (status {code}).', { cmd: name, code }));
  }

  /**
   * Ein Befehl mit optionaler Datenphase und Quittung. N3: Antwortet das Board nicht rechtzeitig, bleibt
   * der USB-Transfer sonst offen – dann Schnittstelle zurücksetzen (bricht ihn in der Boot-ROM ab);
   * flashPicoboot gibt danach die Schnittstelle frei und schließt das Gerät (bricht ihn im Browser ab).
   */
  async cmd(name: string, id: number, args?: Uint8Array, data?: { out?: Uint8Array; inLen?: number }, ms = this.timeoutMs): Promise<DataView | undefined> {
    try {
      return await this.cmdRaw(name, id, args, data, ms);
    } catch (e) {
      if ((e as { timeout?: boolean }).timeout) await this.reset().catch(() => undefined);
      throw e;
    }
  }

  private async cmdRaw(name: string, id: number, args: Uint8Array | undefined, data: { out?: Uint8Array; inLen?: number } | undefined, ms: number): Promise<DataView | undefined> {
    const len = data?.out?.length ?? data?.inLen ?? 0;
    const d = this.dev;
    let r = await within(d.transferOut(this.epOut, picoCommand(this.token++, id, len, args) as BufferSource), ms, name);
    if (r.status !== 'ok') return this.fail(name);
    let res: DataView | undefined;
    if (id & 0x80) {
      if (len) {
        const ri = await within(d.transferIn(this.epIn, len), ms, name);
        if (ri.status !== 'ok' || !ri.data) return this.fail(name);
        res = ri.data;
      }
      r = await within(d.transferOut(this.epOut, new Uint8Array(0)), ms, name);
      if (r.status !== 'ok') return this.fail(name);
    } else {
      if (len) {
        r = await within(d.transferOut(this.epOut, data!.out! as BufferSource), ms, name);
        if (r.status !== 'ok') return this.fail(name);
      }
      const ack = await within(d.transferIn(this.epIn, 64), ms, name);
      if (ack.status !== 'ok') return this.fail(name);
    }
    return res;
  }

  exclusive = () => this.cmd('EXCLUSIVE_ACCESS', PC.EXCLUSIVE_ACCESS, Uint8Array.of(1));
  exitXip = () => this.cmd('EXIT_XIP', PC.EXIT_XIP);
  enterCmdXip = () => this.cmd('ENTER_CMD_XIP', PC.ENTER_CMD_XIP);
  erase = (addr: number, size: number) => this.cmd('FLASH_ERASE', PC.FLASH_ERASE, u32(addr, size), undefined, 30_000);
  write = (addr: number, data: Uint8Array) => this.cmd('WRITE', PC.WRITE, u32(addr, data.length), { out: data });
  read = async (addr: number, size: number) => {
    const v = (await this.cmd('READ', PC.READ, u32(addr, size), { inLen: size }))!;
    // N1: der DataView kann in einem größeren Puffer liegen – genau seinen Ausschnitt kopieren
    return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
  };

  /** Neustart in die Firmware. RP2040: REBOOT (pc 0 = normal, sp Ende SRAM); RP2350: REBOOT2 (normal). */
  async reboot(chip: PicoChip) {
    // Das Board startet ggf. schon vor der Quittung neu → Fehler beim Quittieren sind hier Erfolg
    const p = chip === 'rp2040' ? this.cmd('REBOOT', PC.REBOOT, u32(0, 0x20042000, 500)) : this.cmd('REBOOT2', PC.REBOOT2, u32(0, 500, 0, 0));
    await p.catch(() => undefined);
  }
}

/** Liest zurück; gibt die erste abweichende Adresse zurück (oder undefined). */
function firstDiff(want: Uint8Array, got: Uint8Array, base: number): number | undefined {
  if (got.length < want.length) return base + got.length;
  for (let i = 0; i < want.length; i++) if (want[i] !== got[i]) return base + i;
  return undefined;
}

/**
 * UF2 per PICOBOOT schreiben, prüfen, neu starten. Das Board muss im BOOTSEL-Modus sein.
 * Wirft bei falschem Chip/kaputter Datei, bevor etwas gelöscht wird.
 */
export async function flashPicoboot(dev: PicoDevice, uf2: Uint8Array, cb: FlashCallbacks, opts: { timeoutMs?: number; expect?: PicoChip } = {}): Promise<void> {
  const chip = bootselChip(dev);
  if (!chip) throw new Error(t('This Pico is not in BOOTSEL mode (no PICOBOOT interface).'));
  // A21 M1: Familie wie beim ersten Verbinden in diesem Dialog – sonst ist es ein anderes Board
  if (opts.expect && opts.expect !== chip)
    throw new Error(t('This is not the board from the first connection ({chip} instead of {expect}). Nothing was written. For another board on purpose: close this window and open it again.', { chip: chip.toUpperCase(), expect: opts.expect.toUpperCase() }));
  const plan = uf2Sectors(uf2, chip);
  cb.log(t('UF2 for {family}: {n} sectors of 4 KB', { family: plan.family, n: plan.sectors.length }));
  const pb = new Picoboot(dev, opts.timeoutMs);
  await pb.open();
  try {
    await pb.exclusive();
    // XIP-Umschaltung: RP2040 braucht sie, die RP2350-Boot-ROM erledigt das selbst – ein Nein hier ist kein Fehler
    await pb.exitXip().catch((e) => cb.log(`EXIT_XIP: ${(e as Error).message}`));
    const total = plan.sectors.length * 2; // schreiben + prüfen
    let step = 0;
    cb.status(t('Writing …'));
    for (const s of plan.sectors) {
      await pb.erase(s.addr, SECTOR);
      await pb.write(s.addr, s.data);
      cb.progress(++step, total);
    }
    cb.status(t('Checking …'));
    await pb.enterCmdXip().catch((e) => cb.log(`ENTER_CMD_XIP: ${(e as Error).message}`));
    for (const s of plan.sectors) {
      const diff = firstDiff(s.data, await pb.read(s.addr, SECTOR), s.addr);
      if (diff !== undefined)
        throw new Error(t('Verification failed at {addr}: the flash does not match the firmware file. The board stays in BOOTSEL mode – flash again right away.', { addr: hex(diff) }));
      cb.progress(++step, total);
    }
    cb.log(t('Written and verified, restarting …'));
    await pb.reboot(chip);
  } finally {
    await pb.close();
  }
}

