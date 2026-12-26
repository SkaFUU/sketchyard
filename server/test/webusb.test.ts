// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A21 Handy-Flashen: PICOBOOT (mit nachgebautem Board), UF2 → Sektoren, Weg-Wahl nach VID/PID,
// 1200-Baud-Reset, Board nach Re-Enumerate wiederfinden, Weg-Entscheidung PC/Handy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { picoCommand, u32, uf2Sectors, flashPicoboot, bootselChip, PC, PICOBOOT_MAGIC, FLASH_START, SECTOR } from '../../web/src/lib/usb/picoboot.js';
import { usbKind, wrapUsb, waitPick, pickSame, reacquire, waitBootsel, waitPicoBack } from '../../web/src/lib/usb/webusb.js';
import { flashEsp, sameEsp, redactMac, type EspId, type EspOpts } from '../../web/src/lib/usb/esp.js';
import type { Plan } from '../../web/src/lib/usb/types.js';
import { decideUsb, chromeIntent, topUrl } from '../../web/src/lib/usb/support.js';
import { cp210xMhs, ftdiDivisor, ftdiBaudArgs, ftdiStrip, Cp210xPort, FtdiPort, CdcPort, cdcLineCoding } from '../../web/src/lib/usb/vendorserial.js';
import { touch1200 } from '../../web/src/lib/usb/pico.js';
import { flashAvr109 } from '../../web/src/lib/usb/avr.js';
import { isAvrBoot, isBootPort, isSamBoot } from '../../web/src/lib/usb/webusb.js';
import { flashSam, samChip } from '../../web/src/lib/usb/sam.js';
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

test('Weg-Wahl: CH340, USB-JTAG, Pico, BOOTSEL, CH343/CH9102; CP210x/FTDI nicht unterstützt', () => {
  assert.equal(usbKind(desc(0x1a86, 0x7523)).kind, 'ch34x');
  // CH343/CH9102: mit CDC-Schnittstelle über die Polyfill, ohne → nicht unterstützt (nie der CH340-Weg)
  assert.equal(usbKind(desc(0x1a86, 0x55d3, cdcIfaces)).kind, 'cdc');
  assert.equal(usbKind(desc(0x1a86, 0x55d4, cdcIfaces)).kind, 'cdc');
  for (const p of [0x55d3, 0x55d4]) {
    const k = usbKind(desc(0x1a86, p));
    assert.equal(k.kind, 'unsupported');
    assert.match((k as { reason: string }).reason, /Handy/);
  }
  assert.equal(usbKind(desc(0x303a, 0x1001, cdcIfaces)).kind, 'cdc');
  assert.equal(usbKind(desc(0x2e8a, 0x1029, cdcIfaces)).kind, 'cdc'); // Pico2 mit arduino-pico
  assert.deepEqual(usbKind(desc(0x2e8a, 0x000f, bootIfaces)), { kind: 'bootsel', chip: 'rp2350' });
  assert.deepEqual(usbKind(desc(0x2e8a, 0x0003, bootIfaces)), { kind: 'bootsel', chip: 'rp2040' });
  assert.equal(bootselChip(desc(0x2e8a, 0x000f, cdcIfaces)), undefined, 'BOOTSEL-PID ohne PICOBOOT-Schnittstelle');
  // 0.26: CP210x/FTDI über eigene Treiber, Arduino Uno/Mega (16U2) über CDC
  assert.equal(usbKind(desc(0x10c4, 0xea60)).kind, 'cp210x');
  assert.equal(usbKind(desc(0x0403, 0x6001)).kind, 'ftdi');
  assert.equal(usbKind(desc(0x0403, 0x6015)).kind, 'ftdi');
  assert.equal(usbKind(desc(0x2341, 0x0043, cdcIfaces)).kind, 'cdc');
  assert.equal(usbKind(desc(0x2a03, 0x0042, cdcIfaces)).kind, 'cdc');
  assert.equal(usbKind(desc(0x303a, 0x0002)).kind, 'unsupported'); // ohne CDC
});

// ---------- 0.26 CP210x / FTDI ----------
test('CP210x: Modem-Steuerung DTR/RTS mit Masken-Bits', () => {
  assert.equal(cp210xMhs(false, false), 0x0300);
  assert.equal(cp210xMhs(true, false), 0x0301);
  assert.equal(cp210xMhs(false, true), 0x0302);
  assert.equal(cp210xMhs(true, true), 0x0303);
});

