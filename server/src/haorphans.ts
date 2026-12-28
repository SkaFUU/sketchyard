// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only

/*
 * 0.23: verwaiste HA-Discovery-Einträge (z. B. gelöschte Pin-Zeilen). Das Gerät (Bibliothek ≥ 0.23)
 * meldet nach jeder vollständigen Discovery-Runde unter sketchyard/<id>/dev/ents seine Liste
 * {"n":N,"e":["comp/devId/key",…]}. Verwaist ist ein gehaltener <prefix>/<comp>/<devId>/<key>/config
 * mit einer devId aus dieser Liste, der weder in der Liste noch unter den Einträgen der App selbst steht.
 */

const PART = /^[A-Za-z0-9_-]+$/;

/** Liste aus dev/ents prüfen: nur vollständig (Anzahl stimmt) und wohlgeformt, sonst null. */
export function parseEnts(payload: string): string[] | null {
  let j: unknown;
  try {
    j = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object') return null;
  const { n, e } = j as { n?: unknown; e?: unknown };
  if (typeof n !== 'number' || !Array.isArray(e) || e.length !== n || n < 1) return null;
  for (const x of e) {
    if (typeof x !== 'string') return null;
    const p = x.split('/');
    if (p.length !== 3 || !p.every((s) => PART.test(s))) return null;
  }
  return e as string[];
}

/** HA-Komponenten, die die Bibliothek meldet (sy/ha.h) – andere werden nie angefasst. */
export const HA_COMPS = new Set(['sensor', 'binary_sensor', 'switch', 'button', 'scene', 'number', 'select', 'text', 'light', 'cover', 'fan', 'climate', 'lock', 'event', 'device_automation', 'tag', 'device_tracker']);

/**
 * B1 (Sicherheit): nur Einträge mit erlaubter devId (haDeviceId des Geräts, beim Gateway auch seiner
 * LoRa-Knoten) und bekannter Komponente – sonst könnte eine Liste fremde Einträge (z. B. zigbee2mqtt) löschen.
 */
export function checkEnts(ents: string[], allowed: Set<string>): { ok: string[]; bad: string[] } {
  const ok: string[] = [];
  const bad: string[] = [];
  for (const x of ents) {
    const [comp, id] = x.split('/');
    (HA_COMPS.has(comp) && allowed.has(id) ? ok : bad).push(x);
  }
  return { ok, bad };
}

/** Geräte-Kennungen (devId) aus der Liste – nur unter diesen wird gesucht. */
export const entsDevIds = (ents: string[]) => [...new Set(ents.map((x) => x.split('/')[1]))];

/**
 * 1.1: devIds, unter denen für ein Gerät gesucht werden darf. Eigene immer; die eines anderen Geräts (ein
 * Gateway meldet Einträge unter der Kennung seines LoRa-Knotens) nur, wenn dessen eigene Liste bekannt ist –
 * sonst gälten alle Einträge des Knotens als verwaist.
 */
export const searchIds = (ents: string[], ownId: string, known: Set<string>) => entsDevIds(ents).filter((id) => id === ownId || known.has(id));

/** 1.1: LoRa-Diagnose, die das Gateway am Knoten anlegt (<prefix>/sensor/<devId>/lgw_…, sy/loragw.h) – steht in keiner Liste. */
export function isGatewayDiag(topic: string, nodeIds: Set<string>): boolean {
  const p = topic.split('/').slice(-4);
  return p.length === 4 && p[0] === 'sensor' && nodeIds.has(p[1]) && p[2].startsWith('lgw_') && p[3] === 'config';
}

/**
 * Verwaiste Topics: retained = gehaltene, nicht leere config-Topics unter den devIds der Liste;
 * own = Topics, die die App selbst für das Gerät meldet (Online, Firmware, Diagnose …).
 */
export function findOrphans(prefix: string, ents: string[], retained: string[], own: string[]): string[] {
  const keep = new Set([...ents.map((x) => `${prefix}/${x}/config`), ...own]);
  const ids = new Set(entsDevIds(ents));
  const out: string[] = [];
  for (const t of retained) {
    if (!t.startsWith(`${prefix}/`) || !t.endsWith('/config')) continue;
    const p = t.slice(prefix.length + 1, -'/config'.length).split('/');
    if (p.length !== 3 || !ids.has(p[1]) || !HA_COMPS.has(p[0])) continue;
    if (!keep.has(t)) out.push(t);
  }
  return [...new Set(out)].sort();
}
