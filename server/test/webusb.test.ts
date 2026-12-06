// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A21 Handy-Flashen: PICOBOOT (mit nachgebautem Board), UF2 → Sektoren, Weg-Wahl nach VID/PID,
// 1200-Baud-Reset, Board nach Re-Enumerate wiederfinden, Weg-Entscheidung PC/Handy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { picoCommand, u32, uf2Sectors, flashPicoboot, bootselChip, PC, PICOBOOT_MAGIC, FLASH_START, SECTOR } from '../../web/src/lib/usb/picoboot.js';
import { usbKind, waitUsb, sameBoard, reacquire } from '../../web/src/lib/usb/webusb.js';
import { decideUsb } from '../../web/src/lib/usb/support.js';
import { touch1200 } from '../../web/src/lib/usb/pico.js';
import { setLangSource } from '../../web/src/lib/i18n.js';

setLangSource(() => 'de'); // deutsche Meldungen prüfen (deckt die Übersetzung mit ab)

const FAM = { rp2040: 0xe48bff56, arm: 0xe48bff59, abs: 0xe48bff57 };

/** UF2-Block (512 Byte) */
function block(addr: number, payload: Uint8Array, family: number | null, no: number, total: number, flags = 0) {
  const b = new Uint8Array(512);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x0a324655, true);
  v.setUint32(4, 0x9e5d5157, true);
  v.setUint32(8, flags | (family !== null ? 0x2000 : 0), true);
  v.setUint32(12, addr, true);
  v.setUint32(16, payload.length, true);
  v.setUint32(20, no, true);
  v.setUint32(24, total, true);
  v.setUint32(28, family ?? 0, true);
  b.set(payload, 32);
  v.setUint32(508, 0x0ab16f30, true);
  return b;
}
function uf2(blocks: Uint8Array[]) {
  const out = new Uint8Array(blocks.length * 512);
  blocks.forEach((b, i) => out.set(b, i * 512));
  return out;
}
const fill = (n: number, start: number) => Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);
const cb = () => {
  const logs: string[] = [];
  return { logs, log: (s: string) => logs.push(s), status: (s: string) => logs.push(s), progress: () => undefined };
};

// ---------- Befehls-Kodierung ----------
test('PICOBOOT-Befehl: 32 Byte, Magic, Token, Id, Argumentlänge, Transferlänge', () => {
  const c = picoCommand(7, PC.WRITE, 4096, u32(0x10001000, 4096));
  const v = new DataView(c.buffer);
  assert.equal(c.length, 32);
  assert.equal(v.getUint32(0, true), PICOBOOT_MAGIC);
  assert.equal(v.getUint32(4, true), 7);
  assert.equal(c[8], 0x05);
  assert.equal(c[9], 8); // bCmdSize genau – die Boot-ROM prüft das
  assert.equal(v.getUint32(12, true), 4096);
  assert.equal(v.getUint32(16, true), 0x10001000);
  assert.equal(v.getUint32(20, true), 4096);
  assert.equal(picoCommand(1, PC.EXCLUSIVE_ACCESS, 0, Uint8Array.of(1))[9], 1);
  assert.equal(picoCommand(1, PC.EXIT_XIP, 0)[9], 0);
});

// ---------- UF2 → Sektoren ----------
test('UF2 → Sektoren: absolute-Block (E10) übersprungen, Lücken 0xFF, Reihenfolge', () => {
  const f = uf2([
    block(0x10ffff00, new Uint8Array(256).fill(0xef), FAM.abs, 0, 1),
    block(0x10001000, fill(256, 1), FAM.arm, 0, 3),
    block(0x10000000, fill(256, 0), FAM.arm, 1, 3),
    block(0x10000100, fill(256, 100), FAM.arm, 2, 3),
  ]);
  const p = uf2Sectors(f, 'rp2350');
  assert.equal(p.family, 'rp2350-arm');
  assert.deepEqual(p.sectors.map((s) => s.addr), [0x10000000, 0x10001000]);
  assert.equal(p.payload, 768);
  const s0 = p.sectors[0].data;
  assert.equal(s0.length, SECTOR);
  assert.deepEqual([...s0.subarray(0, 256)], [...fill(256, 0)]);
  assert.deepEqual([...s0.subarray(256, 512)], [...fill(256, 100)]);
  assert.ok(s0.subarray(512).every((b) => b === 0xff), 'nicht abgedeckter Rest = 0xFF');
});

