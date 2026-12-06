// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * A24: Werte aus Home Assistant aufs Gerät. Nur lesend: die App liest die gewählten Entitäten über die
 * HA-WebSocket-API (get_states, subscribe_entities) und publiziert sie retained auf
 * sketchyard/<id>/in/<name>. Nichts Schreibendes an HA (kein call_service).
 *
 * Zugang: in der HA-App über den Supervisor (SUPERVISOR_TOKEN, Berechtigung homeassistant_api), sonst
 * SKETCHYARD_HA_URL + SKETCHYARD_HA_TOKEN (Umgebung) oder Einstellungen (Adresse + Token als Secret).
 *
 * Schnittstelle zum Gerät (mit Entwicklung 1 abgestimmt): Payload = Zustand bzw. Attribut als Text,
 * höchstens 255 Byte; leere Payload = Wert gibt es nicht (mehr); "unavailable"/"unknown" bleiben Text.
 */
import { EventEmitter } from 'node:events';
import { objectId } from './blocks.js';
import { tr } from './i18n.js';
import { UserError } from './util.js';
import type { DeviceDef } from './store.js';

export const HA_VALUES_MAX = 16;
export const HA_VALUE_NAME = /^[a-z][a-z0-9_]{0,23}$/;
export const HA_ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
export const HA_VALUE_MAX_BYTES = 255;
/** höchstens ein Publish je Wert und Fenster; der letzte Wert im Fenster kommt nach Ablauf sicher */
export const THROTTLE_MS = 5_000;
/** so lange ohne HA-Verbindung, dann alle Werte "unavailable" */
export const LOST_MS = 60_000;

export type HaValueSpec = string | { entity: string; attribute?: string };
export interface Want {
  topic: string;
  device: string;
  name: string;
  entity: string;
  attribute?: string;
}
/** Zustand einer Entität wie in subscribe_entities: s = Zustand, a = Attribute */
export interface EntState {
  s: string;
  a: Record<string, unknown>;
}

export const inTopic = (device: string, name: string) => `sketchyard/${objectId(device)}/in/${name}`;
export const IN_TOPIC_RE = /^sketchyard\/[a-z0-9_]+\/in\/.+$/;

/** Eintrag der Gerätedatei prüfen und vereinheitlichen. what = Name für Fehlermeldungen. */
export function normSpec(name: string, spec: unknown): { entity: string; attribute?: string } {
  const bad = (msg: string) => new UserError(`${tr('Block ha_values')}: ${msg}`);
  if (!HA_VALUE_NAME.test(name)) throw bad(tr('name “{name}”: lowercase letter first, then a–z, 0–9, _ (at most 24)', { name }));
  const o = typeof spec === 'string' ? { entity: spec } : spec && typeof spec === 'object' ? (spec as { entity?: unknown; attribute?: unknown }) : {};
  const entity = String(o.entity ?? '').trim();
  if (!HA_ENTITY_ID.test(entity)) throw bad(tr('“{name}” needs an entity ID like sensor.outdoor_temperature', { name }));
  const attribute = o.attribute === undefined || o.attribute === null ? '' : String(o.attribute).trim();
  if (attribute && !/^[\w.-]{1,64}$/.test(attribute)) throw bad(tr('“{name}”: invalid attribute name', { name }));
  return attribute ? { entity, attribute } : { entity };
}

/** Baustein ha_values prüfen (Speichern und Bauen gleich). Liefert die Anzahl. */
export function checkHaValues(def: Pick<DeviceDef, 'sketchyard'>): number {
  const b = def.sketchyard;
  const hv = b?.ha_values;
  if (!hv) return 0;
  const bad = (msg: string) => new UserError(`${tr('Block ha_values')}: ${msg}`);
  if (typeof hv !== 'object' || Array.isArray(hv)) throw bad(tr('list of name: entity'));
  const names = Object.keys(hv);
  if (names.length > HA_VALUES_MAX) throw bad(tr('at most {n} values per device', { n: HA_VALUES_MAX }));
  for (const n of names) normSpec(n, hv[n]);
  if (!b.network || !b.ha) throw bad(tr('needs the blocks network and ha (the values come via MQTT)'));
  if (b.lora) throw bad(tr('not on LoRa devices (the values come via MQTT over WiFi)'));
  return names.length;
}

