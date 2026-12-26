// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.26: USB-Seriell-Wandler ohne CDC am Handy (WebUSB) – Silicon Labs CP210x und FTDI.
// Beide sprechen über eine Hersteller-Schnittstelle (Klasse 0xFF) mit Bulk-IN/OUT; Baudrate und
// DTR/RTS gehen über Vendor-Control-Requests. Das Objekt verhält sich wie ein Web-Serial-SerialPort
// (open/close/readable/writable/setSignals/getInfo) plus setBaudRate (esptool-js wechselt die Baudrate
// dann ohne Schließen). Nur 8N1, keine Flusskontrolle – mehr braucht Flashen und Improv nicht.

const VENDOR_CLASS = 0xff;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Dev = Pick<
  USBDevice,
  | 'vendorId'
  | 'productId'
  | 'opened'
  | 'configuration'
  | 'open'
  | 'close'
  | 'selectConfiguration'
  | 'claimInterface'
  | 'releaseInterface'
  | 'controlTransferOut'
  | 'transferIn'
  | 'transferOut'
  | 'clearHalt'
>;

export type Ctrl = { request: number; value: number; index: number; data?: Uint8Array; recipient: 'device' | 'interface'; type?: 'vendor' | 'class' };

function ok(r: USBOutTransferResult | USBInTransferResult, what: string) {
  if (r.status !== 'ok') throw new Error(`USB ${what}: ${r.status}`);
}

/** Gemeinsamer Teil: Schnittstelle finden, Streams über Bulk-Endpunkte, Control-Requests der Reihe nach. */
export abstract class VendorSerialPort {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  protected iface: number | null = null;
  /** weitere Schnittstellen, die mitbelegt werden (CDC: die Steuer-Schnittstelle) */
  protected also: number[] = [];
  protected multi = false;
  protected epIn: number | null = null;
  protected epOut: number | null = null;
  protected packetIn = 64;
  protected dtr = false;
  protected rts = false;
  private running = false;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(public readonly device: Dev) {}

  protected abstract init(baud: number): Promise<void>;
  abstract setBaudRate(baud: number): Promise<void>;
  protected abstract writeSignals(): Promise<void>;
  /** Eingangsdaten eines Transfers in Nutzdaten wandeln (FTDI: Statusbytes weg). */
  protected payload(data: Uint8Array): Uint8Array {
    return data;
  }

  getInfo(): SerialPortInfo {
    return { usbVendorId: this.device.vendorId, usbProductId: this.device.productId };
  }

  async open(options: { baudRate?: number } = {}) {
    if (this.device.opened) await this.close();
    await this.device.open();
    if (!this.device.configuration || this.device.configuration.configurationValue !== 1) await this.device.selectConfiguration(1);
    this.findInterface();
    if (this.iface === null) throw new Error('No bulk interface found');
    for (const i of this.also) await this.device.claimInterface(i);
    await this.device.claimInterface(this.iface);
    await this.init(options.baudRate ?? 115200);
    this.streams();
  }

  async close() {
    this.running = false;
    this.readable = null;
    this.writable = null;
    if (this.device.opened) {
      for (const i of [...this.also, ...(this.iface !== null ? [this.iface] : [])]) await this.device.releaseInterface(i).catch(() => undefined);
      await this.device.close().catch(() => undefined);
    }
    this.iface = null;
  }

  async setSignals(s: { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean }) {
    if (s.dataTerminalReady !== undefined) this.dtr = s.dataTerminalReady;
    if (s.requestToSend !== undefined) this.rts = s.requestToSend;
    await this.writeSignals();
  }

  asSerialPort() {
    return this;
  }

