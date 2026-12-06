// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * A24 im Betrieb: Hub (havalues.ts) mit MQTT und der HA-WebSocket-Verbindung verbinden.
 * Zugang zu HA, in dieser Reihenfolge:
 *  1. HA-App: Supervisor (SUPERVISOR_TOKEN, ws://supervisor/core/websocket)
 *  2. Umgebung: SKETCHYARD_HA_URL + SKETCHYARD_HA_TOKEN (Docker/Compose)
 *  3. Einstellungen: haApi.url + Long-Lived-Token als Secret (haApi.tokenSecret in secrets.yaml)
 * Der Token wird nie protokolliert, nie an die App zurückgegeben und steht in keiner Fehlermeldung.
 */
import path from 'node:path';
import { HaLink, HaValueHub, wantsFrom, wsUrl, type HaAccess } from './havalues.js';
import { mqttEvents, publishIn } from './mqtt.js';
import { getSettings, listDevices, loadSecrets } from './store.js';
import { tr } from './i18n.js';
import { UserError } from './util.js';

const hub = new HaValueHub({ publish: publishIn });
let link: HaLink | null = null;
let source: HaAccess['source'] | null = null;
let configError: string | undefined;
let loaded = false;
let pendingRetained: string[] = [];

async function access(): Promise<HaAccess | null> {
  configError = undefined;
  const sup = process.env.SUPERVISOR_TOKEN;
  if (sup) return { url: 'ws://supervisor/core/websocket', token: sup, source: 'supervisor' };
  const eu = process.env.SKETCHYARD_HA_URL;
  const et = process.env.SKETCHYARD_HA_TOKEN;
  try {
    if (eu && et) return { url: wsUrl(eu), token: et, source: 'env' };
    const h = (await getSettings()).haApi;
    if (!h?.url) return null;
    if (!h.tokenSecret) {
      configError = tr('Home Assistant: token missing (secret name in the settings)');
      return null;
    }
    const tok = (await loadSecrets())[h.tokenSecret];
    if (tok === undefined || tok === null || String(tok) === '') {
      configError = tr('Secret “{name}” missing in secrets.yaml', { name: h.tokenSecret });
      return null;
    }
    return { url: wsUrl(h.url), token: String(tok), source: 'settings' };
  } catch (e) {
    configError = (e as Error).message;
    return null;
  }
}

async function loadWants() {
  const list = await listDevices();
  const devs = list.flatMap((d) => (d.def ? [d.def] : []));
  // auch fehlerhafte Gerätedateien zählen als eigene (Name = Dateiname)
  hub.setOwnDevices(list.map((d) => d.def?.name ?? path.basename(d.file, '.yaml')));
  hub.setWanted(wantsFrom(devs));
  loaded = true;
  if (pendingRetained.length) {
    const p = pendingRetained;
    pendingRetained = [];
    for (const t of p) hub.retainedSeen(t, 'x');
  }
  await link?.resubscribe();
}

let chain: Promise<void> = Promise.resolve();
const queue = (fn: () => Promise<void>) => (chain = chain.then(fn).catch((e) => console.error(`HA-Werte: ${(e as Error).message}`)));

/** Start und nach Änderung des Zugangs (Einstellungen). */
export function startHaValues() {
  return queue(async () => {
    link?.stop();
    link = null;
    const a = await access();
    source = a?.source ?? null;
    await loadWants();
    if (!a) return;
    link = new HaLink(a, hub);
    link.start();
  });
}

mqttEvents.on('devices', () => void queue(loadWants));
mqttEvents.on('ready', () => hub.resendAll());
mqttEvents.on('retainedIn', (topics: string[]) => {
  if (!loaded) pendingRetained.push(...topics);
  else for (const t of topics) hub.retainedSeen(t, 'x');
});

/** Zustand für die App (ohne Token). */
export function haValuesInfo() {
  return {
    configured: !!link,
    source,
    // Docker ohne Zugang: Abschnitt ausgegraut mit Hinweis
    available: !!link,
    connected: !!link?.state.connected,
    error: configError ?? link?.state.error,
    version: link?.state.version,
    entities: hub.entities().length,
    values: hub.status(),
  };
}

/** Alle Entitäten für die Auswahl im Reiter Bausteine (get_states, nur lesend). */
export async function haEntities() {
  if (!link) throw new UserError(tr('Home Assistant is not connected'));
  const list = await link.getStates();
  return list
    .map((e) => ({
      id: e.entity_id,
      name: typeof e.attributes?.friendly_name === 'string' ? e.attributes.friendly_name : undefined,
      state: e.state,
      unit: typeof e.attributes?.unit_of_measurement === 'string' ? e.attributes.unit_of_measurement : undefined,
      attributes: Object.keys(e.attributes ?? {}).filter((k) => !['friendly_name', 'unit_of_measurement', 'icon', 'entity_picture'].includes(k)),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
