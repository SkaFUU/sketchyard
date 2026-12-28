// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A21: USB per WebUSB statt Web Serial – für Chrome auf Android (dort zeigt Web Serial keine Boards).
// Das Board wird zu einem SerialPort-artigen Objekt, damit esptool-js, Improv und der Pico-Reset
// unverändert laufen:
//   CH340/CH341 (1a86)                  → WebUSBSerialPort aus esptool-js (Espressif, Apache-2.0)
//   USB-CDC (ESP32-C3/S3/C6 USB-JTAG,   → web-serial-polyfill (Google, Apache-2.0)
//            Pico mit arduino-pico,
//            CH343/CH9102 1a86:55d3/55d4)
//   Pico im BOOTSEL-Modus               → PICOBOOT (picoboot.ts), kein serieller Port
//   CP210x (10c4), FTDI (0403)          → eigene kleine Treiber (vendorserial.ts, 0.26)
//   Arduino Uno/Mega (2341, 2a03, 16U2) → eigener CDC-Treiber (vendorserial.ts, 0.26)
//   Arduino Due: SAM-BA (03eb:6124)    → derselbe CDC-Treiber
import { t } from '../i18n';
import { bootselChip, type PicoChip } from './picoboot';

export const USB_FILTERS: USBDeviceFilter[] = [{ vendorId: 0x303a }, { vendorId: 0x1a86 }, { vendorId: 0x2e8a }, { vendorId: 0x10c4 }, { vendorId: 0x0403 }, { vendorId: 0x2341 }, { vendorId: 0x2a03 }, { vendorId: 0x03eb, productId: 0x6124 }];

export type UsbKind = { kind: 'ch34x' } | { kind: 'cdc' } | { kind: 'cp210x' } | { kind: 'ftdi' } | { kind: 'bootsel'; chip: PicoChip } | { kind: 'unsupported'; reason: string };
type DevInfo = Pick<USBDevice, 'vendorId' | 'productId' | 'configuration' | 'configurations'>;

function hasCdc(dev: DevInfo) {
  const ifs = dev.configuration?.interfaces ?? dev.configurations?.[0]?.interfaces ?? [];
  return ifs.some((i) => i.alternates[0]?.interfaceClass === 2) && ifs.some((i) => i.alternates[0]?.interfaceClass === 10);
}

/** Welcher Weg passt zu diesem Board? (nur nach VID/PID und Schnittstellen – nichts wird geöffnet) */
export function usbKind(dev: DevInfo): UsbKind {
  const chip = bootselChip(dev);
  if (chip) return { kind: 'bootsel', chip };
  if (dev.vendorId === 0x1a86) {
    // CH343/CH9102 melden sich als USB-CDC (ACM) – dann wie der USB-JTAG über die Polyfill (nicht HW-geprüft)
    if (dev.productId === 0x55d3 || dev.productId === 0x55d4) return hasCdc(dev) ? { kind: 'cdc' } : { kind: 'unsupported', reason: t('This board has no serial USB port that the phone can use. Please flash from a computer.') };
    return { kind: 'ch34x' };
  }
  if (dev.vendorId === 0x10c4) return { kind: 'cp210x' };
  if (dev.vendorId === 0x0403) return { kind: 'ftdi' };
  if (hasCdc(dev)) return { kind: 'cdc' };
  return { kind: 'unsupported', reason: t('This board has no serial USB port that the phone can use.') };
}

// Zu jedem eingepackten Port das USBDevice merken (für Neu-Verbinden nach einem Re-Enumerate)
const devOf = new WeakMap<object, USBDevice>();
export function usbDeviceOf(port: unknown): USBDevice | undefined {
  return port && typeof port === 'object' ? devOf.get(port) : undefined;
}

