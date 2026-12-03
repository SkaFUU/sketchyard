import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { P } from './config.js';
import { getSettings, loadSecrets, Secret, type Blocks, type DeviceDef } from './store.js';
import { ensureDir, exists, UserError } from './util.js';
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
  throw new UserError(`Geräte-Bibliothek Sketchyard ${version} ist nicht vorhanden (diese App bringt ${bv} mit) – im Reiter Bausteine auf ${bv} aktualisieren`);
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
  if (!blocksSupported(def.board.fqbn)) throw new UserError('Bausteine gibt es für RP2040/RP2350 (arduino-pico), ESP32 und ESP8266');
  const secrets = await loadSecrets();
  const val = (v: unknown, what: string) => {
    if (v instanceof Secret) {
      if (!(v.name in secrets)) throw new UserError(`${what}: Secret „${v.name}“ fehlt in secrets.yaml`);
      return String(secrets[v.name]);
    }
    return v === undefined || v === null ? undefined : String(v);
  };
  const out: Record<string, unknown> = { SKETCHYARD_ID: objectId(def.name) };
  const n = b.network;
  if (n) {
    out.SY_NETWORK = n.type === 'wifi' ? 1 : 2;
    if (n.type === 'wifi') {
      const ssid = val(n.ssid, 'WLAN-Name');
      if (!ssid) throw new UserError('Baustein Netzwerk (WLAN): WLAN-Name fehlt');
      out.SY_WIFI_SSID = ssid;
      out.SY_WIFI_PASSWORD = val(n.password, 'WLAN-Passwort') ?? '';
      // Sendeleistung begrenzen (dBm): hilft bei Boards mit schlecht angepasster Antenne (ESP32-C3 SuperMini)
      if (n.tx_power !== undefined && n.tx_power !== null) {
        const p = Number(n.tx_power);
        if (!Number.isFinite(p) || p < 2 || p > 20.5) throw new UserError('Baustein Netzwerk: tx_power in dBm zwischen 2 und 20,5 (z. B. 8.5)');
        out.SY_WIFI_TX_QDBM = Math.round(p * 4);
      }
      // Improv-Serial: WLAN über USB einrichten (z. B. gleich nach dem Flashen im Browser)
      if (n.improv) out.SY_IMPROV = 1;
      // WLAN-Notfall: Hotspot „<gerät>-setup“ nach N min ohne WLAN – immer mit Passwort (nie offen)
      if (n.hotspot) {
        const after = Number(n.hotspot.after_min ?? 3);
        if (!Number.isFinite(after) || after < 1 || after > 60) throw new UserError('Baustein Netzwerk: Hotspot nach 1 bis 60 Minuten ohne WLAN');
        if (n.hotspot.password !== undefined && !(n.hotspot.password instanceof Secret))
          throw new UserError('Baustein Netzwerk: Hotspot-Passwort bitte als !secret (z. B. !secret ap_password), nicht als Klartext in der Gerätedatei');
        const pw = val(n.hotspot.password, 'Hotspot-Passwort');
        if (!pw) throw new UserError('Baustein Netzwerk: Der Hotspot braucht ein Passwort (Secret ap_password, mindestens 8 Zeichen) – ein offener Hotspot ist nicht vorgesehen');
        if (pw.length < 8 || pw.length > 63) throw new UserError('Baustein Netzwerk: Hotspot-Passwort muss 8 bis 63 Zeichen haben');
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
      if (!/^[A-Za-z0-9_-]+$/.test(b.ha.device_id)) throw new UserError('Baustein ha: Geräte-Kennung nur aus Buchstaben, Ziffern, _ und -');
      out.SY_HA_DEVICE_ID = b.ha.device_id;
    }
    if (b.ha.prefix) out.SY_HA_PREFIX = b.ha.prefix;
  }
  out.SY_TIME = b.time ? 1 : 0;
  if (b.time) {
    if (!n) throw new UserError('Baustein time braucht den Baustein network (NTP bzw. Zeit über MQTT)');
    const t = typeof b.time === 'object' ? b.time : {};
    out.SY_TIME_TZ = posixTz(t.tz || appTimeZone());
    const ntp = (t.ntp ?? []).map((s) => String(s).trim()).filter(Boolean);
    for (const s of ntp) if (!/^[A-Za-z0-9.-]+$/.test(s)) throw new UserError(`Baustein time: NTP-Server „${s}“ ist kein gültiger Name`);
    if (ntp.length > 2) throw new UserError('Baustein time: höchstens zwei NTP-Server');
    if (ntp[0]) out.SY_NTP1 = ntp[0];
    if (ntp[1]) out.SY_NTP2 = ntp[1];
    const hasLat = t.lat !== undefined && t.lat !== null;
    const hasLon = t.lon !== undefined && t.lon !== null;
    if (hasLat !== hasLon) throw new UserError('Baustein time: für Sonnenzeiten Breite UND Länge angeben');
    if (hasLat) {
      const lat = Number(t.lat);
      const lon = Number(t.lon);
      if (!(lat >= -90 && lat <= 90) || !(lon >= -180 && lon <= 180)) throw new UserError('Baustein time: Koordinaten ungültig (Breite −90…90, Länge −180…180)');
      out.SY_LAT = lat;
      out.SY_LON = lon;
    }
    if (t.ha === false) out.SY_TIME_HA = 0;
  }
  if (b.status || b.logs || b.ha) {
    const m = (await getSettings()).deviceMqtt;
    if (!m?.host) throw new UserError('Bausteine status/logs/ha: in den Einstellungen „MQTT für Geräte“ den Broker (IP von Home Assistant) eintragen');
    out.SY_MQTT_HOST = m.host;
    out.SY_MQTT_PORT = m.port ?? 1883;
    if (m.username) out.SY_MQTT_USER = m.username;
    if (m.passwordSecret) {
      if (!(m.passwordSecret in secrets)) throw new UserError(`MQTT für Geräte: Secret „${m.passwordSecret}“ fehlt in secrets.yaml`);
      out.SY_MQTT_PASSWORD = String(secrets[m.passwordSecret]);
    }
  }
  return out;
}