/** Gewünschte Werte aller Geräte (fehlerhafte Einträge fallen weg – der Fehler kommt beim Speichern/Bauen). */
export function wantsFrom(devs: Pick<DeviceDef, 'name' | 'sketchyard'>[]): Want[] {
  const out: Want[] = [];
  for (const d of devs) {
    const hv = d.sketchyard?.ha_values;
    if (!hv || typeof hv !== 'object' || !d.sketchyard?.network || !d.sketchyard?.ha || d.sketchyard?.lora) continue;
    for (const [name, spec] of Object.entries(hv).slice(0, HA_VALUES_MAX)) {
      try {
        out.push({ topic: inTopic(d.name, name), device: d.name, name, ...normSpec(name, spec) });
      } catch {
        /* ungültig → nicht publizieren */
      }
    }
  }
  return out;
}

/**
 * Text für das Gerät. Entität fehlt → "unavailable"; Attribut fehlt/null → "unknown"; Zahlen/Text/
 * true/false direkt, Objekte/Listen als JSON. Länger als 255 Byte → "unknown" (nie abgeschnitten).
 */
export function valueText(st: EntState | undefined, attribute?: string): { text: string; tooLong?: boolean } {
  if (!st) return { text: 'unavailable' };
  let t: string;
  if (!attribute) t = String(st.s ?? '');
  else {
    const v = st.a?.[attribute];
    if (v === undefined || v === null) return { text: 'unknown' };
    t = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v);
  }
  if (t === '') return { text: 'unknown' }; // leer hieße am Gerät „gelöscht“
  if (Buffer.byteLength(t, 'utf8') > HA_VALUE_MAX_BYTES) return { text: 'unknown', tooLong: true };
  return { text: t };
}

export interface HubOptions {
  /** retained publizieren; false = gerade nicht möglich (MQTT getrennt/passiv) */
  publish: (topic: string, payload: string) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  throttleMs?: number;
  lostMs?: number;
}

interface Slot {
  last?: string;
  lastAt: number;
  pending?: string;
  timer?: unknown;
  tooLong?: boolean;
  sentAt?: number;
}

/**
 * Logik ohne Netz (testbar): wer bekommt was, wann. Zustände kommen vom WebSocket-Client, Publish geht
 * an MQTT. Pro Topic höchstens ein Publish je THROTTLE_MS, nachlaufend (letzter Wert gewinnt, wird nie
 * verworfen) – auch beim Start, neuen Abo und nach dem Wiederverbinden: ein neuer Wert oder einer, dessen
 * letzter Publish über THROTTLE_MS her ist, geht sofort raus. Nur resendAll (MQTT neu verbunden) erzwingt.
 */
export class HaValueHub {
  private wants = new Map<string, Want>();
  private states = new Map<string, EntState>();
  private slots = new Map<string, Slot>();
  private own = new Set<string>();
  private haveStates = false;
  private lostTimer: unknown;
  private lost = false;
  private o: Required<HubOptions>;

  constructor(opts: HubOptions) {
    this.o = {
      now: () => Date.now(),
      setTimer: (fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
      },
      clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
      throttleMs: THROTTLE_MS,
      lostMs: LOST_MS,
      ...opts,
    };
  }

  /** Entitäten, die abonniert werden müssen (sortiert, eindeutig). */
  entities(): string[] {
    return [...new Set([...this.wants.values()].map((w) => w.entity))].sort();
  }

  /** Gerätedateien geändert: entfernte Werte löschen (leer, retained), neue/geänderte sofort senden. */
  setWanted(list: Want[]) {
    const next = new Map(list.map((w) => [w.topic, w]));
    for (const [topic] of this.wants) if (!next.has(topic)) this.clear(topic);
    const changed: Want[] = [];
    for (const [topic, w] of next) {
      const old = this.wants.get(topic);
      if (!old || old.entity !== w.entity || old.attribute !== w.attribute) changed.push(w);
    }
    this.wants = next;
    for (const w of changed) {
      if (this.lost) this.send(w.topic, 'unavailable', false);
      else if (this.haveStates && this.states.has(w.entity)) this.send(w.topic, this.textOf(w), false);
      // sonst: kommt mit dem nächsten vollständigen Zustand (neues Abo)
    }
  }