  protected ctrl(c: Ctrl) {
    const run = this.queue.then(async () => {
      if (!this.device.opened) throw new Error('USB device is not open');
      const r = await this.device.controlTransferOut(
        { requestType: c.type ?? 'vendor', recipient: c.recipient, request: c.request, value: c.value, index: c.index },
        c.data as BufferSource | undefined,
      );
      ok(r, `request 0x${c.request.toString(16)}`);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  protected findInterface() {
    const ifs = this.device.configuration?.interfaces ?? [];
    this.multi = ifs.filter((i) => i.alternates[0]?.interfaceClass === VENDOR_CLASS).length > 1;
    for (const i of ifs) {
      const alt = i.alternates[0];
      if (alt?.interfaceClass !== VENDOR_CLASS) continue;
      const inn = alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'in');
      const out = alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'out');
      if (inn && out) {
        this.iface = i.interfaceNumber;
        this.epIn = inn.endpointNumber;
        this.epOut = out.endpointNumber;
        this.packetIn = inn.packetSize || 64;
        return;
      }
    }
  }

  private streams() {
    const epIn = this.epIn!;
    const epOut = this.epOut!;
    this.running = true;
    this.readable = new ReadableStream<Uint8Array>({
      pull: async (ctl) => {
        while (this.running && this.device.opened) {
          try {
            const r = await this.device.transferIn(epIn, this.packetIn * 8);
            if (r.status === 'stall') {
              await this.device.clearHalt('in', epIn);
              continue;
            }
            if (r.status === 'ok' && r.data && r.data.byteLength > 0) {
              const p = this.payload(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
              if (p.length > 0) {
                ctl.enqueue(p);
                return;
              }
            }
          } catch (e) {
            if (this.running && this.device.opened) throw e;
            break; // geschlossen → Stream beenden, wartende Leser nicht hängen lassen
          }
        }
        try {
          ctl.close();
        } catch {
          /* schon geschlossen */
        }
      },
      cancel: () => {
        this.running = false;
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: async (chunk) => {
        if (!this.device.opened) throw new Error('USB device is not open');
        ok(await this.device.transferOut(epOut, chunk as BufferSource), 'bulk OUT');
      },
    });
  }
}

// ---- Silicon Labs CP210x (AN571) ----
const CP_IFC_ENABLE = 0x00;
const CP_SET_LINE_CTL = 0x03;
const CP_SET_MHS = 0x07;
const CP_SET_BAUDRATE = 0x1e;
const CP_PURGE = 0x12;

/** Wert für SET_MHS: Bit 0 DTR, Bit 1 RTS, Bit 8/9 = „diese Leitung ändern“. */
export const cp210xMhs = (dtr: boolean, rts: boolean) => (dtr ? 1 : 0) | (rts ? 2 : 0) | 0x0300;

export class Cp210xPort extends VendorSerialPort {
  private req(request: number, value: number, data?: Uint8Array) {
    return this.ctrl({ request, value, index: this.iface ?? 0, data, recipient: 'interface' });
  }
  protected async init(baud: number) {
    await this.req(CP_IFC_ENABLE, 1);
    await this.req(CP_SET_LINE_CTL, 0x0800); // 8 Datenbits, keine Parität, 1 Stoppbit
    await this.setBaudRate(baud);
    await this.req(CP_PURGE, 0x0f).catch(() => undefined); // nicht jeder CP210x kennt PURGE
    await this.setSignals({ dataTerminalReady: false, requestToSend: false });
  }
  async setBaudRate(baud: number) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, baud, true);
    await this.req(CP_SET_BAUDRATE, 0, b);
    await sleep(20);
  }
  protected writeSignals() {
    return this.req(CP_SET_MHS, cp210xMhs(this.dtr, this.rts));
  }
  async close() {
    if (this.device.opened && this.iface !== null) await this.req(CP_IFC_ENABLE, 0).catch(() => undefined);
    await super.close();
  }
}

// ---- FTDI FT232R / FT231X / FT2232 (ftdi_sio) ----
const FT_RESET = 0x00;
const FT_MODEM_CTRL = 0x01;
const FT_SET_FLOW_CTRL = 0x02;
const FT_SET_BAUD_RATE = 0x03;
const FT_SET_DATA = 0x04;
const FT_SET_LATENCY = 0x09;

/** 32-Bit-Teiler für FT232BM/R/X: Basistakt 3 MHz, Achtel als Code in Bit 14–16 (wie ftdi_sio). */
export function ftdiDivisor(baud: number): number {
  const frac = [0, 3, 2, 4, 1, 5, 6, 7];
  const d3 = Math.round(48_000_000 / (2 * baud));
  let d = (d3 >> 3) | (frac[d3 & 7] << 14);
  if (d === 1) d = 0; // 3 MBaud
  else if (d === 0x4001) d = 1; // 2 MBaud
  return d;
}

/** wValue/wIndex für SET_BAUD_RATE. Einkanal-Chips: Index = obere Bits; Mehrkanal: Bits + Kanal (A=1). */
export function ftdiBaudArgs(baud: number, port?: number): { value: number; index: number } {
  const d = ftdiDivisor(baud);
  return port ? { value: d & 0xffff, index: ((d >> 8) & 0xff00) | port } : { value: d & 0xffff, index: d >> 16 };
}

/** Jedes USB-Paket beginnt mit 2 Statusbytes – die fallen weg. */
export function ftdiStrip(data: Uint8Array, packet: number): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < data.length; i += packet) {
    const end = Math.min(i + packet, data.length);
    for (let j = i + 2; j < end; j++) out.push(data[j]);
  }
  return Uint8Array.from(out);
}

