// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import dgram from 'node:dgram';
import net from 'node:net';
import crypto from 'node:crypto';
import { tr } from './i18n.js';

/** Anmeldung am Gerät abgelehnt (falsches/fehlendes Passwort) → Flash versucht das andere Passwort (0.26.1) */
export class OtaAuthError extends Error {}

/*
 * Push-OTA-Protokoll von ArduinoOTA (ESP8266/ESP32/arduino-pico), wie espota.py:
 *  1. UDP an Gerät:Port  "0 <tcpPort> <größe> <md5>\n"
 *  2. Antwort "OK" oder "AUTH <nonce>" → "200 <cnonce> <antwort>\n" → "OK"
 *     - nonce 32 Zeichen (ESP8266, arduino-pico, ESP32 < 3.3.1): antwort = md5(md5(pw):nonce:cnonce)
 *     - nonce 64 Zeichen (ESP32 ≥ 3.3.1): cnonce = sha256(…), schlüssel = PBKDF2-HMAC-SHA256(
 *       sha256(pw), nonce:cnonce, 10000), antwort = sha256(schlüssel:nonce:cnonce);
 *       scheitert das, neue Einladung und dasselbe mit md5(pw) (Geräte mit altem Passwort-Hash)
 *  3. Gerät verbindet sich per TCP zu uns, wir senden die Firmware, Gerät quittiert mit "OK".
 * Eigene Umsetzung, damit kein Python nötig ist.
 */

const md5 = (s: string | Buffer) => crypto.createHash('md5').update(s).digest('hex');
const sha256 = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');

/** Antwort auf die Anmelde-Aufforderung (siehe oben). */
export function authResponse(nonce: string, password: string, cnonceText: string, pwHash: 'sha256' | 'md5' = 'sha256') {
  if (nonce.length !== 64) {
    const cnonce = md5(cnonceText);
    return { cnonce, response: md5(`${md5(password)}:${nonce}:${cnonce}`) };
  }
  const cnonce = sha256(cnonceText);
  const ph = pwHash === 'md5' ? md5(password) : sha256(password);
  const key = crypto.pbkdf2Sync(ph, `${nonce}:${cnonce}`, 10000, 32, 'sha256').toString('hex');
  return { cnonce, response: sha256(`${key}:${nonce}:${cnonce}`) };
}

