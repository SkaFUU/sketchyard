// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Nur für Tests: eine Node-Schnittstelle (serialport) mit der Web-Serial-Oberfläche, damit der
// Browser-Flash-Code (web/src/lib/usb/*) ohne Auswahldialog gegen echte Boards laufen kann.
import { SerialPort as NodePort } from 'serialport';

export class NodeSerialPort {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private p: NodePort | null = null;
  constructor(
    private path: string,
    private info: { usbVendorId?: number; usbProductId?: number } = {},
  ) {}

  static async find(path: string) {
    const all = await NodePort.list();
    const hit = all.find((x) => x.path === path);
    if (!hit) throw new Error(`${path} nicht vorhanden`);
    return new NodeSerialPort(path, { usbVendorId: hit.vendorId ? parseInt(hit.vendorId, 16) : undefined, usbProductId: hit.productId ? parseInt(hit.productId, 16) : undefined });
  }

  getInfo() {
    return this.info;
  }

  async open(o: { baudRate: number }) {
    const p = new NodePort({ path: this.path, baudRate: o.baudRate, autoOpen: false });
    await new Promise<void>((res, rej) => p.open((e) => (e ? rej(e) : res())));
    this.p = p;
    this.readable = new ReadableStream<Uint8Array>({
      start(ctrl) {
        p.on('data', (d: Buffer) => ctrl.enqueue(new Uint8Array(d)));
        p.on('close', () => {
          try {
            ctrl.close();
          } catch {
            /* schon zu */
          }
        });
        p.on('error', (e) => ctrl.error(e));
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) =>
        new Promise<void>((res, rej) => {
          p.write(Buffer.from(chunk), (e) => (e ? rej(e) : p.drain(() => res())));
        }),
    });
  }

  // serialport setzt nicht genannte Leitungen auf Vorgaben (DTR/RTS an) – Web Serial lässt sie
  // unverändert. Deshalb Zustand merken und immer beide setzen.
  private dtr = true;
  private rts = true;
  async setSignals(s: { dataTerminalReady?: boolean; requestToSend?: boolean }) {
    if (s.dataTerminalReady !== undefined) this.dtr = s.dataTerminalReady;
    if (s.requestToSend !== undefined) this.rts = s.requestToSend;
    await new Promise<void>((res, rej) => this.p!.set({ dtr: this.dtr, rts: this.rts }, (e) => (e ? rej(e) : res())));
  }

  async close() {
    const p = this.p;
    this.p = null;
    if (p?.isOpen) await new Promise<void>((res) => p.close(() => res()));
    this.readable = this.writable = null;
  }

  // Web-Serial-Ereignisse (esptool-js ruft das ggf. auf)
  addEventListener() {}
  removeEventListener() {}
}
