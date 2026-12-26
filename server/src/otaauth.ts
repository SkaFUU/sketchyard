// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import { KEEP_FIRMWARE, P } from './config.js';
import { OtaAuthError } from './espota.js';
import { tr } from './i18n.js';
import { addRedaction } from './store.js';
import { writeFileAtomic } from './util.js';

/*
 * 0.26.1 – OTA-Passwort per OTA wechseln.
 * Das Gerät nimmt nur das Passwort an, das in SEINER Firmware steckt. Ändert man das Passwort in der
 * Definition, kennt Sketchyard hier noch das alte („installed“): Anmeldung damit, die neue Firmware bringt
 * das neue mit. Erst nach erfolgreichem Flash (und Rückmeldung des Geräts) gilt das neue.
 *
 * Datei ota-auth.json im Datenordner: nie über API, MCP, Sicherung oder Logs (Werte → addRedaction).
 * Fehlt die Datei (Wiederherstellung, Bestandsgeräte), läuft alles wie vor 0.26.1: nur das Passwort aus der
 * Definition.
 */

export interface OtaAuthRec {
  /** Passwort in der Firmware, die laut Sketchyard auf dem Gerät läuft ('' = ohne Passwort) */
  installed?: string;
  /** In welchen Build welches Passwort kompiliert wurde (letzte Builds) */
  builds?: Record<string, string>;
}
type OtaAuthFile = Record<string, OtaAuthRec>;

// so viele wie das Firmware-Archiv (Zurückrollen flasht auch ältere Builds)
const KEEP_BUILDS = KEEP_FIRMWARE + 2;

let chain: Promise<unknown> = Promise.resolve();

async function load(): Promise<OtaAuthFile> {
  let f: OtaAuthFile = {};
  try {
    const j = JSON.parse(await fsp.readFile(P.otaAuth, 'utf8')) as unknown;
    if (j && typeof j === 'object' && !Array.isArray(j)) f = j as OtaAuthFile;
  } catch {
    /* keine oder kaputte Datei → wie Bestandsgeräte */
  }
  for (const r of Object.values(f)) {
    if (typeof r?.installed === 'string') addRedaction(r.installed);
    for (const v of Object.values(r?.builds ?? {})) if (typeof v === 'string') addRedaction(v);
  }
  return f;
}

/** Ändern unter Sperre (mehrere Jobs gleichzeitig), Datei nur für den Besitzer lesbar */
function update(fn: (f: OtaAuthFile) => void): Promise<void> {
  const run = chain.then(async () => {
    const f = await load();
    fn(f);
    await writeFileAtomic(P.otaAuth, JSON.stringify(f));
    await fsp.chmod(P.otaAuth, 0o600).catch(() => {});
  });
  chain = run.catch(() => {});
  return run;
}

const norm = (pw: unknown): string => (pw === undefined || pw === null ? '' : String(pw));
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Build fertig: dieses Passwort steckt in Firmware fwId. */
export function rememberBuild(device: string, fwId: string, pw: unknown): Promise<void> {
  return update((f) => {
    const r = (f[device] ??= {});
    const b = { ...(r.builds ?? {}), [fwId]: norm(pw) };
    const ids = Object.keys(b).sort();
    for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_BUILDS))) if (id !== fwId) delete b[id];
    r.builds = b;
  });
}

/**
 * Passwörter für die Anmeldung, in dieser Reihenfolge: vom Anwender eingegebenes bisheriges, das auf dem
 * Gerät vermutete, das aus der Definition. Doppelte fallen weg; undefined = ohne Passwort.
 */
export async function loginCandidates(device: string, current: unknown, given?: string): Promise<(string | undefined)[]> {
  const rec = (await load())[device];
  const list: string[] = [];
  if (given) list.push(given);
  if (rec?.installed !== undefined) list.push(rec.installed);
  list.push(norm(current));
  return [...new Set(list)].map((s) => (s === '' ? undefined : s));
}

/** Flash bestätigt: auf dem Gerät steckt jetzt das Passwort von Firmware fwId (unbekannt → Eintrag weg). */
export function confirmInstalled(device: string, fwId: string): Promise<void> {
  return update((f) => {
    const r = (f[device] ??= {});
    const pw = r.builds?.[fwId];
    if (pw === undefined) delete r.installed;
    else r.installed = pw;
  });
}

/** Anwender hat das bisherige Passwort eingegeben und die Anmeldung damit hat geklappt. */
export function setInstalled(device: string, pw: string | undefined): Promise<void> {
  return update((f) => {
    (f[device] ??= {}).installed = norm(pw);
  });
}

/** Gerätekarte: Passwort in der Definition ≠ Passwort auf dem Gerät (nur Ja/Nein, nie Werte). */
export async function passwordChangePending(device: string, current: unknown): Promise<boolean> {
  const rec = (await load())[device];
  if (rec?.installed === undefined) return false;
  return hash(rec.installed) !== hash(norm(current));
}

/**
 * OTA mit den Kandidaten der Reihe nach: Bei abgelehnter Anmeldung (OtaAuthError) das nächste Passwort,
 * jeder andere Fehler bricht ab. Gibt das angenommene Passwort zurück. Im Log nie Werte.
 */
export async function otaWithFallback(tries: (string | undefined)[], run: (pw: string | undefined) => Promise<unknown>, log: (s: string) => void): Promise<string | undefined> {
  let last: unknown;
  for (const [i, pw] of tries.entries()) {
    if (i > 0) log(tr('OTA login rejected – trying the other known password ({n}/{total})', { n: i + 1, total: tries.length }));
    try {
      await run(pw);
      return pw;
    } catch (e) {
      if (!(e instanceof OtaAuthError)) throw e;
      last = e;
    }
  }
  throw last ?? new OtaAuthError(tr('OTA login rejected – wrong password?'));
}

/** Alle Gerätenamen mit ausstehendem Wechsel – für die Übersicht in einem Lesevorgang. */
export async function pendingMap(currents: Record<string, unknown>): Promise<Record<string, boolean>> {
  const f = await load();
  const out: Record<string, boolean> = {};
  for (const [name, cur] of Object.entries(currents)) {
    const inst = f[name]?.installed;
    out[name] = inst !== undefined && hash(inst) !== hash(norm(cur));
  }
  return out;
}
