// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Neuling-Weg: was beim Einrichten eines Geräts noch fehlt (Checkliste) und WLAN aus dem Anlege-Assistenten.
import * as store from './store.js';
import { deviceMqttOf, hasBlocks } from './blocks.js';
import { deviceSecretKeys } from './devsecret.js';
import { UserError } from './util.js';
import { tr } from './i18n.js';

export type SetupState = {
  blocks: boolean;
  /** ok | missing (Secret fehlt) | none (kein WLAN-Name) | ethernet | lora | off (kein Baustein network) */
  network: 'ok' | 'missing' | 'none' | 'ethernet' | 'lora' | 'off';
  ha: boolean;
  broker: boolean;
  /**
   * MQTT der App selbst: ok = gerade verbunden; down = eingerichtet (Einstellungen oder Mosquitto-Dienst der
   * HA-App), aber (noch) nicht verbunden; none = keins – dann fehlen ihre HA-Einträge und der Online-Status.
   */
  appMqtt: 'ok' | 'down' | 'none';
  io: number;
  ioHa: number;
  otaPassword: 'ok' | 'missing' | 'plain' | 'none';
};

/** Was beim Einrichten noch fehlt – für die Checkliste oben im Gerät. Werte von Secrets nie, nur ob es sie gibt. */
export async function setupState(d: store.DeviceDef, app: { configured?: boolean; connected?: boolean } = {}): Promise<SetupState> {
  const secrets = await store.loadSecrets();
  const b = d.sketchyard;
  const sec = (v: unknown) => (v instanceof store.Secret ? (v.name in secrets && String(secrets[v.name] ?? '') !== '' ? 'ok' : 'missing') : v ? 'plain' : 'none');
  const settings = await store.getSettings();
  const broker = !!deviceMqttOf(d, settings.deviceMqtt)?.host;
  // erst ein erfolgreiches Verbinden zählt – ein unerreichbarer Broker ist kein „ok“
  const appMqtt = app.connected ? 'ok' : app.configured || !!settings.mqtt?.url?.trim() ? 'down' : 'none';
  let network: SetupState['network'];
  if (!b?.network) network = b?.lora ? 'lora' : 'off';
  else if (b.network.type === 'ethernet') network = 'ethernet';
  else {
    const s = sec(b.network.ssid);
    network = s === 'ok' || s === 'plain' ? 'ok' : s === 'missing' ? 'missing' : 'none';
  }
  return {
    blocks: !!b && hasBlocks(d),
    network,
    ha: !!b?.ha,
    broker,
    appMqtt,
    io: (d.io ?? []).length,
    ioHa: (d.io ?? []).filter((r) => r.ha).length,
    otaPassword: sec(d.ota?.password),
  };
}

/**
 * WLAN aus dem Anlege-Assistenten als Secrets ablegen. Noch kein Standard-WLAN (wifi_ssid) → wird es zum Standard;
 * sonst eigene Secrets <gerät>_wifi_ssid/_password (0.25.1: das Standard-WLAN ändert sich nur in den Einstellungen).
 * Leere SSID bei eigenem WLAN = bisherige behalten; Passwort nur überschreiben, wenn eins eingegeben wurde.
 */
export async function wifiSecrets(name: string, w: { ssid: string; password?: string }) {
  const secrets = await store.loadSecrets();
  const ssid = w.ssid.trim();
  // Standard-WLAN: noch keins da, oder dasselbe WLAN ohne abweichendes Passwort. Sonst eigene Secrets – der Standard bleibt unverändert.
  const shared = !('wifi_ssid' in secrets) || (String(secrets.wifi_ssid) === ssid && (!w.password || String(secrets.wifi_password ?? '') === w.password));
  const own = shared ? null : await deviceSecretKeys(name, ['wifi_ssid', 'wifi_password'] as const);
  const sKey = own?.wifi_ssid ?? 'wifi_ssid';
  const pKey = own?.wifi_password ?? 'wifi_password';
  if (!ssid && !(sKey in secrets)) throw new UserError(tr('Enter the WiFi name'));
  if (ssid && (!(sKey in secrets) || String(secrets[sKey]) !== ssid)) await store.setSecret(sKey, ssid, shared ? 'WLAN-Name' : `WLAN-Name ${name}`);
  if (w.password) await store.setSecret(pKey, w.password, shared ? 'WLAN-Passwort' : `WLAN-Passwort ${name}`);
  const hasPw = !!w.password || pKey in secrets;
  return { ssid: new store.Secret(sKey), ...(hasPw ? { password: new store.Secret(pKey) } : {}) };
}

/** Hotspot als Rückfall (Assistent, 0.20): nur mit ap_password (8–63 Zeichen) in secrets.yaml, sonst null */
export async function hotspotFallback() {
  const len = String((await store.loadSecrets()).ap_password ?? '').length;
  return len >= 8 && len <= 63 ? { after_min: 3, password: new store.Secret('ap_password') } : null;
}