test('FTDI: Baud-Teiler (48 MHz, Achtel-Bruchteile), Port-Index, Statusbytes je Paket', () => {
  assert.equal(ftdiDivisor(115200), 0x1a); // 26
  assert.equal(ftdiDivisor(57600), 0xc034); // 52 + ⅛ (Code 3)
  assert.equal(ftdiDivisor(9600), 0x4138); // 312,5 → 312 + ½
  assert.equal(ftdiDivisor(3000000), 0); // Sonderwert
  assert.equal(ftdiDivisor(2000000), 1);
  assert.deepEqual(ftdiBaudArgs(115200), { value: 0x1a, index: 0 });
  assert.deepEqual(ftdiBaudArgs(9600), { value: 0x4138, index: 0 });
  assert.deepEqual(ftdiBaudArgs(115200, 2), { value: 0x1a, index: 2 });
  const pkt = Uint8Array.of(0x01, 0x60, 1, 2, 3, 0x01, 0x60, 4);
  assert.deepEqual([...ftdiStrip(pkt, 5)], [1, 2, 3, 4]);
  assert.deepEqual([...ftdiStrip(Uint8Array.of(0x01, 0x60), 64)], []);
});

function fakeVendorDev(vid: number, ifaces = 1) {
  const ctrl: { request: number; value: number; index: number; recipient: string; data?: number[] }[] = [];
  const out: number[][] = [];
  const conf = {
    interfaces: Array.from({ length: ifaces }, (_, i) => ({
      interfaceNumber: i,
      alternates: [{ interfaceClass: 0xff, endpoints: [{ direction: 'in', type: 'bulk', endpointNumber: 1 + 2 * i, packetSize: 64 }, { direction: 'out', type: 'bulk', endpointNumber: 2 + 2 * i, packetSize: 64 }] }],
    })),
  };
  const dev = {
    vendorId: vid,
    productId: 1,
    opened: false,
    configuration: conf,
    configurations: [conf],
    open: async () => void (dev.opened = true),
    close: async () => void (dev.opened = false),
    selectConfiguration: async () => undefined,
    claimInterface: async () => undefined,
    releaseInterface: async () => undefined,
    controlTransferOut: async (s: { request: number; value: number; index: number; recipient: string }, d?: BufferSource) => {
      ctrl.push({ ...s, data: d ? [...new Uint8Array(d as ArrayBuffer)] : undefined });
      return { status: 'ok', bytesWritten: 0 };
    },
    transferIn: () => new Promise(() => undefined),
    transferOut: async (_ep: number, d: Uint8Array) => (out.push([...d]), { status: 'ok', bytesWritten: d.length }),
  };
  return { dev: dev as unknown as USBDevice, ctrl, out };
}

test('CP210x-Port: öffnen setzt Schnittstelle, 8N1, Baud (LE); Signale; Schließen schaltet ab', async () => {
  const f = fakeVendorDev(0x10c4);
  const p = new Cp210xPort(f.dev) as unknown as SerialPort;
  await p.open({ baudRate: 115200 });
  const req = f.ctrl.map((c) => c.request);
  assert.deepEqual(req.slice(0, 2), [0x00, 0x03]);
  const baud = f.ctrl.find((c) => c.request === 0x1e)!;
  assert.deepEqual(baud.data, [0x00, 0xc2, 0x01, 0x00]);
  assert.ok(f.ctrl.every((c) => c.recipient === 'interface' && c.index === 0));
  await p.setSignals({ dataTerminalReady: true, requestToSend: false });
  assert.equal(f.ctrl.at(-1)!.value, 0x0301);
  await p.close();
  assert.deepEqual([f.ctrl.at(-1)!.request, f.ctrl.at(-1)!.value], [0x00, 0]);
});

test('FTDI-Port: Reset, 8N1, Baud-Teiler; FT2232 → Port-Index; Signale', async () => {
  const f = fakeVendorDev(0x0403);
  const p = new FtdiPort(f.dev) as unknown as SerialPort;
  await p.open({ baudRate: 115200 });
  assert.equal(f.ctrl[0].request, 0x00);
  const baud = f.ctrl.find((c) => c.request === 0x03)!;
  assert.deepEqual([baud.value, baud.index], [0x1a, 0]);
  await p.setSignals({ dataTerminalReady: false, requestToSend: true });
  assert.equal(f.ctrl.at(-1)!.value, 0x0302);
  await p.close();
  const g = fakeVendorDev(0x0403, 2);
  await (new FtdiPort(g.dev) as unknown as SerialPort).open({ baudRate: 115200 });
  assert.deepEqual([g.ctrl.find((c) => c.request === 0x03)!.index], [1], 'Mehrfach-Chip: Port A = Index 1');
});