export interface OtaOptions {
  host: string;
  port: number;
  password?: string;
  data: Buffer;
  filename?: string;
  onProgress?: (sent: number, total: number) => void;
  log?: (s: string) => void;
  inviteTimeoutMs?: number;
  /** Höchstens so lange auf die Quittung eines Blocks warten (Standard 10 s wie espota.py) */
  ackTimeoutMs?: number;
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
            reject(new Error(tr('No answer from {addr} – device off, wrong IP/port or OTA not active', { addr: `${o.host}:${o.port}` })));
            return;
          }
          sock.send(msg, o.port, o.host, (err) => err && reject(err));
          timer = setTimeout(send, timeout);
        };
        sock.on('message', onMsg);
        send();
      });

    log(tr('Invitation to {addr} ({n} bytes, MD5 {md5})', { addr: `${o.host}:${o.port}`, n: o.data.length, md5: fileMd5 }));
    const inviteTries = Math.max(1, Math.round((o.inviteTimeoutMs ?? 10000) / 1000));
    const invite = () => ask(`0 ${tcpPort} ${o.data.length} ${fileMd5}\n`, inviteTries, 1000);
    const reply = await invite();
    if (reply.startsWith('AUTH')) {
      if (!o.password) throw new OtaAuthError(tr('The device requires an OTA password (ota: password:)'));
      const cnonceText = `${o.filename ?? 'firmware.bin'}${o.data.length}${fileMd5}${o.host}`;
      const tryAuth = async (nonce: string, pwHash: 'sha256' | 'md5') => {
        const { cnonce, response } = authResponse(nonce, o.password!, cnonceText, pwHash);
        // Gerät rechnet bei SHA256 10 000 PBKDF2-Runden → großzügig warten
        return ask(`200 ${cnonce} ${response}\n`, 1, 15000).catch(() => tr('no answer'));
      };
      const nonce = reply.split(/\s+/)[1] ?? '';
      log(nonce.length === 64 ? tr('Logging in (SHA256) …') : tr('Logging in …'));
      let ans = await tryAuth(nonce, 'sha256');
      if (ans !== 'OK' && nonce.length === 64) {
        // ältere Firmware mit MD5-Passwort-Hash: neue Einladung, zweiter Versuch
        const again = await invite();
        if (again.startsWith('AUTH')) {
          log(tr('Logging in with MD5 password hash …'));
          ans = await tryAuth(again.split(/\s+/)[1] ?? '', 'md5');
        }
      }
      if (ans !== 'OK') throw new OtaAuthError(tr('OTA login rejected – wrong password? (device: {ans})', { ans }));
    } else if (reply !== 'OK') throw new Error(tr('Unexpected answer: {reply}', { reply }));

    log(tr('Waiting for the connection from the device …'));
    const conn = await new Promise<net.Socket>((resolve, reject) => {
      // Docker ohne HA: im Bridge-Netz (ports:) kommt der Rückruf auf dem Zufallsport nie an (Abnahme A17 M3)
      const docker = process.env.SKETCHYARD_DOCKER === '1' && !process.env.SUPERVISOR_TOKEN;
      const msg = docker
        ? tr('The device did not call back. In Docker, OTA needs network_mode: host in docker-compose.yml (with ports: only building, USB and logs work)')
        : tr('The device did not call back (firewall on the PC/container? An incoming TCP connection is needed)');
      const t = setTimeout(() => reject(new Error(msg)), 15000);
      server.once('connection', (c) => {
        clearTimeout(t);
        resolve(c);
      });
    });
    conn.setNoDelay(true);
    let answer = '';
    let closed = false;
    // Gleichschritt wie espota.py: nach jedem Block auf die Quittung des Geräts warten. Sonst liest
    // ArduinoOTA (z. B. arduino-pico: Update.write(client)) ohne Pause durch, solange Daten da sind –
    // Sketche, die den Watchdog nur in onProgress füttern, starten dann mitten im Update neu.
    let acks = 0;
    let ackWaiter: (() => void) | null = null;
    const done = new Promise<void>((resolve, reject) => {
      conn.on('data', (b) => {
        acks++;
        ackWaiter?.();
        answer += b.toString('utf8');
        if (answer.includes('OK')) resolve();
        else if (/E(RR|rror)/.test(answer)) reject(new Error(tr('The device reports an error: {msg}', { msg: answer.replace(/\d+/g, '').trim() })));
      });
      conn.on('close', () => {
        closed = true;
        if (!answer.includes('OK')) reject(new Error(tr('The device closed the connection before reporting “OK”')));
      });
      conn.on('error', reject);
    });
    done.catch(() => {});
    const CHUNK = 1460;
    const ackTimeout = o.ackTimeoutMs ?? 10000;
    for (let off = 0; off < o.data.length && !closed; off += CHUNK) {
      const part = o.data.subarray(off, off + CHUNK);
      const before = acks;
      // Nicht ewig auf „drain“ warten: Verbindung weg (Gerät neu gestartet) oder 30 s Stillstand → abbrechen
      if (!conn.write(part)) await drained(conn);
      if (acks === before && !closed) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(() => {
            ackWaiter = null;
            conn.off('close', end);
            conn.destroy();
            reject(new Error(tr('The device does not confirm the data ({s} s) – transfer aborted', { s: ackTimeout / 1000 })));
          }, ackTimeout);
          const end = () => {
            clearTimeout(t);
            ackWaiter = null;
            conn.off('close', end);
            resolve();
          };
          ackWaiter = end;
          conn.once('close', end);  // Abbruch meldet dann `done` mit der passenden Meldung
        });
      }
      o.onProgress?.(Math.min(off + CHUNK, o.data.length), o.data.length);
    }
    if (closed) await done;
    log(tr('Transferred, the device checks and restarts …'));
    let to: NodeJS.Timeout | undefined;
    try {
      await Promise.race([done, new Promise((_, rej) => (to = setTimeout(() => rej(new Error(tr('No confirmation from the device within 60 s'))), 60000)))]);
    } finally {
      clearTimeout(to);
    }
    conn.end();
    log(tr('The device reported “OK”'));
  } finally {
    sock.close();
    server.close();
  }
}

/** Wartet, bis der Sendepuffer wieder frei ist – mit Abbruch bei Verbindungsende oder Stillstand. */
export function drained(conn: net.Socket, stallMs = 30000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const off = () => {
      clearTimeout(t);
      conn.off('drain', ok);
      conn.off('close', gone);
      conn.off('error', gone);
    };
    const ok = () => (off(), resolve());
    const gone = () => (off(), reject(new Error(tr('Connection to the device lost (device restarted?)'))));
    const t = setTimeout(() => {
      off();
      conn.destroy();
      reject(new Error(tr('The device has not accepted data for {s} s – transfer aborted', { s: stallMs / 1000 })));
    }, stallMs);
    if (conn.destroyed) return gone();
    conn.once('drain', ok);
    conn.once('close', gone);
    conn.once('error', gone);
  });
}
