// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import net from 'node:net';
import { OtaAuthError } from './espota.js';
import { tr } from './i18n.js';

/*
 * OTA der ArduinoOTA-Bibliothek von Juraj Andrassy (Ethernet/WiFiNINA, auch AVR mit Optiboot):
 *   TCP zu Gerät:65280, „POST /sketch HTTP/1.1“, Basic-Auth „arduino:<passwort>“, Content-Length,
 *   danach die .bin. Antwort „HTTP/1.1 200 OK“ → Gerät kopiert die Firmware und startet neu.
 *   401 = Passwort falsch, 413 = zu groß, 500 = Speicher nicht bereit, 414 = Länge stimmt nicht.
 * Das Gerät liest Kopfzeilen genau so („Content-Length: “, „Authorization: “) → selbst schreiben.
 */

export const HTTP_OTA_PORT = 65280;

export interface HttpOtaOptions {
  host: string;
  port?: number;
  password?: string;
  data: Buffer;
  onProgress?: (sent: number, total: number) => void;
  log?: (s: string) => void;
  connectTimeoutMs?: number;
  /** Zeit ohne Fortschritt/Antwort, bis abgebrochen wird */
  idleTimeoutMs?: number;
}

const MESSAGES: Record<number, string> = {
  401: 'OTA login rejected – wrong password?',
  404: 'The device does not know the upload path – does it run the ArduinoOTA library (JAndrassy)?',
  413: 'Firmware too large for the device’s OTA buffer (max. half the flash)',
  414: 'Transfer incomplete – please try again',
  500: 'The device could not open the buffer',
};

export function httpOta(o: HttpOtaOptions): Promise<void> {
  const port = o.port ?? HTTP_OTA_PORT;
  const total = o.data.length;
  const log = o.log ?? (() => {});
  const auth = Buffer.from(`arduino:${o.password ?? ''}`).toString('base64');
  const head =
    'POST /sketch HTTP/1.1\r\n' +
    `Host: ${o.host}\r\n` +
    'Connection: close\r\n' +
    'Content-Type: application/octet-stream\r\n' +
    `Content-Length: ${total}\r\n` +
    `Authorization: Basic ${auth}\r\n` +
    '\r\n';

  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: o.host, port });
    let connected = false;
    let answer = '';
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(ct);
      sock.destroy();
      if (err) reject(err);
      else resolve();
    };
    const ct = setTimeout(() => finish(new Error(tr('Device not reachable ({host}:{port}) – powered, on the network, OTA active in the sketch?', { host: o.host, port }))), o.connectTimeoutMs ?? 10000);
    sock.setTimeout(o.idleTimeoutMs ?? 30000, () => finish(new Error(connected ? tr('Device no longer responds (timeout)') : tr('Device not reachable'))));
    sock.on('error', (e: NodeJS.ErrnoException) =>
      finish(new Error(e.code === 'ECONNREFUSED' ? tr('Connection refused ({host}:{port}) – OTA active in the sketch, correct port?', { host: o.host, port }) : e.message)),
    );
    sock.on('data', (b) => {
      answer += b.toString('latin1');
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(answer);
      if (!m) return;
      const code = Number(m[1]);
      if (code === 200) {
        o.onProgress?.(total, total);
        log(tr('Device: 200 OK – applies the firmware and restarts'));
        finish();
      } else {
        const msg = tr('{msg} (HTTP {code}, device: {host})', { msg: tr(MESSAGES[code] ?? 'Device reports an error'), code, host: o.host });
        finish(code === 401 ? new OtaAuthError(msg) : new Error(msg));
      }
    });
    sock.on('close', () => finish(new Error(answer ? tr('Unexpected answer: {a}', { a: answer.slice(0, 80) }) : tr('Connection closed by the device without an answer'))));
    sock.on('connect', async () => {
      connected = true;
      clearTimeout(ct);
      log(tr('Connected to {host}:{port}, sending {n} bytes', { host: o.host, port, n: total }));
      sock.write(head);
      const chunk = 1024;
      for (let i = 0; i < total && !done; i += chunk) {
        const ok = sock.write(o.data.subarray(i, Math.min(total, i + chunk)));
        o.onProgress?.(Math.min(total, i + chunk), total);
        if (!ok) await new Promise((r) => sock.once('drain', r));
      }
    });
  });
}

/** Intel-HEX → Binärabbild ab Adresse 0, Lücken mit 0xFF (wie avr-objcopy -O binary). */
export function hexToBin(hex: string): Buffer {
  const chunks: { addr: number; data: Buffer }[] = [];
  let base = 0;
  let end = 0;
  for (const raw of hex.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] !== ':') throw new Error(tr('Not an Intel HEX file'));
    const b = Buffer.from(line.slice(1), 'hex');
    const len = b[0];
    if (b.length !== len + 5) throw new Error(tr('HEX line damaged'));
    let sum = 0;
    for (const x of b) sum = (sum + x) & 0xff;
    if (sum !== 0) throw new Error(tr('HEX checksum wrong'));
    const addr = (b[1] << 8) | b[2];
    const type = b[3];
    const data = b.subarray(4, 4 + len);
    if (type === 0) {
      chunks.push({ addr: base + addr, data });
      end = Math.max(end, base + addr + len);
    } else if (type === 1) break;
    else if (type === 2) base = ((data[0] << 8) | data[1]) * 16;
    else if (type === 4) base = ((data[0] << 8) | data[1]) * 65536;
  }
  const out = Buffer.alloc(end, 0xff);
  for (const c of chunks) c.data.copy(out, c.addr);
  return out;
}