// ---------- 0.26 „In Chrome öffnen“ ----------
test('CDC-Port (Uno 16U2): Steuer+Daten belegt, Class-Requests an die Steuer-Schnittstelle, Lesen/Schreiben', async () => {
  assert.deepEqual([...cdcLineCoding(115200)], [0x00, 0xc2, 0x01, 0x00, 0, 0, 8]);
  const ctrl: { requestType: string; request: number; value: number; index: number; recipient: string; data?: number[] }[] = [];
  const claimed: number[] = [];
  const released: number[] = [];
  const out: number[][] = [];
  let reads = 0;
  let stall22 = false; // Caterina-Bootloader kennt SET_CONTROL_LINE_STATE nicht
  const conf = {
    interfaces: [
      { interfaceNumber: 0, alternates: [{ interfaceClass: 2, endpoints: [{ direction: 'in', type: 'interrupt', endpointNumber: 2, packetSize: 8 }] }] },
      { interfaceNumber: 1, alternates: [{ interfaceClass: 10, endpoints: [{ direction: 'out', type: 'bulk', endpointNumber: 4, packetSize: 64 }, { direction: 'in', type: 'bulk', endpointNumber: 3, packetSize: 64 }] }] },
    ],
  };
  const dev = {
    vendorId: 0x2341,
    productId: 0x43,
    opened: false,
    configuration: conf,
    configurations: [conf],
    open: async () => void (dev.opened = true),
    close: async () => void (dev.opened = false),
    selectConfiguration: async () => undefined,
    claimInterface: async (i: number) => void claimed.push(i),
    releaseInterface: async (i: number) => void released.push(i),
    controlTransferOut: async (s: { requestType: string; request: number; value: number; index: number; recipient: string }, d?: BufferSource) => {
      ctrl.push({ ...s, data: d ? [...new Uint8Array(d as ArrayBuffer)] : undefined });
      return { status: stall22 && s.request === 0x22 ? 'stall' : 'ok', bytesWritten: 0 };
    },
    // erst ein leeres Paket (ZLP), dann Daten, dann nichts mehr
    transferIn: async (ep: number) => {
      assert.equal(ep, 3);
      reads++;
      if (reads === 1) return { status: 'ok', data: new DataView(new ArrayBuffer(0)) };
      if (reads === 2) return { status: 'ok', data: new DataView(Uint8Array.from([0x14, 0x10]).buffer) };
      return new Promise(() => undefined);
    },
    transferOut: async (ep: number, d: Uint8Array) => (assert.equal(ep, 4), out.push([...d]), { status: 'ok', bytesWritten: d.length }),
  };
  const p = (await wrapUsb(dev as unknown as USBDevice)) as unknown as SerialPort;
  assert.ok(p instanceof CdcPort, 'Arduino-VID → eigener CDC-Treiber, nicht die Polyfill');
  await p.open({ baudRate: 115200 });
  assert.deepEqual(claimed, [0, 1]);
  assert.ok(ctrl.every((c) => c.requestType === 'class' && c.recipient === 'interface' && c.index === 0));
  assert.deepEqual(ctrl[0].data, [0x00, 0xc2, 0x01, 0x00, 0, 0, 8]);
  await p.setSignals({ dataTerminalReady: true, requestToSend: true });
  assert.deepEqual([ctrl.at(-1)!.request, ctrl.at(-1)!.value], [0x22, 3]);
  const w = p.writable!.getWriter();
  await w.write(Uint8Array.from([0x30, 0x20]));
  w.releaseLock();
  assert.deepEqual(out, [[0x30, 0x20]]);
  const r = p.readable!.getReader();
  assert.deepEqual([...(await r.read()).value!], [0x14, 0x10]);
  r.releaseLock();
  await p.close();
  assert.deepEqual(released.sort(), [0, 1]);
  stall22 = true;
  await p.open({ baudRate: 57600 }); // Stall auf 0x22 darf das Öffnen nicht abbrechen
  assert.ok(dev.opened);
  await p.close();
});
test('Chrome-Intent: nur https, Anker fällt weg, Fallback-Adresse kodiert; oberste Adresse', () => {
  const i = chromeIntent('https://ha.example:8123/app/abc_sketchyard?x=1#frag')!;
  assert.equal(i, 'intent://ha.example:8123/app/abc_sketchyard?x=1#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=https%3A%2F%2Fha.example%3A8123%2Fapp%2Fabc_sketchyard%3Fx%3D1;end');
  assert.equal(chromeIntent('http://192.168.1.2:8123/app/x'), null);
  assert.equal(chromeIntent('kein url'), null);
  assert.equal(topUrl({ top: { location: { href: 'https://top/' } }, location: { href: 'https://frame/' } }), 'https://top/');
  const foreign = { get location(): { href: string } { throw new Error('cross-origin'); } };
  assert.equal(topUrl({ top: foreign, location: { href: 'https://frame/' } }), 'https://frame/');
});

// ---------- nachgebautes Board im BOOTSEL ----------
type Opt = { pid?: number; corruptAt?: number; stall?: number; dropXip?: boolean; offsetIn?: boolean; hang?: number };
function fakePico(o: Opt = {}) {
  const flash = new Uint8Array(0x20000).fill(0xaa); // alte Firmware
  const cmds: { id: number; args: number[] }[] = [];
  let pendingOut: { addr: number; len: number } | null = null;
  let pendingIn: Uint8Array | null = null;
  let ackOut = false;
  let ackIn = false;
  let hung = false;
  const state ={ opened: false, claimed: -1, released: false, closed: false, resets: 0 };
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
      if (id === o.hang) hung = true;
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
        let d = pendingIn;
        pendingIn = null;
        ackOut = true;
        if (o.offsetIn) {
          // wie manche Browser: Daten als Ausschnitt eines größeren Puffers (byteOffset ≠ 0)
          const big = new Uint8Array(d.length + 64).fill(0x5a);
          big.set(d, 32);
          d = big.subarray(32, 32 + d.length);
        }
        return ok(d);
      }
      if (hung) return new Promise(() => undefined); // Board antwortet nie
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

