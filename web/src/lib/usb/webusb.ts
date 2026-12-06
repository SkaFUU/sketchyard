// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A21: USB per WebUSB statt Web Serial – für Chrome auf Android (dort zeigt Web Serial keine Boards).
// Das Board wird zu einem SerialPort-artigen Objekt, damit esptool-js, Improv und der Pico-Reset
// unverändert laufen:
//   CH340/CH341 (1a86)                  → WebUSBSerialPort aus esptool-js (Espressif, Apache-2.0)
//   USB-CDC (ESP32-C3/S3/C6 USB-JTAG,   → web-serial-polyfill (Google, Apache-2.0)
//            Pico mit arduino-pico)
//   Pico im BOOTSEL-Modus               → PICOBOOT (picoboot.ts), kein serieller Port
//   CP210x (10c4), FTDI (0403), CH343   → nicht unterstützt (kein Treiber im Browser)
import { t } from '../i18n';
import { bootselChip, type PicoChip } from './picoboot';

export const USB_FILTERS: USBDeviceFilter[] = [{ vendorId: 0x303a }, { vendorId: 0x1a86 }, { vendorId: 0x2e8a }, { vendorId: 0x10c4 }, { vendorId: 0x0403 }];

export type UsbKind = { kind: 'ch34x' } | { kind: 'cdc' } | { kind: 'bootsel'; chip: PicoChip } | { kind: 'unsupported'; reason: string };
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
    if (dev.productId === 0x55d3 || dev.productId === 0x55d4) return { kind: 'unsupported', reason: t('This USB chip (CH343/CH9102) cannot be used from the phone. Flash from a computer, or use a board with CH340.') };
    return { kind: 'ch34x' };
  }
  if (dev.vendorId === 0x10c4 || dev.vendorId === 0x0403)
    return { kind: 'unsupported', reason: t('This USB chip ({chip}) cannot be used from the phone. Flash from a computer.', { chip: dev.vendorId === 0x10c4 ? 'CP210x' : 'FTDI' }) };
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
 * Wartet, bis ein schon erlaubtes Board erscheint, auf das `match` passt (USB-connect-Event oder
 * getDevices). Nach einem Neustart meldet sich das Board neu an (Re-Enumerate) – das alte Objekt ist
 * dann tot. Ohne frühere Erlaubnis (z. B. Pico im BOOTSEL: anderes USB-Gerät) kommt nichts → undefined,
 * dann muss der Anwender das Board mit einem Klick neu wählen.
 */
export async function waitUsb(match: (d: USBDevice) => boolean, ms = 8000, usb: Usb = navigator.usb): Promise<USBDevice | undefined> {
  const found = async () => (await usb.getDevices().catch(() => [] as USBDevice[])).find(match);
  const now = await found();
  if (now) return now;
  return new Promise((res) => {
    let done = false;
    const end = (d: USBDevice | undefined) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      usb.removeEventListener('connect', onConnect as EventListener);
      res(d);
    };
    const onConnect = (e: USBConnectionEvent) => {
      if (match(e.device)) end(e.device);
    };
    usb.addEventListener('connect', onConnect as EventListener);
    // manche Android-Versionen schicken kein connect-Event → zusätzlich nachsehen
    const poll = setInterval(() => void found().then((d) => d && end(d)), 500);
    const timer = setTimeout(() => end(undefined), ms);
  });
}

/** Dasselbe Board wieder (gleiche VID/PID, gleiche Seriennummer, falls es eine hat). */
export function sameBoard(old: Pick<USBDevice, 'vendorId' | 'productId' | 'serialNumber'>) {
  return (d: Pick<USBDevice, 'vendorId' | 'productId' | 'serialNumber'>) =>
    d.vendorId === old.vendorId && d.productId === old.productId && (!old.serialNumber || d.serialNumber === old.serialNumber);
}

/**
 * Nach einem fehlgeschlagenen Verbinden denselben Port neu holen.
 * WebUSB: Board meldet sich neu an → neues USBDevice, neu einpacken. Web Serial (PC): alter Port, wenn
 * er noch da ist, sonst der einzige neue mit gleicher VID/PID. undefined = nicht gefunden.
 */
export async function reacquire(port: SerialPort, ms = 6000): Promise<SerialPort | undefined> {
  const dev = usbDeviceOf(port);
  if (dev) {
    await new Promise((r) => setTimeout(r, 300)); // Abmelden abwarten
    const d = await waitUsb(sameBoard(dev), ms);
    return d ? wrapUsb(d) : undefined;
  }
  if (!('serial' in navigator)) return undefined;
  const info = port.getInfo();
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const ports = await navigator.serial.getPorts().catch(() => [] as SerialPort[]);
    if (ports.includes(port)) return port;
    const same = ports.filter((p) => p.getInfo().usbVendorId === info.usbVendorId && p.getInfo().usbProductId === info.usbProductId);
    if (same.length === 1) return same[0];
    await new Promise((r) => setTimeout(r, 300));
  }
  return undefined;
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

/** Pico im BOOTSEL (schon erlaubt) abwarten – nach dem 1200-Baud-Reset */
export const waitBootsel = (ms = 8000) => waitUsb((d) => usbKind(d).kind === 'bootsel', ms);

/** Pico mit laufender Firmware (serieller USB-Port, schon erlaubt) abwarten – nach dem Schreiben */
export const waitPicoBack = (ms = 20000) => waitUsb((d) => d.vendorId === 0x2e8a && usbKind(d).kind === 'cdc', ms);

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