  /** Vollständige Zustände (erstes Ereignis eines Abos): alle Werte senden – gleiche nicht nochmal, gedrosselt. */
  setStates(full: Record<string, EntState>) {
    this.states = new Map(Object.entries(full));
    this.haveStates = true;
    this.up();
    for (const w of this.wants.values()) this.send(w.topic, this.textOf(w), false);
  }

  /** Änderungen (gedrosselt). removed = Entitäten, die es nicht mehr gibt. */
  update(changed: Record<string, EntState>, removed: string[] = []) {
    if (this.lost) return; // nur nach setStates (neue Verbindung) geht es weiter
    const hit = new Set<string>();
    for (const [id, st] of Object.entries(changed)) {
      this.states.set(id, st);
      hit.add(id);
    }
    for (const id of removed) {
      this.states.delete(id);
      hit.add(id);
    }
    for (const w of this.wants.values()) if (hit.has(w.entity)) this.send(w.topic, this.textOf(w), false);
  }

  /** HA-Verbindung weg: nach LOST_MS alle Werte "unavailable". */
  down() {
    if (this.lostTimer || this.lost) return;
    this.lostTimer = this.o.setTimer(() => {
      this.lostTimer = undefined;
      this.lost = true;
      this.haveStates = false;
      for (const w of this.wants.values()) this.send(w.topic, 'unavailable', false);
    }, this.o.lostMs);
  }

  /** HA-Verbindung da (vor setStates). */
  up() {
    if (this.lostTimer) this.o.clearTimer(this.lostTimer);
    this.lostTimer = undefined;
    this.lost = false;
  }

  /** MQTT (neu) verbunden: aktuellen Stand aller Werte sofort senden. */
  resendAll() {
    for (const w of this.wants.values()) {
      if (this.lost) this.send(w.topic, 'unavailable', true);
      else if (this.haveStates) this.send(w.topic, this.textOf(w), true);
    }
  }

  /** Geräte dieser Instanz (alle Gerätedateien, auch ohne ha_values) – nur deren Topics räumt retainedSeen ab. */
  setOwnDevices(names: string[]) {
    this.own = new Set(names.map((n) => objectId(n)));
  }

  /**
   * Gehaltene Nachricht am Broker gesehen (Abo sketchyard/+/in/#): gehört einem EIGENEN Gerät, aber keinem
   * Wert mehr → löschen. Topics fremder Geräte (andere Instanz am selben Broker) bleiben unberührt (A24 M1).
   */
  retainedSeen(topic: string, payload: string) {
    if (payload === '' || !IN_TOPIC_RE.test(topic) || this.wants.has(topic)) return;
    if (this.own.has(topic.split('/')[1])) this.o.publish(topic, '');
  }

  status() {
    return [...this.wants.values()].map((w) => {
      const s = this.slots.get(w.topic);
      return { device: w.device, name: w.name, entity: w.entity, attribute: w.attribute, topic: w.topic, value: s?.pending ?? s?.last, tooLong: !!s?.tooLong, sentAt: s?.sentAt };
    });
  }

  /** Timer aufräumen (Tests, Stopp). */
  dispose() {
    if (this.lostTimer) this.o.clearTimer(this.lostTimer);
    for (const s of this.slots.values()) if (s.timer) this.o.clearTimer(s.timer);
    this.lostTimer = undefined;
  }

  private textOf(w: Want) {
    const r = valueText(this.states.get(w.entity), w.attribute);
    const s = this.slot(w.topic);
    s.tooLong = !!r.tooLong;
    return r.text;
  }

  private slot(topic: string) {
    let s = this.slots.get(topic);
    if (!s) this.slots.set(topic, (s = { lastAt: -Infinity }));
    return s;
  }

  private emit(topic: string, s: Slot, text: string) {
    if (s.timer) this.o.clearTimer(s.timer);
    s.timer = undefined;
    s.pending = undefined;
    s.last = text;
    s.lastAt = this.o.now();
    if (this.o.publish(topic, text)) s.sentAt = s.lastAt;
  }