// A21 M1: nur eindeutig weiter – sonst wählt der Anwender („Board wählen“)
const usbDev = (vendorId: number, productId: number, serialNumber?: string, conf: unknown = null) =>
  ({ vendorId, productId, serialNumber, configuration: conf, configurations: conf ? [conf] : [] }) as unknown as USBDevice;
const uid = (d: USBDevice) => ({ vid: d.vendorId, pid: d.productId, serial: d.serialNumber || undefined });

test('M1 eindeutig: altes Objekt noch da → genau das (d === dev), auch wenn ein gleiches daneben steckt', () => {
  const dev = usbDev(0x1a86, 0x7523);
  const twin = usbDev(0x1a86, 0x7523);
  const r = pickSame([twin, dev], dev, [dev, twin], uid);
  assert.equal(r.hit, dev);
});

test('M1 eindeutig: mit Seriennummer → genau ein neues Gerät mit gleicher VID/PID/Seriennummer', () => {
  const dev = usbDev(0x303a, 0x1001, 'S-A');
  const other = usbDev(0x303a, 0x1001, 'S-B'); // anderes C3 daneben
  const neu = usbDev(0x303a, 0x1001, 'S-A');
  assert.equal(pickSame([other, neu], dev, [dev, other], uid).hit, neu);
  const r = pickSame([other], dev, [dev, other], uid);
  assert.equal(r.hit, undefined, 'nur das andere Board da → kein Treffer');
  assert.equal(r.doubt, true);
  const two = pickSame([usbDev(0x303a, 0x1001, 'S-A'), usbDev(0x303a, 0x1001, 'S-A')], dev, [dev], uid);
  assert.equal(two.hit, undefined, 'zwei mit gleicher Seriennummer → Zweifel');
  assert.equal(two.doubt, true);
});

test('M1 eindeutig: CH340 ohne Seriennummer → nur wenn genau EIN Gerät dieser VID/PID da ist und es neu ist', () => {
  const dev = usbDev(0x1a86, 0x7523);
  const neu = usbDev(0x1a86, 0x7523);
  assert.equal(pickSame([neu], dev, [dev], uid).hit, neu, 'einziges, neu aufgetaucht');
  const other = usbDev(0x1a86, 0x7523); // zweites CH340-Board, steckte schon vorher
  const both = pickSame([other, neu], dev, [dev, other], uid);
  assert.equal(both.hit, undefined, 'zwei Kandidaten → nicht raten');
  assert.equal(both.doubt, true);
  // Übergang: eigenes Board noch weg, nur das andere (alte) da – darf NIE genommen werden
  const gap = pickSame([other], dev, [dev, other], uid);
  assert.equal(gap.hit, undefined);
  assert.equal(gap.doubt, true);
  // fremde VID/PID zählt nicht, nichts da → kein Zweifel (einfach weg)
  const none = pickSame([usbDev(0x303a, 0x1001, 'X')], dev, [dev], uid);
  assert.deepEqual(none, { doubt: false });
});

test('M1 Warten: connect-Event mit dem eigenen Board → Treffer; Listener entfernt; Zeitlimit → doubt', async () => {
  const dev = usbDev(0x1a86, 0x7523);
  const other = usbDev(0x1a86, 0x7523);
  const f = fakeUsb();
  f.set([other]);
  const p = waitPick(() => f.usb.getDevices(), (now) => pickSame(now, dev, [dev, other], uid), 1500, f.usb);
  await new Promise((r) => setTimeout(r, 50));
  const neu = usbDev(0x1a86, 0x7523);
  f.connect(neu); // jetzt zwei CH340 → trotzdem kein Treffer (das alte steckte schon)
  const r = await p;
  assert.equal(r.hit, undefined, 'mit zweitem gleichem Board nie automatisch');
  assert.equal(r.doubt, true);
  assert.equal(f.handlers.size, 0, 'Listener wieder entfernt');
  const g = fakeUsb();
  const q = waitPick(() => g.usb.getDevices(), (now) => pickSame(now, dev, [dev], uid), 1500, g.usb);
  await new Promise((r) => setTimeout(r, 50));
  g.connect(neu);
  assert.equal((await q).hit, neu);
  assert.deepEqual(await waitPick(() => fakeUsb().usb.getDevices(), (now) => pickSame(now, dev, [dev], uid), 150), { doubt: false });
});

function withNavigator<T>(nav: unknown, fn: () => Promise<T>): Promise<T> {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
  return fn().finally(() => {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete (globalThis as { navigator?: unknown }).navigator;
  });
}