test('UF2 → Sektoren: Block über eine Sektorgrenze, „nicht Flash“-Block übersprungen', () => {
  // Inhalt 1, 2, … 255, 0 – so ist das letzte Block-Byte (0) von der 0xFF-Lücke unterscheidbar
  const f = uf2([block(0x10000f80, fill(256, 1), FAM.rp2040, 0, 2), block(0x20000000, fill(64, 0), FAM.rp2040, 1, 2, 0x1)]);
  const p = uf2Sectors(f, 'rp2040');
  assert.deepEqual(p.sectors.map((s) => s.addr), [0x10000000, 0x10001000]);
  assert.equal(p.sectors[0].data[0xf80], 1);
  assert.equal(p.sectors[0].data[0xfff], 0x80);
  assert.equal(p.sectors[1].data[0], 0x81);
  assert.equal(p.sectors[1].data[0x7f], 0); // letztes Byte des Blocks
  assert.equal(p.sectors[1].data[0x80], 0xff); // Lücke
});

test('UF2 → Sektoren: falscher Chip, außerhalb des Flash, kaputt, leer → Fehler vor dem Schreiben', () => {
  const rp2040 = uf2([block(0x10000000, fill(256, 0), FAM.rp2040, 0, 1)]);
  assert.throws(() => uf2Sectors(rp2040, 'rp2350'), /Falsches Board.*RP2350.*rp2040/);
  assert.throws(() => uf2Sectors(uf2([block(0x20000000, fill(256, 0), FAM.rp2040, 0, 1)]), 'rp2040'), /außerhalb des Flash.*0x20000000/);
  const bad = uf2([block(0x10000000, fill(256, 0), FAM.rp2040, 0, 1)]);
  bad[508] = 0;
  assert.throws(() => uf2Sectors(bad, 'rp2040'), /kein gültiges UF2/);
  assert.throws(() => uf2Sectors(uf2([block(0x10ffff00, fill(256, 0), FAM.abs, 0, 1)]), 'rp2350'), /nichts für den Flash/);
});

// ---------- Weg nach VID/PID ----------
const cdcIfaces = { interfaces: [{ interfaceNumber: 0, alternates: [{ interfaceClass: 2, endpoints: [] }] }, { interfaceNumber: 1, alternates: [{ interfaceClass: 10, endpoints: [] }] }] };
const bootIfaces = {
  interfaces: [
    { interfaceNumber: 0, alternates: [{ interfaceClass: 8, endpoints: [] }] },
    { interfaceNumber: 1, alternates: [{ interfaceClass: 0xff, endpoints: [{ direction: 'out', type: 'bulk', endpointNumber: 3 }, { direction: 'in', type: 'bulk', endpointNumber: 4 }] }] },
  ],
};
const desc = (vendorId: number, productId: number, conf: unknown = null) => ({ vendorId, productId, configuration: conf, configurations: conf ? [conf] : [] }) as unknown as USBDevice;

test('Weg-Wahl: CH340, USB-JTAG, Pico, BOOTSEL; CP210x/FTDI/CH343 nicht unterstützt', () => {
  assert.equal(usbKind(desc(0x1a86, 0x7523)).kind, 'ch34x');
  assert.equal(usbKind(desc(0x303a, 0x1001, cdcIfaces)).kind, 'cdc');
  assert.equal(usbKind(desc(0x2e8a, 0x1029, cdcIfaces)).kind, 'cdc'); // Pico2 mit arduino-pico
  assert.deepEqual(usbKind(desc(0x2e8a, 0x000f, bootIfaces)), { kind: 'bootsel', chip: 'rp2350' });
  assert.deepEqual(usbKind(desc(0x2e8a, 0x0003, bootIfaces)), { kind: 'bootsel', chip: 'rp2040' });
  assert.equal(bootselChip(desc(0x2e8a, 0x000f, cdcIfaces)), undefined, 'BOOTSEL-PID ohne PICOBOOT-Schnittstelle');
  for (const [v, p] of [[0x10c4, 0xea60], [0x0403, 0x6001], [0x1a86, 0x55d3]]) {
    const k = usbKind(desc(v, p));
    assert.equal(k.kind, 'unsupported');
    assert.match((k as { reason: string }).reason, /Handy/);
  }
  assert.equal(usbKind(desc(0x303a, 0x0002)).kind, 'unsupported'); // ohne CDC
});

