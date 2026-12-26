// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.26: Arduino Due (SAM3X8E) über SAM-BA im ROM – wie bossac, aber ohne Applet:
// Wörter mit „W“ in den Seitenpuffer des Flash-Controllers (EEFC), dann „Seite löschen + schreiben“,
// zurücklesen mit „w“, Boot-Bit GPNVM1 setzen (Start aus dem Flash), Neustart. Funktioniert gleich über
// den Programming Port (16U2 → UART) und den Native-USB-Port (SAM-BA als USB-CDC).
import { t } from '../i18n';
import { SerialIO, sleep } from './serialio';
import type { FlashCallbacks, Plan } from './types';

const FLASH = 0x80000;
const PAGE = 256;
const BANK = 0x40000; // SAM3X8E: zwei Bänke à 256 KB, jede mit eigenem EEFC
const EEFC = [0x400e0a00, 0x400e0c00]; // FMR, +4 FCR, +8 FSR
const CHIPID = 0x400e0940;
const RSTC_CR = 0x400e1a00;
const FLASH_SIZE: Record<number, number> = { 0x9: 256 * 1024, 0xa: 512 * 1024 };

const h8 = (n: number) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
const enc = (s: string) => new TextEncoder().encode(s);
const W = (addr: number, v: number) => `W${h8(addr)},${h8(v)}#`;
const R = (addr: number) => `w${h8(addr)},4#`;
const le = (b: number[], i = 0) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

/** Chip-Kennung prüfen: SAM3X/SAM3A (Architektur 0x83–0x86). Gibt die Flash-Größe zurück. */
export function samChip(cidr: number) {
  const arch = (cidr >>> 20) & 0xff;
  if (arch < 0x83 || arch > 0x86) return undefined;
  return FLASH_SIZE[(cidr >>> 8) & 0xf] ?? 512 * 1024;
}

/**
 * Port muss SAM-BA sein: Programming Port nach dem 1200-Baud-Reset (16U2 löscht den Chip, SAM-BA startet),
 * Native-Port: das neu aufgetauchte SAM-BA-Gerät (03eb:6124).
 */
export async function flashSam(port: SerialPort, plan: Plan, files: Record<string, Uint8Array>, cb: FlashCallbacks) {
  const data = files[plan.files[0].file];
  const io = new SerialIO(port);
  await io.open(115200);
  try {
    const word = async (addr: number) => {
      await io.write(enc(R(addr)));
      return le(await io.read(4, 1000));
    };
    // Verbinden: „N#“ = Binärmodus, Antwort „\n\r“. Nach dem Löschen braucht SAM-BA einen Moment.
    let ok = false;
    for (let i = 0; i < 12 && !ok; i++) {
      try {
        await io.drain(30);
        await io.write(enc('N#'));
        const r = await io.read(2, 400);
        ok = r[0] === 0x0a && r[1] === 0x0d;
      } catch {
        await sleep(200);
      }
    }
    if (!ok) throw new Error(t('No SAM-BA bootloader found. Plug in the Due again and retry.'));
    const cidr = await word(CHIPID);
    const size = samChip(cidr);
    cb.log(t('Chip ID {id}', { id: h8(cidr) }));
    if (!size) throw new Error(t('Wrong board: chip ID {id} is not a SAM3X (Arduino Due). Nothing was written.', { id: h8(cidr) }));
    if (data.length > size) throw new Error(t('Firmware is larger than the flash ({size})', { size: `${size / 1024} KB` }));

    for (const e of EEFC) await io.write(enc(W(e, 0x600))); // 6 Wartezyklen (wie bossac), sicher bei 84 MHz
    const fsr = async (bank: number) => {
      const end = Date.now() + 3000;
      for (;;) {
        const s = await word(EEFC[bank] + 8);
        if (s & 0x6) throw new Error(t('Flash controller reports error 0x{code}', { code: (s & 0x6).toString(16) }));
        if (s & 1) return;
        if (Date.now() > end) throw new Error(t('Timeout – no answer from the board'));
      }
    };
    const pages = Math.ceil(data.length / PAGE);
    const padded = new Uint8Array(pages * PAGE).fill(0xff);
    padded.set(data);
    const dv = new DataView(padded.buffer);

    cb.status(t('Writing …'));
    for (let p = 0; p < pages; p++) {
      const off = p * PAGE;
      const bank = off < BANK ? 0 : 1;
      let s = '';
      for (let i = 0; i < PAGE; i += 4) s += W(FLASH + off + i, dv.getUint32(off + i, true));
      // EWP (0x03) = Seite löschen und schreiben; Seitennummer je Bank
      s += W(EEFC[bank] + 4, 0x5a000000 | (((off % BANK) / PAGE) << 8) | 0x03);
      await io.write(enc(s));
      await fsr(bank);
      cb.progress(off + PAGE, padded.length * 2);
    }

    cb.status(t('Verifying …'));
    // Wortweise einzeln lesen: SAM-BA liest die UART ohne FIFO; mehrere Lesebefehle am Stück
    // gehen verloren, während es die Antwort sendet (Programming Port über den 16U2).
    for (let off = 0; off < padded.length; off += 4) {
      const got = await word(FLASH + off);
      const want = dv.getUint32(off, true);
      if (got !== want) {
        let i = 0;
        while (i < 3 && ((got >>> (i * 8)) & 0xff) === padded[off + i]) i++;
        throw new Error(t('Verification failed at address 0x{addr}', { addr: (off + i).toString(16) }));
      }
      if (off % PAGE === 0) cb.progress(padded.length + off + PAGE, padded.length * 2);
    }

    // GPNVM1 setzen (SGPB 0x0B, Bit 1) → Start aus dem Flash statt aus dem ROM
    await io.write(enc(W(EEFC[0] + 4, 0x5a000000 | (1 << 8) | 0x0b)));
    await fsr(0);
    cb.log(t('{n} bytes written and verified', { n: data.length }));
    // Neustart (Prozessor + Peripherie + Reset-Leitung); danach antwortet SAM-BA nicht mehr
    await io.write(enc(W(RSTC_CR, 0xa500000d))).catch(() => undefined);
    await sleep(100);
  } finally {
    await io.close();
  }
}