test('M1 PC (Web Serial): alter Port; sonst nur ein NEU aufgetauchter mit gleicher VID/PID, kein zweiter', async () => {
  const mk = (pid: number) => ({ getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: pid }) }) as unknown as SerialPort;
  const old = mk(0x7523);
  const other = mk(0x7523); // zweites Board gleicher Bauart, schon vor dem Reset da
  let ports: SerialPort[] = [old, other];
  await withNavigator({ serial: { getPorts: async () => ports } }, async () => {
    const before = [...ports];
    assert.equal((await reacquire(old, before, 300)).port, old, 'alter Port noch da');
    ports = [other];
    const gap = await reacquire(old, before, 300);
    assert.equal(gap.port, undefined, 'nur das andere alte Board → nie nehmen');
    assert.equal((gap as { doubt: boolean }).doubt, true);
    const neu = mk(0x7523);
    ports = [other, neu];
    assert.equal((await reacquire(old, before, 300)).port, undefined, 'zwei Kandidaten → Anwender wählt');
    ports = [neu, mk(0x0002)];
    assert.equal((await reacquire(old, [old], 300)).port, neu, 'einziger neuer gleicher VID/PID');
    ports = [];
    assert.deepEqual(await reacquire(old, [old], 300), { doubt: false });
  });
});

test('M1 BOOTSEL: nur genau EIN neues BOOTSEL-Gerät wird übernommen (N4)', async () => {
  const boot = () => usbDev(0x2e8a, 0x000f, 'E1', bootIfaces);
  const f = fakeUsb();
  const neu = boot();
  f.set([neu]);
  assert.equal(await waitBootsel([], 200, f.usb), neu);
  const old = boot(); // schon vor dem Reset im BOOTSEL (anderer Pico)
  f.set([old]);
  assert.equal(await waitBootsel([old], 200, f.usb), undefined, 'nur der alte → nicht nehmen');
  f.set([old, neu]);
  assert.equal(await waitBootsel([old], 200, f.usb), undefined, 'zwei BOOTSEL-Geräte → Anwender wählt');
  f.set([usbDev(0x2e8a, 0x000f, 'A', bootIfaces), usbDev(0x2e8a, 0x0003, 'B', bootIfaces)]);
  assert.equal(await waitBootsel([], 200, f.usb), undefined, 'zwei neue → Anwender wählt');
});

test('M1 Pico zurück: nur ein neuer Pico-Port (über ihn gehen danach WLAN-Daten)', async () => {
  const cdc = () => usbDev(0x2e8a, 0x000b, undefined, cdcIfaces);
  const f = fakeUsb();
  const neu = cdc();
  f.set([neu]);
  assert.equal(await waitPicoBack([], 200, f.usb), neu);
  const running = cdc(); // anderer laufender Pico
  f.set([running, neu]);
  assert.equal(await waitPicoBack([running], 200, f.usb), undefined);
  f.set([running]);
  assert.equal(await waitPicoBack([running], 200, f.usb), undefined);
});

// ---------- ESP: Identität (Chip + MAC), Neuversuch, MAC nie im Log ----------
const MAC_A = '00:00:5e:00:53:01';
const MAC_B = '00:00:5e:00:53:02';
const espPlan: Plan = { device: 'heizung', firmware: { id: 'x' }, kind: 'esp32', mcu: 'esp32c3', files: [{ file: 'app.bin', role: 'app', offset: 0x10000, size: 4 }], erase: [], warnings: [], protected: false };
const espPort = () => ({ getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }) }) as unknown as SerialPort;
function fakeEsp(o: { mac?: string; chip?: string; failFirst?: number; sdm?: boolean } = {}) {
  const st = { writes: 0, restarts: 0, ports: [] as SerialPort[], mains: 0 };
  let fails = o.failFirst ?? 0;
  const make = (p: SerialPort, term: { writeLine(s: string): void }) => {
    st.ports.push(p);
    const transport = { disconnect: async () => undefined, setDTR: async () => undefined, setRTS: async () => void st.restarts++ };
    const loader = {
      transport,
      IS_STUB: true,
      secureDownloadMode: !!o.sdm,
      chip: { CHIP_NAME: o.chip ?? 'ESP32-C3', readMac: async () => o.mac ?? MAC_A },
      main: async () => {
        st.mains++;
        if (fails-- > 0) throw new Error('Failed to connect');
        term.writeLine('Chip is ESP32-C3 (QFN32) (revision v0.4)');
        term.writeLine(`MAC: ${o.mac ?? MAC_A}`);
        return `ESP32-C3 (QFN32) ${o.mac ?? MAC_A}`;
      },
      writeReg: async () => undefined,
      writeFlash: async () => void st.writes++,
    };
    return { transport, loader } as unknown as ReturnType<NonNullable<EspOpts['make']>>;
  };
  return { st, make };
}
const files = { 'app.bin': Uint8Array.of(1, 2, 3, 4) };

