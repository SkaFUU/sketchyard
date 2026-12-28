// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { listDevices, loadSecrets, Secret, type DeviceDef } from './store.js';
import { isReservedWord, isSecretPair, MIN_SECRET_LEN } from './secretpolicy.js';

/*
 * Suche nach Secret-Werten in Dateien – gemeinsam für Projekt-Paket (M7.3) und Verlauf (M7.4).
 * Findet Werte wörtlich und kodiert (hex klein/groß, 0x-Liste/C-Array, mit Trennern, base64 in
 * allen Ausrichtungen). Ergebnis ist immer nur der Secret-Name, nie der Wert.
 */

export interface Needle {
  name: string; // Secret-Name (oder Platzhalter) – nie der Wert
  bufs: Buffer[]; // direkt im Inhalt gesucht (Text, Bytes, base64-Kerne)
  hex: string[]; // klein, gesucht im normalisierten Inhalt (ohne 0x, \x, Trenner)
}

/** Secret-Name aus Gerätename + Feld (Name muss mit Buchstabe oder _ beginnen). */
export const placeholderName = (dev: string, field: string) => `${/^[A-Za-z_]/.test(dev) ? '' : 'd_'}${dev.replace(/[^\w]/g, '_')}_${field}`;

/**
 * base64-Kerne einer Bytefolge in allen 3 Ausrichtungen: nur die Zeichen, die allein von ihr
 * abhängen – findet sie auch mitten in längeren base64-Texten (z. B. „Basic “ + base64(user:token)).
 */
export function base64Cores(b: Buffer): string[] {
  const out = new Set<string>();
  for (let k = 0; k < 3; k++) {
    const enc = Buffer.concat([Buffer.alloc(k), b]).toString('base64');
    const core = enc.slice(Math.ceil((8 * k) / 6), Math.floor((8 * (k + b.length)) / 6));
    if (core.length < 6) continue;
    out.add(core);
    out.add(core.replace(/\+/g, '-').replace(/\//g, '_')); // base64url
  }
  return [...out];
}

/**
 * Suchmuster je Wert: Text; 32-Hex-Schlüssel zusätzlich klein/groß und als 16 Bytes; ab 5 Bytes
 * außerdem hex (auch als 0x-Liste, C-Array, mit : oder Leerzeichen getrennt) und base64.
 */
export function needle(name: string, value: string): Needle {
  const raw = [Buffer.from(value, 'utf8')];
  const bufs = [raw[0]];
  if (/^[0-9a-fA-F]{32}$/.test(value)) {
    raw.push(Buffer.from(value, 'hex'));
    bufs.push(Buffer.from(value.toLowerCase()), Buffer.from(value.toUpperCase()), raw[1]);
  }
  const hex: string[] = [];
  for (const r of raw) {
    if (r.length < 5) continue; // kürzer: zu viele Zufallstreffer
    hex.push(r.toString('hex'));
    for (const c of base64Cores(r)) bufs.push(Buffer.from(c));
  }
  return { name, bufs, hex };
}

/** Inhalt für die hex-Suche: klein, ohne 0x/\x und ohne Trenner (Leerzeichen , : ; - \). */
const normHex = (data: Buffer) => data.toString('latin1').toLowerCase().replace(/0x|\\x/g, '').replace(/[\s,:;\\-]/g, '');

/** Erstes Suchmuster, das im Inhalt vorkommt (undefined = sauber). */
export function hit(data: Buffer, needles: Needle[]) {
  const direct = needles.find((n) => n.bufs.some((b) => data.includes(b)));
  if (direct || !needles.some((n) => n.hex.length)) return direct;
  const t = normHex(data);
  return needles.find((n) => n.hex.some((h) => t.includes(h)));
}

/** Pfade in der Gerätedatei, an denen Zugangsdaten stehen (wörtlich → Platzhalter). */
export function sensitivePaths(def: DeviceDef): { path: (string | number)[]; field: string }[] {
  const out: { path: (string | number)[]; field: string }[] = [
    { path: ['ota', 'password'], field: 'ota_password' },
    { path: ['sketchyard', 'network', 'ssid'], field: 'wifi_ssid' },
    { path: ['sketchyard', 'network', 'password'], field: 'wifi_password' },
    { path: ['sketchyard', 'network', 'hotspot', 'password'], field: 'hotspot_password' },
    { path: ['sketchyard', 'lora', 'key'], field: 'lora_key' },
    { path: ['sketchyard', 'mqtt', 'password'], field: 'mqtt_password' },
  ];
  for (const [i, d] of (def.sketchyard?.lora_gateway?.devices ?? []).entries())
    out.push({ path: ['sketchyard', 'lora_gateway', 'devices', i, 'key'], field: `lora_gw_${String(d?.name ?? i).replace(/[^\w]/g, '_')}_key` });
  return out;
}

export function secretNames(v: unknown, out = new Set<string>()): Set<string> {
  if (v instanceof Secret) out.add(v.name);
  else if (Array.isArray(v)) for (const x of v) secretNames(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) secretNames(x, out);
  return out;
}

/**
 * Geheime Secret-Werte dieser Instanz als [Name, Wert] (nur Text und Zahlen). Ohne öffentliche
 * Namen (mqtt_user …) und App-Wörter (sketchyard …), siehe secretpolicy; Länge prüft der Aufrufer.
 */
export async function secretPairs(): Promise<[string, string][]> {
  return Object.entries(await loadSecrets())
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
    .map(([k, v]) => [k, String(v)] as [string, string])
    .filter(([k, v]) => isSecretPair(k, v));
}

/** Wert an einem Pfad der Gerätedefinition. */
const getIn = (o: unknown, p: (string | number)[]) => p.reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string | number, unknown>)[k] : undefined), o);

/**
 * Suchliste für ein Projekt: alle geheimen Secret-Werte ab MIN_SECRET_LEN, die von seinen Geräten
 * benutzten schon ab 3 Zeichen (nur mit short, für Paket/Verlauf), dazu wörtliche Zugangsdaten
 * aus seinen Gerätedateien (ab 3 Zeichen, keine App-Wörter).
 */
export async function projectNeedles(project: string, short = true): Promise<Needle[]> {
  const secrets = await secretPairs();
  const used = new Set<string>();
  const literals: [string, string][] = [];
  const p = project.toLowerCase();
  for (const e of await listDevices()) {
    if (!e.def || String(e.def.project ?? '').toLowerCase() !== p) continue;
    secretNames(e.def, used);
    for (const s of sensitivePaths(e.def)) {
      const v = getIn(e.def, s.path);
      if ((typeof v === 'string' || typeof v === 'number') && String(v).length >= 3 && !isReservedWord(String(v))) literals.push([placeholderName(e.def.name, s.field), String(v)]);
    }
  }
  return [...secrets.filter(([k, v]) => v.length >= MIN_SECRET_LEN || (short && used.has(k) && v.length >= 3)).map(([k, v]) => needle(k, v)), ...literals.map(([k, v]) => needle(k, v))];
}