/** USBDevice → SerialPort-artiges Objekt (CH34x oder CDC). */
export async function wrapUsb(dev: USBDevice): Promise<SerialPort> {
  const k = usbKind(dev);
  let port: SerialPort;
  if (k.kind === 'ch34x') {
    const { WebUSBSerialPort } = await import('esptool-js');
    port = new WebUSBSerialPort(dev).asSerialPort() as unknown as SerialPort;
  } else if (k.kind === 'cp210x' || k.kind === 'ftdi') {
    const v = await import('./vendorserial');
    port = (k.kind === 'cp210x' ? new v.Cp210xPort(dev) : new v.FtdiPort(dev)) as unknown as SerialPort;
  } else if (k.kind === 'cdc' && (dev.vendorId === 0x2341 || dev.vendorId === 0x2a03 || dev.vendorId === 0x03eb)) {
    const { CdcPort } = await import('./vendorserial');
    port = new CdcPort(dev) as unknown as SerialPort;
  } else if (k.kind === 'cdc') {
    const { SerialPort: Poly } = await import('web-serial-polyfill');
    port = new Poly(dev) as unknown as SerialPort;
  } else if (k.kind === 'bootsel') throw new Error(t('The Pico is in BOOTSEL mode – it is written directly, without a serial port.'));
  else throw new Error(k.reason);
  devOf.set(port, dev);
  return port;
}

/** Board-Auswahl des Browsers (braucht einen Klick). Abbruch → NotFoundError wie bei Web Serial. */
export function pickUsb(): Promise<USBDevice> {
  return navigator.usb.requestDevice({ filters: USB_FILTERS });
}

type Usb = Pick<USB, 'getDevices' | 'addEventListener' | 'removeEventListener'>;

/**
 * Ergebnis einer Auswahl: `hit` = genau ein Gerät passt eindeutig. `doubt` = es gibt Kandidaten, aber
 * nicht eindeutig (mehrere, oder nur eines, das schon vor dem Neustart da war) → der Anwender wählt.
 */
export type Pick1<T> = { hit?: T; doubt: boolean };

/**
 * A21 M1: Wartet, bis `pick` auf der Liste der schon erlaubten Geräte genau ein Gerät eindeutig findet
 * (USB-connect-Event oder Nachsehen alle 300 ms – manche Android-Versionen schicken kein Event).
 * Nach dem Zeitlimit: kein Treffer, `doubt` sagt, ob Kandidaten da waren. Nie „das erste passende“.
 */
export async function waitPick<T>(list: () => Promise<T[]>, pick: (now: T[]) => Pick1<T>, ms: number, usb?: Usb): Promise<Pick1<T>> {
  const look = async () => pick(await list().catch(() => [] as T[]));
  let last = await look();
  if (last.hit) return last;
  return new Promise((res) => {
    let done = false;
    let busy = false;
    const end = (r: Pick1<T>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      usb?.removeEventListener('connect', check);
      res(r);
    };
    const check = () => {
      if (busy || done) return;
      busy = true;
      void look().then((r) => {
        busy = false;
        last = r;
        if (r.hit) end(r);
      });
    };
    usb?.addEventListener('connect', check);
    const poll = setInterval(check, 300);
    const timer = setTimeout(() => end({ doubt: last.doubt }), ms);
  });
}

type Ident = Pick<USBDevice, 'vendorId' | 'productId' | 'serialNumber'>;

/**
 * Dasselbe Board nach einem Neustart eindeutig wiederfinden (Regeln der Planung zu A21 M1):
 * 1. das alte Objekt ist noch da → genau das (`d === old`);
 * 2. mit Seriennummer: genau ein Gerät mit gleicher VID, PID und Seriennummer;
 * 3. ohne Seriennummer (CH340): genau EIN Gerät mit dieser VID/PID insgesamt, und es ist neu
 *    aufgetaucht (nicht schon vor dem Neustart da – sonst wäre es ein anderes Board).
 * Alles andere ist Zweifel → kein Treffer.
 */
export function pickSame<T>(now: T[], old: T, before: T[], id: (d: T) => { vid?: number; pid?: number; serial?: string }): Pick1<T> {
  if (now.includes(old)) return { hit: old, doubt: false };
  const o = id(old);
  const same = now.filter((d) => id(d).vid === o.vid && id(d).pid === o.pid);
  const fresh = same.filter((d) => !before.includes(d));
  if (o.serial) {
    const m = fresh.filter((d) => id(d).serial === o.serial);
    return m.length === 1 ? { hit: m[0], doubt: false } : { doubt: same.length > 0 };
  }
  return same.length === 1 && fresh.length === 1 ? { hit: fresh[0], doubt: false } : { doubt: same.length > 0 };
}

