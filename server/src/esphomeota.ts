// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import net from 'node:net';
import { devEvents, type DevReport, type Runtime } from './devstate.js';
import { drained, OtaAuthError, type OtaOptions } from './espota.js';
import { tr } from './i18n.js';

/*
 * Umstieg von ESPHome per OTA (1.2): Auf dem Gerät läuft noch ESPHome, wir senden die Sketchyard-Firmware
 * über das OTA-Protokoll von ESPHome (TCP, Gerät ist der Server). Eigene Umsetzung nach dem Protokoll:
 *  1. Magic 6C 26 F7 5C 45 → 00 + Version (1 oder 2)
 *  2. Merkmale (SHA256-Anmeldung, erweitert) → 48 + Merkmale des Geräts (erweitert) oder 40/46 (älter)
 *  3. Anmeldung: 41 = keine nötig; 02 = SHA256, 01 = MD5: Nonce (hex) → cnonce + hash(passwort nonce cnonce) → 41
 *  4. nur erweitert: OTA-Art 00 (App); dann Größe (4 Byte, big-endian) → 42, MD5 (hex) → 43
 *  5. Daten in Blöcken zu 8192 Byte, bei Version 2 nach jedem Block 47
 *  6. 44 (alles da), 45 (geprüft) → wir quittieren mit 00, Gerät startet neu
 * Ab 80 sind es Fehler. Komprimiert wird nicht.
 */

const MAGIC = Buffer.from([0x6c, 0x26, 0xf7, 0x5c, 0x45]);
const FEATURES = 0x02 | 0x04; // SHA256-Anmeldung | erweitertes Protokoll
const BLOCK = 8192;
/** Standard-Port des ESPHome-OTA auf dem ESP32 */
export const ESPHOME_PORT = 3232;

const hash = (algo: 'md5' | 'sha256', s: string | Buffer) => crypto.createHash(algo).update(s).digest('hex');

function errorText(code: number): string {
  switch (code) {
    case 0x80: return tr('the start of the firmware is invalid');
    case 0x81: case 0x83: case 0x84: return tr('writing or checking the firmware failed – wrong chip?');
    case 0x85: return tr('switch the device off and on once, then try again');
    case 0x86: case 0x87: return tr('the flash size in the firmware does not match the device');
    case 0x88: case 0x89: return tr('the firmware is larger than the OTA area on the device');
    case 0x8a: return tr('the device has no OTA partition');
    case 0x8b: return tr('checksum wrong – transfer disturbed');
    case 0x8d: return tr('the device only accepts signed firmware');
    case 0x94: return tr('the device requires an encrypted update');
    case 0x95: return tr('another update is already running');
    default: return tr('unknown error');
  }
}
const hex = (n: number) => `0x${n.toString(16).padStart(2, '0')}`;

/** Liest genau so viele Bytes, wie das Protokoll erwartet; meldet Verbindungsende und Zeitüberschreitung. */
class Reader {
  private buf = Buffer.alloc(0);
  private ended = false;
  private wake: (() => void) | undefined;
  constructor(private sock: net.Socket) {
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.wake?.();
    });
    const end = () => {
      this.ended = true;
      this.wake?.();
    };
    sock.on('close', end);
    sock.on('end', end);
    sock.on('error', end);
  }
  /** Schon empfangenes Byte ansehen (Fehler mitten in der Übertragung) */
  peek(): number | undefined {
    return this.buf[0];
  }
  async take(n: number, timeoutMs: number): Promise<Buffer> {
    const until = Date.now() + timeoutMs;
    while (this.buf.length < n) {
      if (this.ended) throw new Error(tr('Connection to the device lost (device restarted?)'));
      const left = until - Date.now();
      if (left <= 0) {
        this.sock.destroy();
        throw new Error(tr('No answer from the device within {s} s', { s: Math.round(timeoutMs / 1000) }));
      }
      await new Promise<void>((res) => {
        const t = setTimeout(res, left);
        this.wake = () => (clearTimeout(t), res());
      });
      this.wake = undefined;
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
  /** Ein Antwortbyte; Fehlercodes werden zur Meldung */
  async code(timeoutMs: number, expect?: number): Promise<number> {
    const c = (await this.take(1, timeoutMs))[0];
    if (c === 0x82) throw new OtaAuthError(tr('ESPHome rejected the password'));
    if (c >= 0x80) throw new Error(tr('ESPHome reports an error: {msg} ({code})', { msg: errorText(c), code: hex(c) }));
    if (expect !== undefined && c !== expect) throw new Error(tr('Unexpected answer: {reply}', { reply: hex(c) }));
    return c;
  }
}

function connect(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    const fail = () => {
      clearTimeout(t);
      s.destroy();
      reject(new Error(tr('No ESPHome at {addr} – device off, wrong address or OTA not enabled in ESPHome', { addr: `${host}:${port}` })));
    };
    const t = setTimeout(fail, timeoutMs);
    s.once('error', fail);
    s.once('connect', () => {
      clearTimeout(t);
      s.off('error', fail);
      s.setNoDelay(true);
      resolve(s);
    });
  });
}