test('ESP Identität: erstes Verbinden merkt Chip+MAC, MAC erscheint nie im Log', async () => {
  const f = fakeEsp();
  const c = cb();
  let id: EspId | undefined;
  await flashEsp(espPort(), espPlan, files, c, { make: f.make, snapshot: async () => [], onIdentity: (x) => (id = x) });
  assert.deepEqual(id, { chip: 'ESP32-C3', mac: MAC_A });
  assert.equal(f.st.writes, 1);
  assert.ok(!c.logs.some((l) => /00:00:5e|MAC\s*:/i.test(l)), 'keine MAC im Log: ' + c.logs.join(' | '));
  assert.equal(redactMac('MAC: 00:00:5e:00:53:ff'), '');
  assert.equal(redactMac('Board 00:00:5e:00:53:ff da'), 'Board … da');
});

test('ESP Identität: andere MAC oder anderer Chip als beim ersten Verbinden → Abbruch, nichts geschrieben', async () => {
  const f = fakeEsp({ mac: MAC_B });
  await assert.rejects(flashEsp(espPort(), espPlan, files, cb(), { make: f.make, snapshot: async () => [], known: { chip: 'ESP32-C3', mac: MAC_A } }), /nicht das Board vom ersten Verbinden/);
  assert.equal(f.st.writes, 0);
  assert.ok(f.st.restarts >= 1, 'Board startet wie vorher');
  assert.equal(sameEsp({ chip: 'ESP32-C3', mac: MAC_A }, { chip: 'ESP32-C3', mac: MAC_A.toUpperCase() }), true);
  assert.equal(sameEsp({ chip: 'ESP32-C3', mac: MAC_A }, { chip: 'ESP32-S3', mac: MAC_A }), false);
  assert.equal(sameEsp({ chip: 'ESP32-C3', mac: MAC_A }, { chip: 'ESP32-C3' }), false, 'MAC nicht lesbar → Zweifel');
  const sdm = fakeEsp({ sdm: true });
  await assert.rejects(flashEsp(espPort(), espPlan, files, cb(), { make: sdm.make, snapshot: async () => [], known: { chip: 'ESP32-C3', mac: MAC_A } }), /nicht das Board/);
  assert.equal(sdm.st.writes, 0);
});

test('ESP Neuversuch: eindeutig wiedergefunden → weiter ohne Klick', async () => {
  const f = fakeEsp({ failFirst: 1 });
  const again = espPort();
  let asked = false;
  const port = await flashEsp(espPort(), espPlan, files, cb(), {
    make: f.make,
    snapshot: async () => ['vorher'],
    reacquire: async (_p, before) => (assert.deepEqual(before, ['vorher']), { port: again }),
    choose: async () => ((asked = true), undefined),
  });
  assert.equal(port, again);
  assert.equal(asked, false);
  assert.equal(f.st.writes, 1);
});

test('ESP Neuversuch: mehrere Kandidaten → „Board wählen“ (doubt), gewähltes Board wird genommen', async () => {
  const f = fakeEsp({ failFirst: 1 });
  const picked = espPort();
  const c = cb();
  let doubt: boolean | undefined;
  const port = await flashEsp(espPort(), espPlan, files, c, {
    make: f.make,
    snapshot: async () => [],
    reacquire: async () => ({ doubt: true }),
    choose: async (d) => ((doubt = d), picked),
  });
  assert.equal(doubt, true);
  assert.equal(port, picked);
  assert.equal(f.st.ports.at(-1), picked);
  assert.ok(c.logs.some((l) => /Mehrere Boards kommen in Frage/.test(l)));
});

test('ESP Neuversuch: Anwender bricht „Board wählen“ ab → Fehler, nichts geschrieben', async () => {
  const f = fakeEsp({ failFirst: 1 });
  await assert.rejects(
    flashEsp(espPort(), espPlan, files, cb(), { make: f.make, snapshot: async () => [], reacquire: async () => ({ doubt: false }), choose: async () => undefined }),
    /Kein ESP-Chip gefunden/,
  );
  assert.equal(f.st.writes, 0);
  assert.equal(f.st.mains, 1, 'kein zweiter Versuch ohne Board');
});

// ---------- Pico: Familie wie beim ersten Verbinden, N1, N3 ----------
test('Pico Identität: anderer Chip als beim ersten Verbinden → Abbruch vor dem Öffnen', async () => {
  const b = fakePico({ pid: 0x0003 });
  await assert.rejects(flashPicoboot(b.dev, twoSectors(FAM.rp2040), cb(), { expect: 'rp2350' }), /nicht das Board vom ersten Verbinden.*RP2040 statt RP2350/);
  assert.equal(b.state.opened, false);
  assert.equal(b.cmds.length, 0);
});

test('N1: Rücklesen aus einem DataView mit byteOffset (Teil eines größeren Puffers)', async () => {
  const b = fakePico({ offsetIn: true });
  await flashPicoboot(b.dev, twoSectors(), cb());
  assert.equal(b.cmds.at(-1)!.id, PC.REBOOT2, 'Prüfung bestanden trotz Versatz im Puffer');
});