/** Genau ein Gerät, auf das `match` passt, und es ist neu (nicht in `before`). Sonst Zweifel/nichts. */
export function pickOnlyNew<T>(now: T[], before: T[], match: (d: T) => boolean): Pick1<T> {
  const all = now.filter(match);
  const fresh = all.filter((d) => !before.includes(d));
  return all.length === 1 && fresh.length === 1 ? { hit: fresh[0], doubt: false } : { doubt: all.length > 0 };
}

const usbId = (d: Ident) => ({ vid: d.vendorId, pid: d.productId, serial: d.serialNumber || undefined });
const serialId = (p: SerialPort) => {
  const i = p.getInfo();
  return { vid: i.usbVendorId, pid: i.usbProductId };
};

/** Geräte-/Port-Liste vor einem Neustart merken (für „neu aufgetaucht“). */
export async function snapshot(port: SerialPort | null, usb: Usb | undefined = globalThis.navigator?.usb): Promise<unknown[]> {
  if (port && usbDeviceOf(port)) return (await usb?.getDevices().catch(() => [])) ?? [];
  if (port && globalThis.navigator && 'serial' in navigator) return navigator.serial.getPorts().catch(() => []);
  return (await usb?.getDevices().catch(() => [])) ?? [];
}

export type Reacquired = { port: SerialPort; doubt?: false } | { port?: undefined; doubt: boolean };

/**
 * Nach einem fehlgeschlagenen Verbinden dasselbe Board neu holen – nur, wenn es eindeutig ist.
 * WebUSB: Board meldet sich neu an → neues USBDevice, neu einpacken. Web Serial (PC): alter Port, wenn
 * er noch da ist, sonst der einzige neu aufgetauchte mit gleicher VID/PID (und kein zweiter davon).
 * Kein Treffer → der Anwender wählt das Board mit „Board wählen“ (`doubt`: es gab Kandidaten).
 */
export async function reacquire(port: SerialPort, before: unknown[], ms = 6000, usb: Usb | undefined = globalThis.navigator?.usb): Promise<Reacquired> {
  const dev = usbDeviceOf(port);
  if (dev) {
    await new Promise((r) => setTimeout(r, 300)); // Abmelden abwarten
    const r = await waitPick(async () => (await usb?.getDevices()) ?? [], (now) => pickSame(now, dev, before as USBDevice[], usbId), ms, usb);
    return r.hit ? { port: await wrapUsb(r.hit) } : { doubt: r.doubt };
  }
  if (!globalThis.navigator || !('serial' in navigator)) return { doubt: false };
  const r = await waitPick(() => navigator.serial.getPorts(), (now) => pickSame(now, port, before as SerialPort[], serialId), ms);
  return r.hit ? { port: r.hit } : { doubt: r.doubt };
}

/**
 * Board wählen – PC: Web-Serial-Dialog, Handy: WebUSB-Dialog. Pico im BOOTSEL kommt als `boot` zurück
 * (kein serieller Port). Abbruch im Dialog → NotFoundError (wie bisher).
 */
export async function choosePort(mode: 'serial' | 'webusb' | undefined): Promise<{ port: SerialPort | null; boot: USBDevice | null }> {
  if (mode !== 'webusb') return { port: await navigator.serial.requestPort(), boot: null };
  const dev = await pickUsb();
  if (usbKind(dev).kind === 'bootsel') return { port: null, boot: dev };
  return { port: await wrapUsb(dev), boot: null };
}

/**
 * Pico im BOOTSEL (schon erlaubt) abwarten – nach dem 1200-Baud-Reset. Nur wenn genau EIN BOOTSEL-Gerät
 * da ist und es neu aufgetaucht ist; sonst undefined → der Anwender wählt (A21 M1/N4).
 */
export async function waitBootsel(before: unknown[], ms = 8000, usb: Usb = navigator.usb): Promise<USBDevice | undefined> {
  return (await waitPick(() => usb.getDevices(), (now) => pickOnlyNew(now, before as USBDevice[], (d) => usbKind(d).kind === 'bootsel'), ms, usb)).hit;
}