// ---------- nachgebautes Board im BOOTSEL ----------
type Opt = { pid?: number; corruptAt?: number; stall?: number; dropXip?: boolean };
function fakePico(o: Opt = {}) {
  const flash = new Uint8Array(0x20000).fill(0xaa); // alte Firmware
  const cmds: { id: number; args: number[] }[] = [];
  let pendingOut: { addr: number; len: number } | null = null;
  let pendingIn: Uint8Array | null = null;
  let ackOut = false;
  let ackIn = false;
  const state = { opened: false, claimed: -1, released: false, closed: false, resets: 0 };
  const ok = (data?: Uint8Array) => ({ status: 'ok' as const, data: data ? new DataView(data.buffer, data.byteOffset, data.length) : new DataView(new ArrayBuffer(0)), bytesWritten: 0 });
  const dev = {
    vendorId: 0x2e8a,
    productId: o.pid ?? 0x000f,
    get opened() {
      return state.opened;
    },
    configuration: bootIfaces,
    configurations: [bootIfaces],
    open: async () => void (state.opened = true),
    close: async () => void ((state.opened = false), (state.closed = true)),
    selectConfiguration: async () => undefined,
    claimInterface: async (n: number) => void (state.claimed = n),
    releaseInterface: async () => void (state.released = true),
    clearHalt: async () => undefined,
    controlTransferOut: async (s: { request: number }) => {
      if (s.request === 0x41) state.resets++;
      return { status: 'ok', bytesWritten: 0 };
    },
    controlTransferIn: async () => {
      const b = new Uint8Array(16);
      new DataView(b.buffer).setUint32(4, 5, true);
      return ok(b);
    },
    transferOut: async (ep: number, data: Uint8Array) => {
      assert.equal(ep, 3);
      const d = new Uint8Array(data as ArrayBufferLike as ArrayBuffer);
      if (pendingOut) {
        const at = pendingOut.addr - FLASH_START;
        flash.set(d, at);
        if (o.corruptAt !== undefined && o.corruptAt >= pendingOut.addr && o.corruptAt < pendingOut.addr + d.length) flash[o.corruptAt - FLASH_START] ^= 0xff;
        pendingOut = null;
        ackIn = true;
        return ok();
      }
      if (d.length === 0) {
        assert.ok(ackOut, 'Quittung OUT nur nach IN-Befehl');
        ackOut = false;
        return ok();
      }
      const v = new DataView(d.buffer, d.byteOffset, d.length);
      assert.equal(d.length, 32);
      assert.equal(v.getUint32(0, true), PICOBOOT_MAGIC);
      const id = d[8];
      const args = [0, 1, 2, 3].map((k) => v.getUint32(16 + 4 * k, true));
      cmds.push({ id, args });
      if (id === o.stall || (o.dropXip && (id === PC.EXIT_XIP || id === PC.ENTER_CMD_XIP))) return { status: 'stall' as const, bytesWritten: 0 };
      const len = v.getUint32(12, true);
      if (id === PC.FLASH_ERASE) flash.fill(0xff, args[0] - FLASH_START, args[0] - FLASH_START + args[1]);
      if (id === PC.WRITE) pendingOut = { addr: args[0], len };
      else if (id === PC.READ) pendingIn = flash.slice(args[0] - FLASH_START, args[0] - FLASH_START + args[1]);
      else if (id & 0x80) pendingIn = new Uint8Array(len);
      else ackIn = true;
      return ok();
    },
    transferIn: async (ep: number) => {
      assert.equal(ep, 4);
      if (pendingIn) {
        const d = pendingIn;
        pendingIn = null;
        ackOut = true;
        return ok(d);
      }
      assert.ok(ackIn, 'Quittung IN erwartet');
      ackIn = false;
      return ok();
    },
  };
  return { dev: dev as unknown as USBDevice, flash, cmds, state };
}

const twoSectors = (fam = FAM.arm) => uf2([block(0x10000000, fill(256, 0), fam, 0, 3), block(0x10000100, fill(256, 9), fam, 1, 3), block(0x10002000, fill(256, 50), fam, 2, 3)]);

