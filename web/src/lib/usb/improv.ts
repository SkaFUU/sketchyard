// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Improv-Serial-Client (https://www.improv-wifi.com/serial/, Version 1): WLAN über USB einrichten.
// Das Gerät (Bibliothek Sketchyard, Option improv) hört im OTA-Fenster (30 s nach dem Start), im
// Safe-Mode und ohne WLAN zu. Das Passwort geht nur über das USB-Kabel ans Gerät, nirgends sonst hin.
// Läuft auch in Node (Test mit echtem Board über tools/test/webserial-node.ts).
import { SerialIO } from './serialio';
import { t } from '../i18n';

export type ImprovState = 'ready' | 'provisioning' | 'provisioned' | 'unknown';
export interface ImprovNet {
  ssid: string;
  rssi: number;
  secured: boolean;
}
type Frame = { type: number; data: number[] };

const HDR = [0x49, 0x4d, 0x50, 0x52, 0x4f, 0x56]; // "IMPROV"
const STATES: Record<number, ImprovState> = { 2: 'ready', 3: 'provisioning', 4: 'provisioned' };
const ERRORS: Record<number, string> = {
  1: 'invalid request',
  2: 'unknown command',
  3: 'Connecting to this WiFi does not work (wrong name or password?)',
  0xff: 'unknown error',
};

export class ImprovClient {
  private io: SerialIO;
  private rx: number[] = [];
  /** Text, den das Gerät nebenbei ausgibt (Log) – für die Anzeige */
  text = '';

  constructor(port: SerialPort) {
    this.io = new SerialIO(port);
  }

  async open() {
    await this.io.open(115200);
    // keine Reset-Pegel: NodeMCU-Schaltung (CH340/CP210x) und USB-Serial-JTAG (C3) bleiben ungestört
    await this.io.signals(false, false).catch(() => undefined);
  }
  close() {
    return this.io.close();
  }

  private async send(type: number, data: number[]) {
    const p = [...HDR, 1, type, data.length, ...data];
    p.push(p.reduce((s, b) => (s + b) & 0xff, 0));
    p.push(0x0a);
    await this.io.write(p);
  }
  private rpc(cmd: number, payload: number[] = []) {
    return this.send(0x03, [cmd, payload.length, ...payload]);
  }

  /** Nächstes Improv-Paket (Text dazwischen wird gesammelt), null nach timeout ms. */
  private async frame(timeout: number): Promise<Frame | null> {
    const end = Date.now() + timeout;
    for (;;) {
      const f = this.parse();
      if (f) return f;
      const left = end - Date.now();
      if (left <= 0) return null;
      try {
        this.rx.push(...(await this.io.read(1, left)));
      } catch (e) {
        if ((e as Error).name === 'TimeoutError') return null;
        throw e;
      }
    }
  }
  private parse(): Frame | null {
    for (;;) {
      const i = this.rx.indexOf(HDR[0]);
      if (i < 0) {
        this.keepText(this.rx.splice(0));
        return null;
      }
      if (i > 0) this.keepText(this.rx.splice(0, i));
      if (this.rx.length < 9) {
        // Anfang passt noch nicht zu IMPROV → weiter suchen
        if (this.rx.some((b, k) => k < 6 && b !== HDR[k])) {
          this.keepText(this.rx.splice(0, 1));
          continue;
        }
        return null;
      }
      if (HDR.some((b, k) => this.rx[k] !== b) || this.rx[6] !== 1) {
        this.keepText(this.rx.splice(0, 1));
        continue;
      }
      const len = this.rx[8];
      if (this.rx.length < 10 + len) return null;
      const pkt = this.rx.splice(0, 10 + len);
      const sum = pkt.slice(0, 9 + len).reduce((s, b) => (s + b) & 0xff, 0);
      if (sum !== pkt[9 + len]) continue; // gestört – verwerfen
      return { type: pkt[7], data: pkt.slice(9, 9 + len) };
    }
  }
  private keepText(b: number[]) {
    if (!b.length) return;
    const s = String.fromCharCode(...b.filter((x) => x === 10 || (x >= 32 && x < 127)));
    this.text = (this.text + s).slice(-4000);
    this.since = (this.since + s).slice(-4000);
  }

  private static strings(d: number[]): string[] {
    // RPC-Ergebnis: Befehl, Länge, dann Texte mit Längenbyte
    const out: string[] = [];
    let k = 2;
    while (k < d.length) {
      const l = d[k++];
      out.push(new TextDecoder().decode(Uint8Array.from(d.slice(k, k + l))));
      k += l;
    }
    return out;
  }