export interface EsphomeOtaOptions extends OtaOptions {
  /** Wartezeit je Antwort beim Anmelden (Standard 60 s) und beim Schreiben (Standard 160 s), wie ESPHome selbst */
  handshakeTimeoutMs?: number;
  dataTimeoutMs?: number;
}

export async function esphomeOta(o: EsphomeOtaOptions): Promise<void> {
  const log = o.log ?? (() => {});
  const hs = o.handshakeTimeoutMs ?? 60_000;
  const dt = o.dataTimeoutMs ?? 160_000;
  const sock = await connect(o.host, o.port, o.inviteTimeoutMs ?? 20_000);
  try {
    const r = new Reader(sock);
    const send = async (b: Buffer) => {
      if (!sock.write(b)) await drained(sock);
    };
    await send(MAGIC);
    await r.code(hs, 0x00);
    const version = await r.code(hs);
    if (version !== 1 && version !== 2) throw new Error(tr('Unknown version {v} of the ESPHome OTA protocol', { v: version }));
    log(tr('ESPHome found (OTA protocol {v})', { v: version }));

    await send(Buffer.from([FEATURES]));
    const ack = await r.code(hs);
    const extended = ack === 0x48;
    if (extended) await r.take(1, hs);
    else if (ack !== 0x40 && ack !== 0x46) throw new Error(tr('Unexpected answer: {reply}', { reply: hex(ack) }));

    const auth = await r.code(hs);
    if (auth === 0x01 || auth === 0x02) {
      if (!o.password) throw new OtaAuthError(tr('ESPHome requires its OTA password'));
      const algo = auth === 0x02 ? 'sha256' : 'md5';
      const nonce = (await r.take(algo === 'sha256' ? 64 : 32, hs)).toString('latin1');
      const cnonce = hash(algo, crypto.randomBytes(32));
      log(tr('Logging in …'));
      await send(Buffer.from(cnonce + hash(algo, Buffer.concat([Buffer.from(o.password, 'utf8'), Buffer.from(nonce + cnonce, 'latin1')])), 'latin1'));
      await r.code(hs, 0x41);
    } else if (auth !== 0x41) throw new Error(tr('Unexpected answer: {reply}', { reply: hex(auth) }));

    if (extended) await send(Buffer.from([0x00]));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(o.data.length);
    await send(size);
    await r.code(dt, 0x42); // das Gerät löscht hier den Zielbereich
    await send(Buffer.from(hash('md5', o.data), 'latin1'));
    await r.code(hs, 0x43);

    for (let off = 0; off < o.data.length; off += BLOCK) {
      try {
        await send(o.data.subarray(off, off + BLOCK));
      } catch (e) {
        // Fehlercode vom Gerät ist aussagekräftiger als „Verbindung weg“
        if ((r.peek() ?? 0) >= 0x80) await r.code(0);
        throw e;
      }
      if (version === 2) await r.code(dt, 0x47);
      else if ((r.peek() ?? 0) >= 0x80) await r.code(0);
      o.onProgress?.(Math.min(off + BLOCK, o.data.length), o.data.length);
    }
    log(tr('Transferred, the device checks and restarts …'));
    await r.code(dt, 0x44);
    await r.code(dt, 0x45);
    // Ab hier ist die neue Firmware gültig eingetragen; geht die Quittung verloren, startet das Gerät trotzdem neu
    await new Promise<void>((res) => sock.end(Buffer.from([0x00]), () => res()));
    log(tr('The device reported “OK”'));
  } finally {
    // erst schließen lassen (Quittung), dann hart beenden
    sock.on('error', () => {});
    setTimeout(() => sock.destroy(), 1000).unref();
  }
}

/** Meldet sich an der Adresse ein ESPHome? Nur Begrüßung, dann Verbindung zu. */
export async function esphomeAnswers(host: string, port = ESPHOME_PORT, timeoutMs = 4000): Promise<boolean> {
  let s: net.Socket | undefined;
  try {
    s = await connect(host, port, timeoutMs);
    const r = new Reader(s);
    s.write(MAGIC);
    const b = await r.take(2, timeoutMs);
    return b[0] === 0x00 && (b[1] === 1 || b[1] === 2);
  } catch {
    return false;
  } finally {
    s?.on('error', () => {});
    s?.destroy();
  }
}

export type EsphomeResult = 'sketchyard' | 'esphome' | 'safemode' | 'unknown';