export class FtdiPort extends VendorSerialPort {
  private get port() {
    return this.multi ? (this.iface ?? 0) + 1 : 0;
  }
  private req(request: number, value: number, index = this.port) {
    return this.ctrl({ request, value, index, recipient: 'device' });
  }
  protected async init(baud: number) {
    await this.req(FT_RESET, 0);
    await this.req(FT_SET_FLOW_CTRL, 0);
    await this.req(FT_SET_DATA, 0x0008); // 8N1
    await this.req(FT_SET_LATENCY, 4).catch(() => undefined); // kurze Antwortzeit für STK500/esptool
    await this.setBaudRate(baud);
    await this.setSignals({ dataTerminalReady: false, requestToSend: false });
  }
  async setBaudRate(baud: number) {
    const a = ftdiBaudArgs(baud, this.multi ? this.port : undefined);
    await this.ctrl({ request: FT_SET_BAUD_RATE, value: a.value, index: a.index, recipient: 'device' });
    await sleep(20);
  }
  protected writeSignals() {
    // Bit 0 DTR, Bit 1 RTS, Bit 8/9 = „diese Leitung ändern“
    return this.req(FT_MODEM_CTRL, (this.dtr ? 1 : 0) | (this.rts ? 2 : 0) | 0x0300);
  }
  protected payload(data: Uint8Array) {
    return ftdiStrip(data, this.packetIn);
  }
}

// ---- USB-CDC-ACM (Arduino Uno/Mega mit 16U2, 0.26) ----
// Eigener Weg statt web-serial-polyfill: die Polyfill meldete am Uno nach dem DTR-Reset nur einen
// String-Fehler (HW-Test 2026-12-26). Gleiche Stream-Technik wie CP210x/FTDI, nur Class-Requests.
const CDC_SET_LINE_CODING = 0x20;
const CDC_SET_CONTROL_LINE_STATE = 0x22;

/** 7 Bytes LINE_CODING: Baudrate (LE), 1 Stoppbit, keine Parität, 8 Datenbits. */
export function cdcLineCoding(baud: number): Uint8Array {
  const b = new Uint8Array(7);
  new DataView(b.buffer).setUint32(0, baud, true);
  b[6] = 8;
  return b;
}

export class CdcPort extends VendorSerialPort {
  private ctl = 0;
  protected findInterface() {
    const ifs = this.device.configuration?.interfaces ?? [];
    const c = ifs.find((i) => i.alternates[0]?.interfaceClass === 2);
    for (const i of ifs) {
      const alt = i.alternates[0];
      if (alt?.interfaceClass !== 10) continue;
      const inn = alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'in');
      const out = alt.endpoints.find((e) => e.type === 'bulk' && e.direction === 'out');
      if (inn && out) {
        this.iface = i.interfaceNumber;
        this.epIn = inn.endpointNumber;
        this.epOut = out.endpointNumber;
        this.packetIn = inn.packetSize || 64;
        this.ctl = c?.interfaceNumber ?? i.interfaceNumber;
        this.also = c && c.interfaceNumber !== i.interfaceNumber ? [c.interfaceNumber] : [];
        return;
      }
    }
  }
  private req(request: number, value: number, data?: Uint8Array) {
    return this.ctrl({ request, value, index: this.ctl, data, recipient: 'interface', type: 'class' });
  }
  protected async init(baud: number) {
    await this.setBaudRate(baud);
    await this.setSignals({ dataTerminalReady: false, requestToSend: false });
  }
  async setBaudRate(baud: number) {
    await this.req(CDC_SET_LINE_CODING, 0, cdcLineCoding(baud));
  }
  protected async writeSignals() {
    // Caterina-Bootloader (Leonardo/Micro) kennt SET_CONTROL_LINE_STATE nicht → „stall“; Signale sind dort egal
    await this.req(CDC_SET_CONTROL_LINE_STATE, (this.dtr ? 1 : 0) | (this.rts ? 2 : 0)).catch((e: Error) => {
      if (!/stall/.test(e.message)) throw e;
    });
  }
}