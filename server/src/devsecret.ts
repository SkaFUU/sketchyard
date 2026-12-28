// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only

/*
 * Secret-Namen pro Gerät (<gerät>_wifi_ssid, <gerät>_mqtt_password …), 1.0: eindeutig.
 * Aus „a-b“ und „a_b“ wurde früher derselbe Name „a_b_…“ – zwei Geräte teilten sich dann
 * WLAN bzw. Passwort. Jetzt: Grundname, und wenn ein ANDERES Gerät ihn schon verwendet,
 * <grund>_2, _3 … Ein Gerät, das seinen Namen schon verwendet, behält ihn (bestehende Geräte
 * bauen unverändert).
 */

import * as store from './store.js';

/** Grundname aus dem Gerätenamen: Buchstaben, Ziffern, _; klein */
export const deviceKeyBase = (name: string) => name.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase();

const usesSecret = (yaml: string, key: string) => new RegExp(`!secret\\s+["']?${key}["']?(?![\\w])`).test(yaml);

/**
 * Freie Secret-Namen <grund>[_n]_<suffix> für das Gerät `name`, alle Suffixe mit demselben n
 * (WLAN-Name und -Passwort gehören zusammen). Reihenfolge: das n, das das Gerät selbst schon
 * verwendet → erstes n, bei dem kein anderes Gerät einen der Namen verwendet.
 */
export async function deviceSecretKeys<S extends string>(name: string, suffixes: readonly S[]): Promise<Record<S, string>> {
  const base = deviceKeyBase(name);
  const devs = await store.listDevices();
  const mine = (d: store.DeviceEntry) => (d.def ? d.def.name === name : path0(d.file) === name);
  const self = devs.filter(mine).map((d) => d.yaml).join('\n');
  const others = devs.filter((d) => !mine(d)).map((d) => d.yaml);
  const keys = (i: number) => Object.fromEntries(suffixes.map((s) => [s, `${base}${i === 1 ? '' : `_${i}`}_${s}`])) as Record<S, string>;
  for (let i = 1; i < 100; i++) if (Object.values<string>(keys(i)).some((k) => usesSecret(self, k))) return keys(i);
  for (let i = 1; i < 100; i++) if (!Object.values<string>(keys(i)).some((k) => others.some((y) => usesSecret(y, k)))) return keys(i);
  throw new Error(`no free secret name for ${name}`);
}

/** Dateiname ohne .yaml (fehlerhafte Definition ohne def) */
function path0(file: string) {
  return file.replace(/^.*[\\/]/, '').replace(/\.yaml$/, '');
}

/** Gehört der Secret-Name zum Gerät (<grund>[_n]_<suffix>)? Für die Anzeige „eigenes … dieses Geräts“. */
export const isDeviceSecretKey = (name: string, key: string, suffix: string) =>
  new RegExp(`^${deviceKeyBase(name)}(?:_\\d+)?_${suffix}$`).test(key);