/**
 * Nach dem Senden: Läuft die neue Firmware (MQTT), oder ist nach dem Neustart wieder ESPHome da
 * (Rückfall des Bootloaders)? ESPHome gilt erst nach zwei Antworten hintereinander, und erst nach
 * `graceMs` – direkt nach dem Senden antwortet noch das alte Programm.
 * Es zählt nur, was das Gerät jetzt sendet, nicht der am Broker gehaltene Stand (der kann alt sein).
 * Die erste Meldung genügt nicht, die Firmware kann gleich danach abstürzen: Das Gerät muss `settleMs` lang
 * ohne Unterbrechung online sein, und ESPHome darf in dieser Zeit nie antworten. Fällt der Broker aus, weiß die
 * App das nicht mehr: Die Zeit beginnt mit der nächsten Meldung des Geräts von vorn. Meldet es sich erst kurz vor
 * Ablauf von `timeoutMs`, läuft die Prüfung noch bis zum Ende von `settleMs` weiter.
 * Neustart: „online“ sendet das Gerät nur beim Verbinden. Kommt es noch einmal oder springt die Laufzeit zurück,
 * beginnt die Zeit von vorn – eine Neustart-Schleife wird so nie fertig.
 * `ping`: für Geräte ohne Last Will (Baustein sleep), deren Ausfall der Broker nicht meldet. Wird regelmäßig
 * aufgerufen, das Gerät antwortet mit devEvents 'awake'. Fertig ist es dann erst mit einem Lebenszeichen nach `settleMs`.
 * Verstummt es oder läuft `timeoutMs` ab, wird noch kurz auf ESPHome gewartet, damit ein später Rückfall als solcher gemeldet wird.
 * Läuft die Firmware am Ende im Safe Mode, ist das Ergebnis „safemode“ (der eigene Code läuft nicht).
 */
export async function waitAfterEsphome(o: {
  device: string;
  host: string;
  port?: number;
  version?: string;
  timeoutMs: number;
  settleMs: number;
  graceMs?: number;
  intervalMs?: number;
  ping?: () => Promise<void>;
}): Promise<EsphomeResult> {
  const interval = o.intervalMs ?? 5000;
  let other = false; // das Gerät meldet eine andere Version als die gesendete
  let safe = false;
  let uptime = -1;
  let onlineSince: number | undefined;
  let lastSign = 0;
  const until = Date.now() + o.timeoutMs;
  let lost = until; // ab hier noch 6 Runden auf ESPHome warten
  const reset = () => {
    if (onlineSince !== undefined && onlineSince < until) lost = Math.max(until, Date.now());
    onlineSince = undefined;
  };
  const onLive = (name: string, rep?: DevReport) => {
    if (name !== o.device) return;
    if (rep?.version && o.version) other = rep.version !== o.version;
    if (rep?.safe_mode !== undefined) safe = rep.safe_mode;
    const restarted = !rep || (rep.uptime !== undefined && rep.uptime < uptime);
    uptime = rep?.uptime ?? (rep ? uptime : -1);
    lastSign = Date.now();
    if (other) reset();
    else if (restarted) onlineSince = lastSign;
    else onlineSince ??= lastSign;
  };
  const onAwake = (name: string) => {
    if (name !== o.device || !o.ping) return;
    lastSign = Date.now();
    if (!other) onlineSince ??= lastSign;
  };
  const onState = (name: string, r: Runtime) => {
    if (name === o.device && r.online !== true) reset();
  };
  const pause = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
  devEvents.on('live', onLive);
  devEvents.on('state', onState);
  devEvents.on('awake', onAwake);
  devEvents.on('brokerLost', reset);
  try {
    // Reserve: die letzte Prüfung und die Antwort auf das letzte ping kommen erst nach settleMs
    const end = until + o.settleMs + 6 * interval;
    let hits = 0;
    const ping = () => void o.ping?.().catch(() => undefined); // Broker gerade weg: nächste Runde
    ping();
    await pause(Math.min(o.graceMs ?? 15_000, o.timeoutMs));
    while (Date.now() < lost + 6 * interval || (onlineSince !== undefined && onlineSince < until && Date.now() < end)) {
      if (await esphomeAnswers(o.host, o.port)) {
        reset();
        if (++hits >= 2) return 'esphome';
      } else hits = 0;
      if (onlineSince !== undefined && (o.ping ? lastSign : Date.now()) - onlineSince >= o.settleMs) return safe ? 'safemode' : 'sketchyard';
      ping();
      await pause(interval);
    }
    return 'unknown';
  } finally {
    devEvents.off('live', onLive);
    devEvents.off('state', onState);
    devEvents.off('awake', onAwake);
    devEvents.off('brokerLost', reset);
  }
}