test('N3: Board antwortet nicht → Zeitlimit, Schnittstelle zurückgesetzt, freigegeben, kein Neustart', async () => {
  const b = fakePico({ hang: PC.WRITE });
  await assert.rejects(flashPicoboot(b.dev, twoSectors(), cb(), { timeoutMs: 100 }), /antwortet nicht.*WRITE/);
  assert.ok(b.state.resets >= 2, 'IF_RESET nach dem Zeitlimit');
  assert.ok(b.state.released && b.state.closed);
  assert.ok(!b.cmds.some((x) => x.id === PC.REBOOT2));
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
  assert.equal(noUsb.chrome, true, '0.26: HA-App/WebView → „In Chrome öffnen“');
  assert.equal(decideUsb({ ...base, android: true, usb: false, inFrame: true }).chrome, true);
  assert.equal(decideUsb({ ...base, serial: false, usb: false }).chrome, undefined, 'PC: kein Chrome-Knopf');
  assert.deepEqual(decideUsb({ ...base, android: true, inFrame: true, allows: (f) => f !== 'usb' }).newTab, true);
  assert.equal(decideUsb({ ...base, inFrame: true, allows: (f) => f === 'serial' }).ok, true);
});

// ---------- 0.26: Leonardo/Micro (Caterina, avr109) ----------
function caterina(sig = [0x87, 0x95, 0x1e]) {
  const mem = new Uint8Array(32768).fill(0xff);
  let addr = 0;
  const out: number[][] = [];
  let wake: (() => void) | null = null;
  const push = (b: number[]) => {
    out.push(b);
    wake?.();
    wake = null;
  };
  const log: string[] = [];
  const port = {
    readable: null as unknown as ReadableStream<Uint8Array>,
    writable: null as unknown as WritableStream<Uint8Array>,
    async open() {
      port.readable = new ReadableStream<Uint8Array>({
        async pull(c) {
          while (!out.length) await new Promise<void>((r) => (wake = r));
          c.enqueue(Uint8Array.from(out.shift()!));
        },
      });
      port.writable = new WritableStream<Uint8Array>({
        write(ch) {
          const b = [...ch];
          const c = String.fromCharCode(b[0]);
          log.push(c);
          if (c === 'S') push([...'CATERIN'].map((x) => x.charCodeAt(0)));
          else if (c === 's') push(sig);
          else if ('PLE'.includes(c)) push([13]);
          else if (c === 'e') {
            mem.fill(0xff, 0, 28672);
            push([13]);
          } else if (c === 'A') {
            addr = ((b[1] << 8) | b[2]) * 2;
            push([13]);
          } else if (c === 'B') {
            const n = (b[1] << 8) | b[2];
            mem.set(b.slice(4, 4 + n), addr);
            addr += n;
            push([13]);
          } else if (c === 'g') {
            const n = (b[1] << 8) | b[2];
            push([...mem.subarray(addr, addr + n)]);
            addr += n;
          }
        },
      });
    },
    async close() {},
    async setSignals() {},
    getInfo: () => ({}),
  };
  return { port: port as unknown as SerialPort, mem, log };
}
const leoPlan: Plan = { device: 'leo', firmware: { id: 'x' }, kind: 'avr', mcu: 'atmega32u4', protocol: 'avr109', baud: 57600, files: [{ file: 'firmware.bin', role: 'bin', offset: 0, size: 300 }], erase: [], warnings: [], protected: false, improv: false };
const noCb = { log: () => undefined, status: () => undefined, progress: () => undefined };

test('avr109 (Leonardo): löscht, schreibt seitenweise, liest zurück, startet', async () => {
  const fw = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) & 0xff);
  const c = caterina();
  await flashAvr109(c.port, leoPlan, { 'firmware.bin': fw }, noCb);
  assert.deepEqual([...c.mem.subarray(0, 300)], [...fw]);
  assert.ok(c.mem.subarray(300, 384).every((b) => b === 0xff));
  assert.equal(c.log.join(''), 'SsPeABBBAgggLE');
});

test('avr109: falsche Signatur → nichts geschrieben', async () => {
  const c = caterina([0x0f, 0x95, 0x1e]); // ATmega328P
  await assert.rejects(flashAvr109(c.port, leoPlan, { 'firmware.bin': new Uint8Array(10) }, noCb), /1e950f/);
  assert.ok(!c.log.includes('B') && !c.log.includes('e'));
});

test('isAvrBoot: nur Caterina-PIDs (Leonardo/Micro), nicht das laufende Programm', () => {
  assert.ok(isAvrBoot(0x2341, 0x0036));
  assert.ok(isAvrBoot(0x2a03, 0x0037));
  assert.ok(!isAvrBoot(0x2341, 0x8036));
  assert.ok(!isAvrBoot(0x2341, 0x0043)); // Uno
  assert.ok(!isAvrBoot(0x1a86, 0x0036));
});

