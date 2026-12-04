// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { P } from './config.js';
import { getSettings, loadSecrets, Secret, type Blocks, type DeviceDef } from './store.js';
import { ensureDir, exists, UserError } from './util.js';
import { deviceLang, tr } from './i18n.js';
import { posixTz } from './tz.js';

/*
 * Bausteine der Geräte-Bibliothek „Sketchyard“ (device-lib/Sketchyard, mit der App ausgeliefert).
 * Gerätedefinition `sketchyard:` → SY_*-Werte in sketchyard_config.h, Bibliothek als feste Version
 * unter libraries/local/Sketchyard@<version>.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
export const BUNDLED_DIR = path.resolve(here, '..', '..', 'device-lib', 'Sketchyard');

/** Kennung für Topics/IDs (Gerätenamen dürfen - enthalten). */
export const objectId = (name: string) => name.toLowerCase().replace(/[^a-z0-9_]/g, '_');

let bundled: string | null = null;
export async function bundledVersion(): Promise<string> {
  if (bundled) return bundled;
  const t = await fsp.readFile(path.join(BUNDLED_DIR, 'library.properties'), 'utf8').catch(() => '');
  bundled = /^version=(.+)$/m.exec(t)?.[1].trim() ?? '0.0.0';
  return bundled;
}

export const hasBlocks = (def: DeviceDef) => !!def.sketchyard && !!(def.sketchyard.network || def.sketchyard.ota || def.sketchyard.status || def.sketchyard.logs || def.sketchyard.ha || def.sketchyard.time);

/** Zeitzone dieser App (in HA: die von Home Assistant) – Vorschlag für den Baustein time. */
export const appTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** Kennung des Geräts in HA (identifiers) – gleich in der App-Discovery und im Gerät. */
export function haDeviceId(def: DeviceDef) {
  const h = def.sketchyard?.ha;
  return (h && typeof h === 'object' && h.device_id) || `sketchyard_${objectId(def.name)}`;
}
const libId = (v: string) => `Sketchyard@${v}`;

