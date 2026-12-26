// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Standard-Zugangsdaten (0.25.1): WLAN und MQTT für Geräte an einer Stelle.
 * Werte landen als Secrets (wifi_ssid/wifi_password, MQTT-Passwort) – Passwörter kommen nie zurück,
 * nur „gesetzt / nicht gesetzt“. Nicht über die KI-Schnittstelle erreichbar.
 */
import * as store from './store.js';
import { UserError } from './util.js';
import { tr } from './i18n.js';

/** Secret für das MQTT-Passwort der Geräte, wenn noch keins gewählt ist */
export const DEVICE_MQTT_SECRET = 'mqtt_device_password';

export type DefaultsMissing = 'wifi_ssid' | 'wifi_password' | 'mqtt_host' | 'mqtt_user' | 'mqtt_password';

export interface Defaults {
  wifi: { ssid: string; passwordSet: boolean };
  mqtt: { host: string; port: number | null; username: string; passwordSet: boolean };
  missing: DefaultsMissing[];
}

const filled = (secrets: Record<string, unknown>, k?: string) => !!k && k in secrets && secrets[k] !== null && typeof secrets[k] !== 'object' && String(secrets[k]) !== '';

export async function getDefaults(): Promise<Defaults> {
  const secrets = await store.loadSecrets();
  const m = (await store.getSettings()).deviceMqtt;
  const d: Defaults = {
    wifi: { ssid: filled(secrets, 'wifi_ssid') ? String(secrets.wifi_ssid) : '', passwordSet: filled(secrets, 'wifi_password') },
    mqtt: { host: m?.host ?? '', port: m?.port ?? null, username: m?.username ?? '', passwordSet: filled(secrets, m?.passwordSecret) },
    missing: [],
  };
  if (!d.wifi.ssid) d.missing.push('wifi_ssid');
  if (!d.wifi.passwordSet) d.missing.push('wifi_password');
  if (!d.mqtt.host) d.missing.push('mqtt_host');
  if (!d.mqtt.username) d.missing.push('mqtt_user');
  if (!d.mqtt.passwordSet) d.missing.push('mqtt_password');
  return d;
}

export interface DefaultsBody {
  wifi?: { ssid?: string; password?: string };
  mqtt?: { host?: string; port?: number | string | null; username?: string; password?: string };
}

/** Speichern. Leeres Passwort-Feld = unverändert, leere SSID = unverändert. */
export async function setDefaults(b: DefaultsBody) {
  if (b.wifi) {
    const ssid = String(b.wifi.ssid ?? '').trim();
    if (ssid.length > 32) throw new UserError(tr('WiFi name: at most 32 characters'));
    if (ssid) await store.setSecret('wifi_ssid', ssid, 'WLAN-Name');
    if (b.wifi.password) await store.setSecret('wifi_password', String(b.wifi.password), 'WLAN-Passwort');
  }
  if (b.mqtt) {
    const settings = await store.getSettings();
    const cur = settings.deviceMqtt;
    const host = String(b.mqtt.host ?? '').trim();
    if (host && !/^[\w.-]+$/.test(host)) throw new UserError(tr('Broker for devices: IP or name only, e.g. 192.168.1.10'));
    const port = b.mqtt.port === undefined || b.mqtt.port === null || b.mqtt.port === '' ? undefined : Number(b.mqtt.port);
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new UserError(tr('MQTT port: 1 to 65535'));
    // eigenes Secret, falls das bisherige auch die App-Anmeldung (MQTT Home Assistant) ist – sonst änderte sich die mit
    let pwName = cur?.passwordSecret;
    if (b.mqtt.password) {
      if (!pwName || pwName === settings.mqtt?.passwordSecret) pwName = DEVICE_MQTT_SECRET;
      await store.setSecret(pwName, String(b.mqtt.password), 'MQTT password for devices');
    }
    settings.deviceMqtt = host ? { host, port, username: String(b.mqtt.username ?? '').trim() || undefined, passwordSecret: pwName || undefined } : undefined;
    await store.saveSettings(settings);
  }
  return getDefaults();
}

/** WLAN eines Geräts: Standard (wifi_ssid/wifi_password) oder eigene Secret-Namen */
export function wifiModeOf(def: store.DeviceDef): 'default' | 'own' | undefined {
  const n = def.sketchyard?.network;
  if (!n || (n.type !== 'wifi' && !n.ssid)) return undefined;
  const sName = n.ssid instanceof store.Secret ? n.ssid.name : undefined;
  const pName = n.password instanceof store.Secret ? n.password.name : undefined;
  return sName === 'wifi_ssid' && (pName === undefined || pName === 'wifi_password') ? 'default' : 'own';
}