  /** Antwort auf eine Anfrage abwarten: Zustand, Fehler oder RPC-Ergebnis. */
  private async until<T>(timeout: number, pick: (f: Frame) => T | undefined): Promise<T | null> {
    const end = Date.now() + timeout;
    for (;;) {
      const f = await this.frame(end - Date.now());
      if (!f) return null;
      if (f.type === 0x02 && f.data[0]) throw new Error(ERRORS[f.data[0]] ? t(ERRORS[f.data[0]]) : t('Error {code}', { code: f.data[0] }));
      const v = pick(f);
      if (v !== undefined) return v;
    }
  }

  /** Hört das Gerät zu? Fragt mehrmals (das Gerät startet evtl. gerade). */
  async state(timeout = 8000): Promise<ImprovState | null> {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      await this.rpc(0x02);
      const s = await this.until(1000, (f) => (f.type === 0x01 ? (STATES[f.data[0]] ?? 'unknown') : undefined));
      if (s) return s;
    }
    return null;
  }

  /** Firmware, Version, Chip, Gerätename */
  async info(): Promise<{ firmware: string; version: string; chip: string; name: string } | null> {
    await this.rpc(0x03);
    const s = await this.until(3000, (f) => (f.type === 0x04 && f.data[0] === 0x03 ? ImprovClient.strings(f.data) : undefined));
    return s ? { firmware: s[0] ?? '', version: s[1] ?? '', chip: s[2] ?? '', name: s[3] ?? '' } : null;
  }

  /** Netze in Reichweite (stärkste zuerst, jeder Name einmal). */
  async scan(): Promise<ImprovNet[]> {
    await this.rpc(0x04);
    const nets = new Map<string, ImprovNet>();
    const end = Date.now() + 15000;
    for (;;) {
      const s = await this.until(end - Date.now(), (f) => (f.type === 0x04 && f.data[0] === 0x04 ? ImprovClient.strings(f.data) : undefined));
      if (!s || !s.length) break; // leeres Ergebnis = Ende der Liste
      const n = { ssid: s[0], rssi: Number(s[1]), secured: s[2] === 'YES' };
      const old = nets.get(n.ssid);
      if (!old || n.rssi > old.rssi) nets.set(n.ssid, n);
    }
    return [...nets.values()].sort((a, b) => b.rssi - a.rssi);
  }

  /** Zugangsdaten senden und warten, bis das Gerät verbunden ist (oder meldet, dass es nicht klappt). */
  async provision(ssid: string, password: string, onState?: (s: ImprovState) => void): Promise<void> {
    const enc = new TextEncoder();
    const s = [...enc.encode(ssid)];
    const p = [...enc.encode(password)];
    if (s.length < 1 || s.length > 32) throw new Error(t('WiFi name: 1 to 32 characters'));
    if (p.length && (p.length < 8 || p.length > 63)) throw new Error(t('Password: 8 to 63 characters (open network: empty)'));
    this.rx = [];
    await this.rpc(0x01, [s.length, ...s, p.length, ...p]);
    let started = false; // erst „verbinde …“, dann „verbunden“ (alte Antworten zählen nicht)
    const r = await this.until(60000, (f) => {
      if (f.type === 0x01) {
        const st = STATES[f.data[0]] ?? 'unknown';
        if (st === 'provisioning') started = true;
        if (!started) return undefined;
        onState?.(st);
        if (st === 'ready') throw new Error(t(ERRORS[3]));
        return st === 'provisioned' ? true : undefined;
      }
      return undefined;
    });
    if (!r) throw new Error(t('No answer from the device (60 s)'));
    this.since = '';
  }

  /** Text seit „verbunden“ (für mqttResult) */
  private since = '';
  /**
   * Nach dem Einrichten: erste MQTT-Meldung des Geräts aus der seriellen Ausgabe (Bibliothek ab 0.25.1:
   * „[I] MQTT connected“, sonst „[W] MQTT host:port refused (rc N)“ bzw. „not reachable“).
   * null = keine Meldung (Gerät ohne MQTT, ältere Bibliothek oder serielle Ausgabe aus).
   */
  async mqttResult(timeout = 12000): Promise<{ ok: true } | { rc: number; broker: string } | { unreachable: string } | null> {
    const end = Date.now() + timeout;
    for (;;) {
      const r = ImprovClient.mqttLine(this.since);
      if (r) return r;
      const left = end - Date.now();
      if (left <= 0) return null;
      await this.frame(Math.min(left, 500));
    }
  }
  static mqttLine(text: string): { ok: true } | { rc: number; broker: string } | { unreachable: string } | null {
    let m = /\[W\] MQTT (\S+) refused \(rc (\d+)\)/.exec(text);
    if (m) return { rc: Number(m[2]), broker: m[1] };
    m = /\[W\] MQTT (\S+) not reachable/.exec(text);
    if (m) return { unreachable: m[1] };
    return /\[I\] MQTT connected/.test(text) ? { ok: true } : null;
  }
}