async function treeHash(dir: string): Promise<string> {
  const h = crypto.createHash('sha1');
  const walk = async (d: string) => {
    for (const e of (await fsp.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.')) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f);
      else {
        h.update(path.relative(dir, f));
        h.update(await fsp.readFile(f));
      }
    }
  };
  await walk(dir);
  return h.digest('hex');
}

/**
 * Bibliothek in der Version des Geräts bereitstellen. Die App bringt genau eine Version mit; ältere
 * bleiben als Kopie liegen (Sicherung nimmt sie mit). Gleiche Version mit anderem Inhalt gibt es nur
 * während der Entwicklung → dann wird die Kopie erneuert.
 */
export async function ensureLibrary(version: string): Promise<string> {
  const dst = path.join(P.libraries, 'local', libId(version));
  const bv = await bundledVersion();
  if (version === bv) {
    if (!(await exists(dst)) || (await treeHash(dst)) !== (await treeHash(BUNDLED_DIR))) {
      await fsp.rm(dst, { recursive: true, force: true });
      await ensureDir(path.dirname(dst));
      await fsp.cp(BUNDLED_DIR, dst, { recursive: true });
    }
    return libId(version);
  }
  if (await exists(dst)) return libId(version);
  throw new UserError(tr('Device library Sketchyard {v} is not available (this app brings {bv}) – update to {bv} in the tab Blocks', { v: version, bv }));
}

const WIFI_BOARD = (fqbn: string) => /^esp(8266|32):/.test(fqbn) || /^rp2040:rp2040:rpipico2?w$/.test(fqbn);

/** Vorschlag je Board, wenn man die Bausteine einschaltet. */
export async function defaultBlocks(def: DeviceDef): Promise<Blocks> {
  const fqbn = def.board.fqbn;
  const secrets = await loadSecrets();
  const network: NonNullable<Blocks['network']> = WIFI_BOARD(fqbn)
    ? { type: 'wifi', improv: true, ...('wifi_ssid' in secrets ? { ssid: new Secret('wifi_ssid') } : {}), ...('wifi_password' in secrets ? { password: new Secret('wifi_password') } : {}) }
    : { type: 'ethernet', chip: /5100s/.test(fqbn) ? 'w5100s' : 'w5500', cs: 17 };
  return { version: await bundledVersion(), network, ota: true, status: true, logs: true };
}

/** Welche Plattformen die Bibliothek kann (Rest: Bausteine nicht wählbar). */
export const blocksSupported = (fqbn: string) => /^(rp2040:rp2040|esp32:esp32|esp8266:esp8266):/.test(fqbn);

/**
 * SY_*-Werte für sketchyard_config.h (Secrets bereits aufgelöst). Leer, wenn keine Bausteine.
 */
export async function blockDefines(def: DeviceDef): Promise<Record<string, unknown>> {
  const b = def.sketchyard;
  if (!b || !hasBlocks(def)) return {};
  if (!blocksSupported(def.board.fqbn)) throw new UserError(tr('Blocks exist for RP2040/RP2350 (arduino-pico), ESP32 and ESP8266'));
  const secrets = await loadSecrets();
  const val = (v: unknown, what: string) => {
    if (v instanceof Secret) {
      if (!(v.name in secrets)) throw new UserError(`${what}: ${tr('Secret “{name}” missing in secrets.yaml', { name: v.name })}`);
      return String(secrets[v.name]);
    }
    return v === undefined || v === null ? undefined : String(v);
  };
  const out: Record<string, unknown> = { SKETCHYARD_ID: objectId(def.name) };
  // Sprache der Texte der Bibliothek (HA-Entitätsnamen, Hotspot-Seite) = Gerätesprache der App
  if (deviceLang() === 'de') out.SY_LANG_DE = 1;
  const n = b.network;
  if (n) {
    out.SY_NETWORK = n.type === 'wifi' ? 1 : 2;
    if (n.type === 'wifi') {
      const ssid = val(n.ssid, tr('WiFi name'));
      if (!ssid) throw new UserError(tr('Network block (WiFi): WiFi name missing'));
      out.SY_WIFI_SSID = ssid;
      out.SY_WIFI_PASSWORD = val(n.password, tr('WiFi password')) ?? '';
      // Sendeleistung begrenzen (dBm): hilft bei Boards mit schlecht angepasster Antenne (ESP32-C3 SuperMini)
      if (n.tx_power !== undefined && n.tx_power !== null) {
        const p = Number(n.tx_power);
        if (!Number.isFinite(p) || p < 2 || p > 20.5) throw new UserError(tr('Network block: tx_power in dBm between 2 and 20.5 (e.g. 8.5)'));
        out.SY_WIFI_TX_QDBM = Math.round(p * 4);
      }
      // Improv-Serial: WLAN über USB einrichten (z. B. gleich nach dem Flashen im Browser)
      if (n.improv) out.SY_IMPROV = 1;
      // WLAN-Notfall: Hotspot „<gerät>-setup“ nach N min ohne WLAN – immer mit Passwort (nie offen)
      if (n.hotspot) {
        const after = Number(n.hotspot.after_min ?? 3);
        if (!Number.isFinite(after) || after < 1 || after > 60) throw new UserError(tr('Network block: hotspot after 1 to 60 minutes without WiFi'));
        if (n.hotspot.password !== undefined && !(n.hotspot.password instanceof Secret))
          throw new UserError(tr('Network block: please give the hotspot password as !secret (e.g. !secret ap_password), not as plain text in the device file'));
        const pw = val(n.hotspot.password, tr('Hotspot password'));
        if (!pw) throw new UserError(tr('Network block: the hotspot needs a password (secret ap_password, at least 8 characters) – an open hotspot is not intended'));
        if (pw.length < 8 || pw.length > 63) throw new UserError(tr('Network block: hotspot password must have 8 to 63 characters'));
        out.SY_AP_AFTER_S = Math.round(after * 60);
        out.SY_AP_PASSWORD = pw;
      }
    } else {
      out.SY_ETH_CHIP = n.chip === 'w5100s' ? 5100 : n.chip === 'enc28j60' ? 28 : 5500;
      out.SY_ETH_CS = n.cs ?? 17;
    }
    if (n.restart_s !== undefined) out.SY_NET_RESTART_S = n.restart_s;
  }
  const ota = b.ota;
  out.SY_OTA = ota ? 1 : 0;
  if (ota && typeof ota === 'object') {
    if (ota.window_s !== undefined) out.SY_OTA_WINDOW_S = ota.window_s;
    if (ota.watchdog_s !== undefined) out.SY_WDT_S = ota.watchdog_s;
    if (ota.safe_boots !== undefined) out.SY_SAFE_BOOTS = ota.safe_boots;
  }
  out.SY_STATUS = b.status ? 1 : 0;
  out.SY_LOGS = b.logs ? 1 : 0;
  if (b.logs && typeof b.logs === 'object' && b.logs.level) out.SY_LOG_LEVEL = { debug: 0, info: 1, warn: 2, error: 3 }[b.logs.level];
  out.SY_HA = b.ha ? 1 : 0;
  if (b.ha && typeof b.ha === 'object') {
    if (b.ha.device_id) {
      if (!/^[A-Za-z0-9_-]+$/.test(b.ha.device_id)) throw new UserError(tr('Block ha: device ID only of letters, digits, _ and -'));
      out.SY_HA_DEVICE_ID = b.ha.device_id;
    }
    if (b.ha.prefix) out.SY_HA_PREFIX = b.ha.prefix;
  }
  out.SY_TIME = b.time ? 1 : 0;
  if (b.time) {
    if (!n) throw new UserError(tr('Block time needs the block network (NTP or time via MQTT)'));
    const t = typeof b.time === 'object' ? b.time : {};
    out.SY_TIME_TZ = posixTz(t.tz || appTimeZone());
    const ntp = (t.ntp ?? []).map((s) => String(s).trim()).filter(Boolean);
    for (const s of ntp) if (!/^[A-Za-z0-9.-]+$/.test(s)) throw new UserError(tr('Block time: NTP server “{name}” is not a valid name', { name: s }));
    if (ntp.length > 2) throw new UserError(tr('Block time: at most two NTP servers'));
    if (ntp[0]) out.SY_NTP1 = ntp[0];
    if (ntp[1]) out.SY_NTP2 = ntp[1];
    const hasLat = t.lat !== undefined && t.lat !== null;
    const hasLon = t.lon !== undefined && t.lon !== null;
    if (hasLat !== hasLon) throw new UserError(tr('Block time: give latitude AND longitude for sun times'));
    if (hasLat) {
      const lat = Number(t.lat);
      const lon = Number(t.lon);
      if (!(lat >= -90 && lat <= 90) || !(lon >= -180 && lon <= 180)) throw new UserError(tr('Block time: invalid coordinates (latitude −90…90, longitude −180…180)'));
      out.SY_LAT = lat;
      out.SY_LON = lon;
    }
    if (t.ha === false) out.SY_TIME_HA = 0;
  }
  if (b.status || b.logs || b.ha) {
    const m = (await getSettings()).deviceMqtt;
    if (!m?.host) throw new UserError(tr('Blocks status/logs/ha: enter the broker (IP of Home Assistant) under “MQTT for devices” in the settings'));
    out.SY_MQTT_HOST = m.host;
    out.SY_MQTT_PORT = m.port ?? 1883;
    if (m.username) out.SY_MQTT_USER = m.username;
    if (m.passwordSecret) {
      if (!(m.passwordSecret in secrets)) throw new UserError(`${tr('MQTT for devices')}: ${tr('Secret “{name}” missing in secrets.yaml', { name: m.passwordSecret })}`);
      out.SY_MQTT_PASSWORD = String(secrets[m.passwordSecret]);
    }
  }
  return out;
}
