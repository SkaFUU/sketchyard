import dgram from 'node:dgram';
import net from 'node:net';
import crypto from 'node:crypto';

/*
 * Push-OTA-Protokoll von ArduinoOTA (ESP8266/ESP32/arduino-pico), wie espota.py:
 *  1. UDP an Gerät:Port  "0 <tcpPort> <größe> <md5>\n"
 *  2. Antwort "OK" oder "AUTH <nonce>" → "200 <cnonce> <md5(md5(pw):nonce:cnonce)>\n" → "OK"
 *  3. Gerät verbindet sich per TCP zu uns, wir senden die Firmware, Gerät quittiert mit "OK".
 * Eigene Umsetzung, damit kein Python nötig ist.
 */

const md5 = (s: string | Buffer) => crypto.createHash('md5').update(s).digest('hex');

export interface OtaOptions {
  host: string;
  port: number;
  password?: string;
  data: Buffer;
  filename?: string;
  onProgress?: (sent: number, total: number) => void;
  log?: (s: string) => void;
  inviteTimeoutMs?: number;
}

export async function espota(o: OtaOptions): Promise<void> {
  const log = o.log ?? (() => {});
  const fileMd5 = md5(o.data);
  const server = net.createServer();
  await new Promise<void>((res, rej) => {
    server.once('error', rej);
    server.listen(0, '0.0.0.0', () => res());
  });
  const tcpPort = (server.address() as net.AddressInfo).port;
  const sock = dgram.createSocket('udp4');
  try {
    await new Promise<void>((res, rej) => {
      sock.once('error', rej);
      sock.bind(0, () => res());
    });
    const ask = (msg: string, tries: number, timeout: number) =>
      new Promise<string>((resolve, reject) => {
        let n = 0;
        let timer: NodeJS.Timeout;
        const onMsg = (b: Buffer) => {
          clearTimeout(timer);
          sock.off('message', onMsg);
          resolve(b.toString('utf8').trim());
        };
        const send = () => {
          if (n++ >= tries) {
            sock.off('message', onMsg);
            reject(new Error(`Keine Antwort von ${o.host}:${o.port} – Gerät aus, falsche IP/Port oder OTA nicht aktiv`));
            return;
          }
          sock.send(msg, o.port, o.host, (err) => err && reject(err));
          timer = setTimeout(send, timeout);
        };
        sock.on('message', onMsg);
        send();
      });

    log(`Einladung an ${o.host}:${o.port} (${o.data.length} Bytes, MD5 ${fileMd5})`);
    const inviteTries = Math.max(1, Math.round((o.inviteTimeoutMs ?? 10000) / 1000));
    let reply = await ask(`0 ${tcpPort} ${o.data.length} ${fileMd5}\n`, inviteTries, 1000);
    if (reply.startsWith('AUTH')) {
      if (!o.password) throw new Error('Gerät verlangt ein OTA-Passwort (ota: password:)');
      const nonce = reply.split(/\s+/)[1];
      const cnonce = md5(`${o.filename ?? 'firmware.bin'}${o.data.length}${fileMd5}${o.host}`);
      const result = md5(`${md5(o.password)}:${nonce}:${cnonce}`);
      log('Anmeldung …');
      reply = await ask(`200 ${cnonce} ${result}\n`, 1, 10000);
      if (reply !== 'OK') throw new Error('OTA-Passwort falsch');
    } else if (reply !== 'OK') throw new Error(`Unerwartete Antwort: ${reply}`);

    log('Warte auf Verbindung vom Gerät …');
    const conn = await new Promise<net.Socket>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Gerät hat sich nicht zurückgemeldet (Firewall am PC/Container? Eingehende TCP-Verbindung nötig)')), 15000);
      server.once('connection', (c) => {
        clearTimeout(t);
        resolve(c);
      });
    });
    conn.setNoDelay(true);
    let answer = '';
    let closed = false;
    const done = new Promise<void>((resolve, reject) => {
      conn.on('data', (b) => {
        answer += b.toString('utf8');
        if (answer.includes('OK')) resolve();
        else if (/E(RR|rror)/.test(answer)) reject(new Error(`Gerät meldet Fehler: ${answer.replace(/\d+/g, '').trim()}`));
      });
      conn.on('close', () => {
        closed = true;
        if (!answer.includes('OK')) reject(new Error('Verbindung vom Gerät getrennt, bevor es „OK“ gemeldet hat'));
      });
      conn.on('error', reject);
    });
    done.catch(() => {});
    const CHUNK = 1460;
    for (let off = 0; off < o.data.length && !closed; off += CHUNK) {
      const part = o.data.subarray(off, off + CHUNK);
      if (!conn.write(part)) await new Promise((r) => conn.once('drain', r));
      o.onProgress?.(Math.min(off + CHUNK, o.data.length), o.data.length);
    }
    log('Übertragen, Gerät prüft und startet neu …');
    let to: NodeJS.Timeout | undefined;
    try {
      await Promise.race([done, new Promise((_, rej) => (to = setTimeout(() => rej(new Error('Keine Bestätigung vom Gerät innerhalb 60 s')), 60000)))]);
    } finally {
      clearTimeout(to);
    }
    conn.end();
    log('Gerät hat „OK“ gemeldet');
  } finally {
    sock.close();
    server.close();
  }
}