test('PICOBOOT: schreiben, zurücklesen, REBOOT2 (RP2350); fremde Sektoren unberührt', async () => {
  const b = fakePico();
  const c = cb();
  await flashPicoboot(b.dev, twoSectors(), c);
  const ids = b.cmds.map((x) => x.id);
  assert.deepEqual(ids, [PC.EXCLUSIVE_ACCESS, PC.EXIT_XIP, PC.FLASH_ERASE, PC.WRITE, PC.FLASH_ERASE, PC.WRITE, PC.ENTER_CMD_XIP, PC.READ, PC.READ, PC.REBOOT2]);
  assert.deepEqual(b.cmds.filter((x) => x.id === PC.FLASH_ERASE).map((x) => x.args.slice(0, 2)), [[0x10000000, 4096], [0x10002000, 4096]]);
  assert.deepEqual(b.cmds.at(-1)!.args, [0, 500, 0, 0]);
  assert.deepEqual([...b.flash.subarray(0, 256)], [...fill(256, 0)]);
  assert.ok(b.flash.subarray(512, 4096).every((x) => x === 0xff), 'Lücke im Sektor = 0xFF');
  assert.ok(b.flash.subarray(0x1000, 0x2000).every((x) => x === 0xaa), 'Sektor ohne UF2-Daten nicht angefasst');
  assert.ok(b.flash.subarray(0x3000).every((x) => x === 0xaa), 'Rest nicht angefasst');
  assert.equal(b.state.claimed, 1);
  assert.ok(b.state.resets >= 1, 'Schnittstelle zuerst zurückgesetzt');
  assert.ok(b.state.released && b.state.closed);
  assert.ok(c.logs.some((l) => /geschrieben und geprüft/i.test(l)));
});

test('PICOBOOT: RP2040 → REBOOT (pc 0, sp Ende SRAM, 500 ms); sonst gleicher Weg', async () => {
  const b = fakePico({ pid: 0x0003 });
  await flashPicoboot(b.dev, twoSectors(FAM.rp2040), cb());
  const ids = b.cmds.map((x) => x.id);
  assert.deepEqual(ids, [PC.EXCLUSIVE_ACCESS, PC.EXIT_XIP, PC.FLASH_ERASE, PC.WRITE, PC.FLASH_ERASE, PC.WRITE, PC.ENTER_CMD_XIP, PC.READ, PC.READ, PC.REBOOT]);
  assert.deepEqual(b.cmds.at(-1)!.args.slice(0, 3), [0, 0x20042000, 500]);
});

test('PICOBOOT: Rücklese weicht ab → Abbruch mit Adresse, KEIN Neustart, Board freigegeben', async () => {
  const b = fakePico({ corruptAt: 0x10002010 });
  await assert.rejects(flashPicoboot(b.dev, twoSectors(), cb()), /Prüfung.*0x10002010.*BOOTSEL/);
  assert.ok(!b.cmds.some((x) => x.id === PC.REBOOT || x.id === PC.REBOOT2), 'kein Neustart');
  assert.ok(b.state.released && b.state.closed, 'nochmal versuchen möglich');
});

test('PICOBOOT: Board lehnt Löschen ab → Fehler mit Status, kein Neustart', async () => {
  const b = fakePico({ stall: PC.FLASH_ERASE });
  await assert.rejects(flashPicoboot(b.dev, twoSectors(), cb()), /FLASH_ERASE.*Status 5/);
  assert.ok(!b.cmds.some((x) => x.id === PC.REBOOT2));
  assert.ok(b.state.resets >= 2, 'nach dem Fehler Schnittstelle zurückgesetzt');
});

test('PICOBOOT: XIP-Umschaltung abgelehnt → nur Hinweis im Log, Schreiben geht weiter', async () => {
  const b = fakePico({ dropXip: true });
  const c = cb();
  await flashPicoboot(b.dev, twoSectors(), c);
  assert.equal(b.cmds.at(-1)!.id, PC.REBOOT2);
  assert.ok(c.logs.some((l) => /EXIT_XIP/.test(l)));
});

test('PICOBOOT: falscher Chip → Fehler, bevor das Board geöffnet wird', async () => {
  const b = fakePico({ pid: 0x000f });
  await assert.rejects(flashPicoboot(b.dev, twoSectors(FAM.rp2040), cb()), /Falsches Board/);
  assert.equal(b.cmds.length, 0);
  assert.equal(b.state.opened, false);
});