/**
 * Pico mit laufender Firmware (serieller USB-Port, schon erlaubt) abwarten – nach dem Schreiben.
 * Nur eindeutig (genau ein Pico-Port, neu aufgetaucht): Über diesen Port gehen danach WLAN-Daten.
 */
export async function waitPicoBack(before: unknown[], ms = 20000, usb: Usb = navigator.usb): Promise<USBDevice | undefined> {
  return (await waitPick(() => usb.getDevices(), (now) => pickOnlyNew(now, before as USBDevice[], (d) => d.vendorId === 0x2e8a && usbKind(d).kind === 'cdc'), ms, usb)).hit;
}

// Caterina-Bootloader (Leonardo 0036, Micro 0037, Esplora 003c, Yún 0041) – eigene PID statt 80xx
const AVR_BOOT = [0x0036, 0x0037, 0x003c, 0x0041];
export const isAvrBoot = (vid?: number, pid?: number) => (vid === 0x2341 || vid === 0x2a03) && pid !== undefined && AVR_BOOT.includes(pid);
/** SAM-BA im ROM des Arduino Due (Native-USB-Port nach dem 1200-Baud-Reset) */
export const isSamBoot = (vid?: number, pid?: number) => vid === 0x03eb && pid === 0x6124;
/** Bootloader-Port, der nach dem 1200-Baud-Reset als neues Gerät auftaucht (Leonardo/Micro, Due nativ) */
export const isBootPort = (vid?: number, pid?: number) => isAvrBoot(vid, pid) || isSamBoot(vid, pid);
/** 1.0: nur der Bootloader der Board-Art (Due → SAM-BA, Leonardo → Caterina), ohne Art beide */
export const bootPortFor = (kind?: string) => (kind === 'sam' ? isSamBoot : kind === 'avr' ? isAvrBoot : isBootPort);

/**
 * Leonardo/Micro/Due nativ nach dem 1200-Baud-Reset: Bootloader-Port abwarten (schon erlaubt, genau einer, neu
 * aufgetaucht). Beim ersten Mal fehlt die Erlaubnis → undefined, der Anwender wählt ihn (8 s Zeit).
 */
export async function waitAvrBoot(port: SerialPort, before: unknown[], ms = 3000, usb: Usb | undefined = globalThis.navigator?.usb, kind?: string): Promise<SerialPort | undefined> {
  const ok = bootPortFor(kind);
  if (usbDeviceOf(port)) {
    const r = await waitPick(async () => (await usb?.getDevices()) ?? [], (now) => pickOnlyNew(now, before as USBDevice[], (d) => ok(d.vendorId, d.productId)), ms, usb);
    return r.hit ? wrapUsb(r.hit) : undefined;
  }
  if (!globalThis.navigator || !('serial' in navigator)) return undefined;
  const r = await waitPick(
    () => navigator.serial.getPorts(),
    (now) => pickOnlyNew(now, before as SerialPort[], (p) => ok(p.getInfo().usbVendorId, p.getInfo().usbProductId)),
    ms,
  );
  return r.hit;
}

/** Ein Port oder ein BOOTSEL-Gerät, vom Anwender gewählt (für „Board wählen“ nach Zweifel). */
export async function pickAgain(mode: 'serial' | 'webusb' | undefined): Promise<SerialPort> {
  const { port } = await choosePort(mode);
  if (!port) throw new Error(t('That is a Pico in BOOTSEL mode, not the ESP board. Nothing was written.'));
  return port;
}

/** Bildschirm während des Flashens anlassen. Gibt eine Funktion zum Freigeben zurück. */
export async function keepAwake(): Promise<() => void> {
  const wl = (navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
  if (!wl) return () => undefined;
  let lock: { release(): Promise<void> } | null = null;
  let on = true;
  const get = () => wl.request('screen').then((l) => (lock = l)).catch(() => undefined);
  // Nach dem Zurückkehren auf die Seite ist die Sperre weg → neu holen
  const vis = () => {
    if (on && document.visibilityState === 'visible') void get();
  };
  await get();
  document.addEventListener('visibilitychange', vis);
  return () => {
    on = false;
    document.removeEventListener('visibilitychange', vis);
    void lock?.release().catch(() => undefined);
  };
}