// ---------- 0.26: Arduino Due (SAM-BA im ROM) ----------
function samba(cidr = 0x285e0a60) {
  const flash = new Uint8Array(512 * 1024).fill(0xff);
  const latch = new Map<number, number>();
  const st = { gpnvm: 0, reset: false };
  const out: number[][] = [];
  let wake: (() => void) | null = null;
  let acc = '';
  const push = (b: number[]) => {
    out.push(b);
    wake?.();
    wake = null;
  };
  const word = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
  const run = (cmd: string) => {
    if (cmd === 'N') return push([0x0a, 0x0d]);
    const m = /^([Ww])([0-9A-F]{8}),([0-9A-F]+)$/.exec(cmd);
    if (!m) return;
    const a = parseInt(m[2], 16);
    const v = parseInt(m[3], 16);
    if (m[1] === 'w') {
      if (a === 0x400e0940) return push(word(cidr));
      if (a === 0x400e0a08 || a === 0x400e0c08) return push(word(1));
      const o = a - 0x80000;
      return push([...flash.subarray(o, o + 4)]);
    }
    if (a >= 0x80000 && a < 0x100000) latch.set(a, v);
    else if (a === 0x400e0a04 || a === 0x400e0c04) {
      assert.equal(v >>> 24, 0x5a, 'Schlüssel 0x5A');
      const op = v & 0xff;
      const arg = (v >>> 8) & 0xffff;
      if (op === 0x0b) st.gpnvm |= 1 << arg;
      else if (op === 0x03) {
        const base = 0x80000 + (a === 0x400e0c04 ? 0x40000 : 0) + arg * 256;
        for (let i = 0; i < 256; i += 4) flash.set(word(latch.get(base + i) ?? 0xffffffff), base - 0x80000 + i);
        latch.clear();
      }
    } else if (a === 0x400e1a00 && v === 0xa500000d) st.reset = true;
  };
  const port = {
    readable: null as unknown as ReadableStream<Uint8Array>,
    writable: null as unknown as WritableStream<Uint8Array>,
    async open() {
      port.readable = new ReadableStream<Uint8Array>({
        async pull(c) {
          while (!out.length) await new Promise<void>((r) => (wake = r));
          c.enqueue(Uint8Array.from(out.shift()!));
        },
      });
      port.writable = new WritableStream<Uint8Array>({
        write(ch) {
          acc += new TextDecoder().decode(ch);
          let i;
          while ((i = acc.indexOf('#')) >= 0) {
            run(acc.slice(0, i));
            acc = acc.slice(i + 1);
          }
        },
      });
    },
    async close() {},
    async setSignals() {},
    getInfo: () => ({}),
  };
  return { port: port as unknown as SerialPort, flash, st };
}
const duePlan: Plan = { device: 'due', firmware: { id: 'x' }, kind: 'sam', mcu: 'cortex-m3', native: false, files: [{ file: 'firmware.bin', role: 'bin', offset: 0x80000, size: 0 }], erase: [], warnings: [], protected: false, improv: false };

test('SAM-BA (Due): schreibt seitenweise über beide Bänke, prüft, setzt Boot-Bit, startet neu', async () => {
  const n = 0x40000 + 700; // über die Grenze zu Bank 1
  const fw = Uint8Array.from({ length: n }, (_, i) => (i * 13 + (i >> 8)) & 0xff);
  const s = samba();
  await flashSam(s.port, duePlan, { 'firmware.bin': fw }, noCb);
  assert.deepEqual(s.flash.subarray(0, n), fw);
  assert.ok(s.flash.subarray(n, n + 100).every((b) => b === 0xff), 'Rest der Seite 0xFF');
  assert.equal(s.st.gpnvm, 2, 'GPNVM1 = Start aus dem Flash');
  assert.ok(s.st.reset);
});

test('SAM-BA: falscher Chip → nichts geschrieben', async () => {
  const s = samba(0x0a000000);
  await assert.rejects(flashSam(s.port, duePlan, { 'firmware.bin': new Uint8Array(10) }, noCb), /SAM3X/);
  assert.equal(s.st.gpnvm, 0);
  assert.ok(s.flash.every((b) => b === 0xff));
});

test('samChip / isSamBoot: Due erkannt, Bootloader-Port 03eb:6124', () => {
  assert.equal(samChip(0x285e0a60), 512 * 1024);
  assert.equal(samChip(0x0a000000), undefined); // anderer Chip
  assert.ok(isSamBoot(0x03eb, 0x6124) && isBootPort(0x03eb, 0x6124) && isBootPort(0x2341, 0x0036));
  assert.ok(!isBootPort(0x2341, 0x003d)); // Due Programming Port = 16U2, kein Bootloader
  const cdcIfs = { interfaces: [{ alternates: [{ interfaceClass: 2 }] }, { alternates: [{ interfaceClass: 10 }] }] };
  assert.equal(usbKind({ vendorId: 0x03eb, productId: 0x6124, configuration: cdcIfs } as never).kind, 'cdc');
});