// ---------- 1200-Baud-Reset ----------
test('1200 Baud: „transfer error“ (Board startet schon neu) zählt als Erfolg, „belegt“ nicht', async () => {
  const port = (open: () => Promise<void>) => ({ open, setSignals: async () => undefined, close: async () => undefined }) as unknown as SerialPort;
  await touch1200(port(async () => Promise.reject(new Error("Error setting up device: NetworkError: Failed to execute 'controlTransferOut' on 'USBDevice': A transfer error has occurred."))));
  const busy = Object.assign(new Error('The port is already open.'), { name: 'InvalidStateError' });
  await assert.rejects(touch1200(port(async () => Promise.reject(busy))), /already open/);
  let closed = false;
  await touch1200({ open: async () => undefined, setSignals: async () => undefined, close: async () => void (closed = true) } as unknown as SerialPort);
  assert.ok(closed);
});

// ---------- Board wiederfinden (Re-Enumerate) ----------
function fakeUsb() {
  let list: USBDevice[] = [];
  const handlers = new Set<(e: unknown) => void>();
  return {
    set: (l: USBDevice[]) => void (list = l),
    connect: (d: USBDevice) => {
      list = [...list, d];
      for (const h of handlers) h({ device: d });
    },
    usb: {
      getDevices: async () => list,
      addEventListener: (_: string, h: (e: unknown) => void) => void handlers.add(h),
      removeEventListener: (_: string, h: (e: unknown) => void) => void handlers.delete(h),
    } as unknown as USB,
    handlers,
  };
}

test('Wiederfinden: connect-Event mit gleichem Board, fremdes Board ignoriert, Zeitlimit', async () => {
  const old = { vendorId: 0x303a, productId: 0x1001, serialNumber: 'A' } as USBDevice;
  const f = fakeUsb();
  const p = waitUsb(sameBoard(old), 2000, f.usb);
  await new Promise((r) => setTimeout(r, 20));
  f.connect({ vendorId: 0x303a, productId: 0x1001, serialNumber: 'B' } as USBDevice); // anderes Board
  const neu = { vendorId: 0x303a, productId: 0x1001, serialNumber: 'A' } as USBDevice;
  f.connect(neu);
  assert.equal(await p, neu);
  assert.equal(f.handlers.size, 0, 'Listener wieder entfernt');
  const g = fakeUsb();
  assert.equal(await waitUsb(sameBoard(old), 150, g.usb), undefined);
  g.set([neu]);
  assert.equal(await waitUsb(sameBoard(old), 150, g.usb), neu, 'schon da → sofort');
});

test('Neu verbinden am PC (Web Serial): alter Port, sonst der einzige neue mit gleicher VID/PID', async () => {
  const mk = (pid: number) => ({ getInfo: () => ({ usbVendorId: 0x303a, usbProductId: pid }) }) as unknown as SerialPort;
  const old = mk(0x1001);
  let ports: SerialPort[] = [old];
  const nav = { serial: { getPorts: async () => ports } };
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
  try {
    assert.equal(await reacquire(old, 500), old);
    const neu = mk(0x1001);
    ports = [neu, mk(0x0002)];
    assert.equal(await reacquire(old, 500), neu);
    ports = [mk(0x1001), mk(0x1001)];
    assert.equal(await reacquire(old, 400), undefined, 'zwei gleiche → nicht raten');
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
});

// ---------- PC oder Handy ----------
test('Weg: PC → Web Serial, Android → WebUSB, ohne HTTPS Hinweis, Rahmen ohne „usb“ → neuer Tab', () => {
  const base = { secure: true, inFrame: false, serial: true, usb: true, android: false };
  assert.deepEqual(decideUsb(base), { ok: true, mode: 'serial' });
  assert.deepEqual(decideUsb({ ...base, android: true }), { ok: true, mode: 'webusb' });
  assert.deepEqual(decideUsb({ ...base, serial: false }), { ok: true, mode: 'webusb' });
  const http = decideUsb({ ...base, android: true, secure: false });
  assert.equal(http.ok, false);
  assert.match(http.reason!, /HTTPS.*Nabu Casa.*Tailscale.*Caddy/s);
  const noUsb = decideUsb({ ...base, android: true, usb: false });
  assert.match(noUsb.reason!, /Chrome für Android/);
  assert.deepEqual(decideUsb({ ...base, android: true, inFrame: true, allows: (f) => f !== 'usb' }).newTab, true);
  assert.equal(decideUsb({ ...base, inFrame: true, allows: (f) => f === 'serial' }).ok, true);
});