  private send(topic: string, text: string, force: boolean) {
    const s = this.slot(topic);
    if (force) return this.emit(topic, s, text);
    if (s.pending === undefined && text === s.last) return; // nichts Neues
    const wait = s.lastAt + this.o.throttleMs - this.o.now();
    if (wait <= 0 && !s.timer) return this.emit(topic, s, text);
    s.pending = text;
    if (!s.timer)
      s.timer = this.o.setTimer(() => {
        s.timer = undefined;
        const p = s.pending;
        s.pending = undefined;
        if (p !== undefined && p !== s.last && this.wants.has(topic)) this.emit(topic, s, p);
      }, Math.max(0, wait));
  }

  private clear(topic: string) {
    const s = this.slots.get(topic);
    if (s?.timer) this.o.clearTimer(s.timer);
    this.slots.delete(topic);
    this.o.publish(topic, '');
  }
}

// ---------------------------------------------------------------------------------------------------
// WebSocket-Client (nur lesend)

export interface HaAccess {
  url: string;
  token: string;
  source: 'supervisor' | 'env' | 'settings';
}

/** http(s)://host:8123 → ws(s)://host:8123/api/websocket (ws-Adressen bleiben). */
export function wsUrl(u: string): string {
  const t = u.trim().replace(/\/+$/, '');
  if (/^wss?:\/\//.test(t)) return t;
  const m = /^(https?):\/\/([^\s/]+)$/.exec(t);
  if (!m) throw new UserError(tr('Home Assistant address like http://homeassistant.local:8123'));
  return `${m[1] === 'https' ? 'wss' : 'ws'}://${m[2]}/api/websocket`;
}

type Msg = { id?: number; type: string; success?: boolean; result?: unknown; error?: { message?: string }; event?: unknown; ha_version?: string; message?: string };
export type Compressed = {
  a?: Record<string, { s?: unknown; a?: Record<string, unknown> }>;
  c?: Record<string, { '+'?: { s?: unknown; a?: Record<string, unknown> }; '-'?: { a?: string[] } }>;
  r?: string[];
};

/**
 * Ereignis von subscribe_entities in den Stand einarbeiten: a = ganze Entität, c = Änderung
 * ('+' neue Werte, '-' entfernte Attribute), r = entfernt. Liefert die geänderten Entitäten.
 */
export function applyCompressed(cur: Map<string, EntState>, ev: Compressed): Record<string, EntState> {
  const changed: Record<string, EntState> = {};
  for (const [eid, v] of Object.entries(ev.a ?? {})) {
    const st = { s: String(v.s ?? ''), a: { ...(v.a ?? {}) } };
    cur.set(eid, st);
    changed[eid] = st;
  }
  for (const [eid, d] of Object.entries(ev.c ?? {})) {
    const old = cur.get(eid) ?? { s: '', a: {} };
    const st: EntState = { s: d['+']?.s !== undefined ? String(d['+'].s) : old.s, a: { ...old.a, ...(d['+']?.a ?? {}) } };
    for (const k of d['-']?.a ?? []) delete st.a[k];
    cur.set(eid, st);
    changed[eid] = st;
  }
  for (const eid of ev.r ?? []) cur.delete(eid);
  return changed;
}

/**
 * Verbindung zur HA-WebSocket-API: anmelden, gewählte Entitäten abonnieren (subscribe_entities, nur
 * die IDs der Werte), bei Trennung neu verbinden. Ereignisse gehen an den Hub.
 */
export class HaLink extends EventEmitter {
  state: { connected: boolean; error?: string; version?: string; since?: number } = { connected: false };
  private ws?: WebSocket;
  private nextId = 1;
  private waits = new Map<number, (m: Msg) => void>();
  private subId?: number;
  private subscribed: string[] = [];
  private retry?: NodeJS.Timeout;
  private backoff = 2_000;
  private stopped = false;
  private cur: Map<string, EntState> = new Map();

  constructor(
    private access: HaAccess,
    private hub: HaValueHub,
  ) {
    super();
  }

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    const ws = this.ws;
    this.ws = undefined;
    try {
      ws?.close();
    } catch {
      /* schon zu */
    }
    if (this.state.connected) this.hub.down();
    this.state = { connected: false };
  }

  /** Abo an die gewünschten Entitäten anpassen. */
  async resubscribe() {
    const want = this.hub.entities();
    if (!this.state.connected || want.join() === this.subscribed.join()) return;
    const old = this.subId;
    this.subId = undefined;
    if (old !== undefined) {
      this.waits.delete(old);
      await this.call({ type: 'unsubscribe_events', subscription: old }).catch(() => undefined);
    }
    this.subscribed = want;
    if (!want.length) return;
    const id = this.nextId++;
    this.subId = id;
    this.cur = new Map();
    let first = true;
    this.waits.set(id, (m) => {
      if (m.type === 'result') {
        if (!m.success) this.state.error = m.error?.message ?? 'subscribe_entities';
        return;
      }
      if (m.type !== 'event' || this.subId !== id) return;
      const ev = m.event as Compressed;
      const changed = applyCompressed(this.cur, ev);
      if (first) {
        // erstes Ereignis = alle vorhandenen Entitäten; fehlende gelten als "unavailable"
        first = false;
        this.hub.setStates(Object.fromEntries(this.cur));
      } else this.hub.update(changed, ev.r ?? []);
    });
    this.send({ id, type: 'subscribe_entities', entity_ids: want });
  }

  /** Alle Zustände (Auswahlliste in der App). */
  async getStates(): Promise<{ entity_id: string; state: string; attributes: Record<string, unknown> }[]> {
    if (!this.state.connected) throw new UserError(tr('Home Assistant is not connected'));
    return (await this.call({ type: 'get_states' })) as { entity_id: string; state: string; attributes: Record<string, unknown> }[];
  }

  private call(msg: Record<string, unknown>, ms = 15_000): Promise<unknown> {
    return new Promise((res, rej) => {
      const id = this.nextId++;
      const t = setTimeout(() => {
        this.waits.delete(id);
        rej(new UserError(tr('Home Assistant does not answer')));
      }, ms);
      this.waits.set(id, (m) => {
        clearTimeout(t);
        this.waits.delete(id);
        if (m.success) res(m.result);
        else rej(new UserError(m.error?.message ?? 'Home Assistant'));
      });
      this.send({ id, ...msg });
    });
  }

  private send(m: Record<string, unknown>) {
    this.ws?.send(JSON.stringify(m));
  }

  private open() {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.access.url);
    } catch (e) {
      this.state.error = (e as Error).message;
      return this.later();
    }
    this.ws = ws;
    ws.onmessage = (e) => {
      let m: Msg;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: this.access.token }));
      else if (m.type === 'auth_ok') {
        this.state = { connected: true, version: m.ha_version, since: Date.now() };
        this.backoff = 2_000;
        this.subscribed = [];
        this.subId = undefined;
        this.hub.up();
        this.emit('connected');
        if (!this.hub.entities().length) this.hub.setStates({});
        void this.resubscribe();
      } else if (m.type === 'auth_invalid') {
        // Token falsch: nicht im Sekundentakt wiederholen; Text von HA enthält den Token nicht
        this.state = { connected: false, error: tr('Home Assistant rejected the token') };
        this.backoff = 60_000;
        ws.close();
      } else if (m.id !== undefined) this.waits.get(m.id)?.(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      const was = this.state.connected;
      this.state = { connected: false, error: this.state.error ?? (was ? tr('Connection to Home Assistant lost') : undefined) };
      for (const [id, w] of this.waits) if (id !== this.subId) w({ type: 'result', success: false, error: { message: tr('Connection to Home Assistant lost') } });
      this.waits.clear();
      this.subId = undefined;
      this.hub.down();
      this.later();
    };
    ws.onerror = () => {
      this.state.error ??= tr('Home Assistant not reachable');
    };
  }

  private later() {
    if (this.stopped) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.open();
    }, this.backoff);
    this.retry.unref?.();
    this.backoff = Math.min(this.backoff * 2, 60_000);
  }
}
