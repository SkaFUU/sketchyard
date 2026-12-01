import net from 'node:net';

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
  401: 'OTA-Anmeldung abgelehnt – Passwort falsch?',
  404: 'Gerät kennt den Upload-Pfad nicht – läuft dort die ArduinoOTA-Bibliothek (JAndrassy)?',
  413: 'Firmware zu groß für den OTA-Zwischenspeicher des Geräts (max. halber Flash)',
  414: 'Übertragung unvollständig – bitte nochmal versuchen',
  500: 'Gerät konnte den Zwischenspeicher nicht öffnen',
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
    const ct = setTimeout(() => finish(new Error(`Gerät nicht erreichbar (${o.host}:${port}) – an, im Netz, OTA im Sketch aktiv?`)), o.connectTimeoutMs ?? 10000);
    sock.setTimeout(o.idleTimeoutMs ?? 30000, () => finish(new Error(connected ? 'Gerät antwortet nicht mehr (Zeitüberschreitung)' : 'Gerät nicht erreichbar')));
    sock.on('error', (e: NodeJS.ErrnoException) =>
      finish(new Error(e.code === 'ECONNREFUSED' ? `Verbindung abgelehnt (${o.host}:${port}) – OTA im Sketch aktiv, richtiger Port?` : e.message)),
    );
    sock.on('data', (b) => {
      answer += b.toString('latin1');
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(answer);
      if (!m) return;
      const code = Number(m[1]);
      if (code === 200) {
        o.onProgress?.(total, total);
        log('Gerät: 200 OK – übernimmt die Firmware und startet neu');
        finish();
      } else finish(new Error(`${MESSAGES[code] ?? 'Gerät meldet Fehler'} (HTTP ${code}, Gerät: ${o.host})`));
    });
    sock.on('close', () => finish(new Error(answer ? `Unerwartete Antwort: ${answer.slice(0, 80)}` : 'Verbindung vom Gerät getrennt, ohne Antwort')));
    sock.on('connect', async () => {
      connected = true;
      clearTimeout(ct);
      log(`Verbunden mit ${o.host}:${port}, sende ${total} Bytes`);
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
    if (line[0] !== ':') throw new Error('Keine Intel-HEX-Datei');
    const b = Buffer.from(line.slice(1), 'hex');
    const len = b[0];
    if (b.length !== len + 5) throw new Error('HEX-Zeile beschädigt');
    let sum = 0;
    for (const x of b) sum = (sum + x) & 0xff;
    if (sum !== 0) throw new Error('HEX-Prüfsumme falsch');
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
