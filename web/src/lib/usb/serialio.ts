// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Kleine Hilfe für Web Serial: Bytes lesen mit Zeitlimit, schreiben, DTR/RTS.
import { t } from '../i18n';

export class SerialIO {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private buf: number[] = [];
  private pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  constructor(public port: SerialPort) {}

  async open(baudRate: number) {
    await this.port.open({ baudRate, bufferSize: 4096 });
    this.reader = this.port.readable!.getReader();
  }

  async close() {
    try {
      await this.reader?.cancel();
    } catch {
      /* schon zu */
    }
    this.reader?.releaseLock();
    this.reader = null;
    this.pending = null;
    await this.port.close().catch(() => undefined);
  }

  async write(bytes: ArrayLike<number>) {
    const w = this.port.writable!.getWriter();
    try {
      await w.write(Uint8Array.from(bytes as number[]));
    } finally {
      w.releaseLock();
    }
  }

  async signals(dtr: boolean, rts: boolean) {
    await this.port.setSignals({ dataTerminalReady: dtr, requestToSend: rts });
  }

  /** Eingangspuffer leeren (alte Bytes vom laufenden Programm verwerfen). */
  async drain(ms = 50) {
    while (await this.fill(ms)) {
      /* weiter lesen */
    }
    this.buf = [];
  }

  /** Genau n Bytes lesen, sonst Fehler nach timeout ms. */
  async read(n: number, timeout = 1000): Promise<number[]> {
    const end = Date.now() + timeout;
    while (this.buf.length < n) {
      const left = end - Date.now();
      if (left <= 0 || !(await this.fill(left))) {
        const e = new Error(t('Timeout – no answer from the board'));
        e.name = 'TimeoutError';
        throw e;
      }
    }
    return this.buf.splice(0, n);
  }

  private async fill(ms: number): Promise<boolean> {
    if (!this.reader) throw new Error(t('Port not open'));
    this.pending ??= this.reader.read();
    const r = await Promise.race([this.pending, new Promise<null>((res) => setTimeout(() => res(null), ms))]);
    if (r === null) return false;
    this.pending = null;
    if (r.done) throw new Error(t('Connection lost (cable unplugged?)'));
    for (const b of r.value) this.buf.push(b);
    return true;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
