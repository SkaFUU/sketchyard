// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { P } from './config.js';
import { addRedaction, getSettings, listDevices, loadDevice, loadSecrets, patchDevice, Secret, type Blocks, type DeviceDef, type DeviceEntry } from './store.js';
import { devIdHex, loraDevId, loraDevId2, loraFnv16, loraKdf, loraKdf2, loraNetId } from './loranet.js';
import { compareVersions, ensureDir, exists, UserError } from './util.js';
import { deviceLang, tr } from './i18n.js';
import { posixTz } from './tz.js';
import { boardChip } from './packages.js';
import { checkHaValues } from './havalues.js';
import { HA_VALUES_MIN_LIB } from './shared/minlib.js';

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

export const hasBlocks = (def: DeviceDef) => !!def.sketchyard && !!(def.sketchyard.network || def.sketchyard.ota || def.sketchyard.status || def.sketchyard.logs || def.sketchyard.ha || def.sketchyard.time || def.sketchyard.lora || def.sketchyard.lora_gateway);

/** Funk-Bibliothek des Bausteins lora (MIT, THIRD_PARTY.md) – feste Version. */
export const LORA_LIB = 'RadioLib@8.0.0';
/** Ab dieser Version kann die Geräte-Bibliothek LoRa. */
export const LORA_MIN_LIB = '0.9.0';

/**
 * EU868-Teilbänder (ERC/REC 70-03 Anhang 1) – gleiche Tabelle wie sy/duty.h im Gerät (der Test
 * blocks.test.ts vergleicht beide). Der ganze Kanal (Mitte ± Bandbreite/2) muss in einem Teilband
 * liegen; Leistung höchstens maxDbm (ERP). dutyPermille = erlaubte Sendezeit in Promille.
 */
export const EU868 = [
  { lo: 863000000, hi: 865000000, dutyPermille: 1, maxDbm: 14 },
  { lo: 865000000, hi: 868000000, dutyPermille: 10, maxDbm: 14 },
  { lo: 868000000, hi: 868600000, dutyPermille: 10, maxDbm: 14 },
  { lo: 868700000, hi: 869200000, dutyPermille: 1, maxDbm: 14 },
  { lo: 869400000, hi: 869650000, dutyPermille: 100, maxDbm: 27 },
  { lo: 869700000, hi: 870000000, dutyPermille: 10, maxDbm: 14 },
];
export function eu868Band(freqHz: number, bwHz: number) {
  const half = bwHz / 2;
  return EU868.find((b) => freqHz - half >= b.lo && freqHz + half <= b.hi) ?? null;
}
/**
 * Sendezeit eines LoRa-Rahmens in ms (Semtech AN1200.13: expliziter Header, CRC an, Low-Data-Rate-
 * Optimierung ab 16 ms Symbolzeit wie RadioLib). cr = 5…8 für 4/5…4/8.
 */
export function loraAirtimeMs(bytes: number, sf: number, bwHz: number, cr: number, preamble = 8): number {
  const tsym = (2 ** sf / bwHz) * 1000;
  const de = tsym >= 16 ? 1 : 0;
  const n = Math.max(Math.ceil((8 * bytes - 4 * sf + 28 + 16) / (4 * (sf - 2 * de))) * cr, 0);
  return (preamble + 4.25) * tsym + (8 + n) * tsym;
}
/** Typische Rahmen: ein Wert mit Topic (Kopf 13 + Tag 8 + ACK 6 + ~13 Nutzdaten), reine Bestätigung. */
export const LORA_UP_BYTES = 40;
export const LORA_ACK_BYTES = 23;
/** Das Gateway meldet ein Funkgerät nach so vielen Sekunden ohne Rahmen als offline (SY_LORA_GW_OFFLINE_S). */
export const LORA_GW_OFFLINE_S = 1800;
/** Ab dieser Version kann die Geräte-Bibliothek LoRa zusammen mit dem Baustein sleep. */
export const LORA_SLEEP_MIN_LIB = '0.15.0';
/** Ab dieser Version kann die Geräte-Bibliothek abgeleitete Schlüssel (A31, lora.network / lora_gateway.net_key). */
export const LORA_KDF_MIN_LIB = '0.17.0';
/** A33: ab dieser Version funkt die Geräte-Bibliothek Protokoll Version 2 (Netz-ID, devId2) – das Gateway muss mindestens so neu sein. */
export const LORA_V2_MIN_LIB = '0.20.0';
/** Ab dieser Version fragt ein LoRa-Gerät zyklisch nach Befehlen und das Gateway wiederholt sie bis zur Bestätigung. */
export const LORA_POLL_MIN_LIB = '1.3.0';
/** Standard der Bibliothek: Abfrage alle 5 s (SY_LORA_POLL_S), Befehl 60 Minuten gültig (SY_LORA_GW_CMD_TTL_S). */
export const LORA_POLL_S = 5;
export const LORA_CMD_VALID_MIN = 60;
const LORA_BW = [62.5, 125, 250, 500];
const LORA_TCXO = [0, 1.6, 1.7, 1.8, 2.2, 2.4, 2.7, 3.0, 3.3];
const LORA_PINS = ['nss', 'sck', 'mosi', 'miso', 'rst', 'busy', 'dio1'] as const;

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

/** Boards mit eingebautem Ethernet (LAN8720 am klassischen ESP32): Vorschlag Ethernet statt WLAN. */
const LAN8720_BOARD = (fqbn: string) => /^esp32:esp32:wt32-eth01(:|$)/.test(fqbn);
const WIFI_BOARD = (fqbn: string) => (/^esp(8266|32):/.test(fqbn) && !LAN8720_BOARD(fqbn)) || /^rp2040:rp2040:rpipico2?w$/.test(fqbn);

/** Ab dieser Version kann die Geräte-Bibliothek Ethernet am ESP32 (LAN8720, WT32-ETH01). */
export const ETH_ESP32_MIN_LIB = '0.19.0';
/** 0.23: LAN→WLAN-Rückfall am WT32-ETH01 */
export const ETH_FALLBACK_MIN_LIB = '0.23.0';

/** Vorschlag je Board, wenn man die Bausteine einschaltet. */
export async function defaultBlocks(def: DeviceDef): Promise<Blocks> {
  const fqbn = def.board.fqbn;
  const secrets = await loadSecrets();
  const network: NonNullable<Blocks['network']> = WIFI_BOARD(fqbn)
    ? { type: 'wifi', improv: true, ...('wifi_ssid' in secrets ? { ssid: new Secret('wifi_ssid') } : {}), ...('wifi_password' in secrets ? { password: new Secret('wifi_password') } : {}) }
    : LAN8720_BOARD(fqbn)
      ? { type: 'ethernet', chip: 'lan8720' }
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
      // ohne Namen nur mit Improv/Hotspot („WLAN später“): Gerät wartet auf die Daten per USB oder Hotspot-Seite
      if (!ssid && !n.improv && !n.hotspot) throw new UserError(tr('Network block (WiFi): WiFi name missing'));
      out.SY_WIFI_SSID = ssid ?? '';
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
      Object.assign(out, await ethernetDefines(def));
      // 0.23: WLAN-Rückfall (nur WT32/LAN8720, ethernetDefines prüft das)
      const fbSsid = val(n.ssid, tr('WiFi name'));
      if (fbSsid) {
        out.SY_ETH_WIFI_SSID = fbSsid;
        out.SY_ETH_WIFI_PASSWORD = val(n.password, tr('WiFi password')) ?? '';
        if (n.fallback_s !== undefined && n.fallback_s !== null) out.SY_ETH_FALLBACK_S = Number(n.fallback_s);
      }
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
      // A31: das Gateway erzwingt für Netzgeräte sketchyard_<name> – keine abweichende Kennung ins HELLO
      if (b.lora?.network !== undefined && b.lora?.network !== null && b.ha.device_id !== `sketchyard_${objectId(def.name)}`)
        throw new UserError(tr('Block ha: devices with network: (derived key) always get the HA device ID sketchyard_{name} – the gateway enforces it. Leave the HA device ID empty.', { name: objectId(def.name) }));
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
  if (b.persist?.interval_s !== undefined) out.SY_PERSIST_S = persistInterval(b.persist.interval_s);
  if (b.lora) {
    Object.assign(out, await loraDefines(def));
  } else if (b.status || b.logs || b.ha) {
    const m = deviceMqttOf(def, (await getSettings()).deviceMqtt);
    if (!m?.host) throw new UserError(tr('Blocks status/logs/ha: enter the MQTT broker (IP of Home Assistant) under “Default credentials” in the settings'));
    const what = m.own ? tr('MQTT of the device') : tr('MQTT for devices');
    out.SY_MQTT_HOST = m.host;
    out.SY_MQTT_PORT = m.port ?? 1883;
    if (m.userSecret) {
      if (!(m.userSecret in secrets)) throw new UserError(`${what}: ${tr('Secret “{name}” missing in secrets.yaml', { name: m.userSecret })}`);
      out.SY_MQTT_USER = String(secrets[m.userSecret]);
    } else if (m.username) out.SY_MQTT_USER = m.username;
    if (m.passwordSecret) {
      if (!(m.passwordSecret in secrets)) throw new UserError(`${what}: ${tr('Secret “{name}” missing in secrets.yaml', { name: m.passwordSecret })}`);
      out.SY_MQTT_PASSWORD = String(secrets[m.passwordSecret]);
    }
  }
  if (b.lora_gateway) Object.assign(out, await loraGatewayDefines(def));
  if (b.sleep) Object.assign(out, await sleepDefines(def, await boardChip(def).catch(() => undefined)));
  if (b.ha_values && Object.keys(b.ha_values).length) out.SY_HA_VALUES = await haValuesCheck(def);
  return out;
}

/**
 * Gerät spricht MQTT (status/logs/ha, nicht LoRa), aber unter „MQTT für Geräte“ fehlen Benutzer oder
 * Passwort-Secret. Der Mosquitto von Home Assistant weist anonyme Geräte ab („not authorised“, rc 5).
 */
export function mqttAuthMissing(def: DeviceDef, std: { host?: string; username?: string; passwordSecret?: string } | undefined): boolean {
  const b = def.sketchyard;
  const m = deviceMqttOf(def, std);
  if (!b || b.lora || !(b.status || b.logs || b.ha) || !m?.host) return false;
  return !(m.username || m.userSecret) || !m.passwordSecret;
}

export type EffectiveMqtt = { host: string; port?: number; username?: string; userSecret?: string; passwordSecret?: string; own: boolean };

/**
 * 1.0: MQTT-Zugang, mit dem das Gerät gebaut wird – eigener Block sketchyard.mqtt, sonst „MQTT für Geräte“
 * aus den Einstellungen. Nur Namen von Secrets, nie Werte.
 */
export function deviceMqttOf(def: DeviceDef, std: { host?: string; port?: number; username?: string; passwordSecret?: string } | undefined): EffectiveMqtt | undefined {
  const o = def.sketchyard?.mqtt;
  if (o?.host) {
    const sec = (v: unknown) => (v instanceof Secret ? v.name : undefined);
    return {
      host: String(o.host).trim(),
      ...(o.port ? { port: o.port } : {}),
      ...(o.user instanceof Secret ? { userSecret: o.user.name } : typeof o.user === 'string' && o.user.trim() ? { username: o.user.trim() } : {}),
      ...(sec(o.password) ? { passwordSecret: sec(o.password) } : {}),
      own: true,
    };
  }
  return std?.host ? { host: std.host, ...(std.port ? { port: std.port } : {}), ...(std.username ? { username: std.username } : {}), ...(std.passwordSecret ? { passwordSecret: std.passwordSecret } : {}), own: false } : undefined;
}

/** Eigener Broker ≠ Standard-Broker → Status/Logs/Watch erreichen die App nicht (sie hört nur am Standard-Broker). */
export function mqttForeignBroker(def: DeviceDef, std: { host?: string; port?: number } | undefined): boolean {
  const o = def.sketchyard?.mqtt;
  if (!o?.host) return false;
  return String(o.host).trim().toLowerCase() !== String(std?.host ?? '').trim().toLowerCase() || (o.port ?? 1883) !== (std?.port ?? 1883);
}

/** Secret-Name für das MQTT-Passwort beim Speichern des eigenen Zugangs: neues Passwort → freshKey;
 *  sonst bleibt das bisherige !secret des Geräts (auch ein handgeschriebener Name). Ein verwaistes
 *  <name>_mqtt_password eines gelöschten Geräts wird nie stillschweigend übernommen. */
export function mqttPasswordName(def: DeviceDef, newPassword: boolean, freshKey: string): string | undefined {
  if (newPassword) return freshKey;
  const prev = def.sketchyard?.mqtt?.password;
  return prev instanceof Secret ? prev.name : undefined;
}

/**
 * Baustein network als Ethernet prüfen (Speichern und Bauen gleich) und SY_ETH_* liefern: am ESP32 nur der
 * eingebaute LAN8720 des klassischen ESP32 (WT32-ETH01), am Pico W5500/W5100S/ENC28J60 per SPI.
 */
export async function ethernetDefines(def: DeviceDef): Promise<Record<string, unknown>> {
  const b = def.sketchyard!;
  const n = b.network!;
  const fqbn = def.board.fqbn;
  const bad = (msg: string) => new UserError(`${tr('Network block (Ethernet)')}: ${msg}`);
  if (/^esp8266:/.test(fqbn)) throw bad(tr('not on the ESP8266 – use WiFi'));
  if (/^esp32:/.test(fqbn)) {
    // N1/N3: Board zuerst – nur das WT32-ETH01 (andere Belegungen ungetestet, ohne Pin-Sperren im Profil);
    // sonst führt der Rat im Kreis (erst „wähle LAN8720“, dann „nur WT32“)
    if (!LAN8720_BOARD(fqbn)) throw bad(tr('Ethernet on the ESP32 currently only with the board WT32-ETH01 – use WiFi'));
    if (n.chip !== 'lan8720') throw bad(tr('on the ESP32 only the LAN8720 (e.g. WT32-ETH01) – choose chip LAN8720 or use WiFi'));
    const chip = await boardChip(def).catch(() => undefined);
    if (chip && chip !== 'esp32') throw bad(tr('LAN8720 only on the classic ESP32 – not on {chip}', { chip }));
    // mitgelieferte Bibliothek kann es immer (wie minLib der Module: Version steigt erst bei der Veröffentlichung)
    const bundled = await bundledVersion();
    const ver = String(b.version ?? bundled);
    if (ver !== bundled && compareVersions(ver, ETH_ESP32_MIN_LIB) < 0)
      throw bad(tr('needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: ETH_ESP32_MIN_LIB, cur: ver }));
    if (n.ssid && ver !== bundled && compareVersions(ver, ETH_FALLBACK_MIN_LIB) < 0)
      throw bad(tr('WiFi fallback needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: ETH_FALLBACK_MIN_LIB, cur: ver }));
    return { SY_ETH_CHIP: 8720 };
  }
  if (n.ssid) throw bad(tr('WiFi fallback only on the ESP32 with LAN8720 (WT32-ETH01)'));
  if (n.chip === 'lan8720') throw bad(tr('LAN8720 only on the classic ESP32 (e.g. WT32-ETH01) – on the Pico use W5500, W5100S or ENC28J60'));
  return { SY_ETH_CHIP: n.chip === 'w5100s' ? 5100 : n.chip === 'enc28j60' ? 28 : 5500, SY_ETH_CS: n.cs ?? 17 };
}

// HA_VALUES_MIN_LIB liegt in shared/minlib.ts (die Oberfläche braucht ihn auch)
export { HA_VALUES_MIN_LIB };

/** Baustein ha_values prüfen (Speichern und Bauen): Regeln + Mindest-Bibliothek. Liefert die Anzahl. */
export async function haValuesCheck(def: DeviceDef): Promise<number> {
  const n = checkHaValues(def);
  if (!n) return 0;
  const ver = String(def.sketchyard!.version ?? (await bundledVersion()));
  if (compareVersions(ver, HA_VALUES_MIN_LIB) < 0)
    throw new UserError(`${tr('Block ha_values')}: ${tr('needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: HA_VALUES_MIN_LIB, cur: ver })}`);
  return n;
}

/** Ab dieser Version kann die Geräte-Bibliothek den Baustein sleep. */
export const SLEEP_MIN_LIB = '0.13.0';

/**
 * Pins, die ein ESP32-Chip aus dem Tiefschlaf wecken können (RTC-/LP-GPIO). undefined = Chip unbekannt
 * (dann prüft erst das Gerät).
 */
export function sleepWakePins(chip: string): number[] | undefined {
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  if (chip === 'esp32') return [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, 32, 33, 34, 35, 36, 37, 38, 39];
  if (chip === 'esp32s2' || chip === 'esp32s3') return range(0, 21);
  if (chip === 'esp32c3' || chip === 'esp32c2') return range(0, 5);
  if (chip === 'esp32c6') return range(0, 7);
  return undefined;
}

/**
 * Baustein sleep prüfen und die SY_SLEEP_*-Werte liefern (Speichern und Bauen gleich). chip: build.chip
 * des Boards, wenn bekannt (sonst ohne Pin-Prüfung – die Bibliothek prüft den Rest beim Bauen).
 */
export async function sleepDefines(def: DeviceDef, chip?: string): Promise<Record<string, unknown>> {
  const b = def.sketchyard!;
  const s = typeof b.sleep === 'object' && b.sleep ? b.sleep : {};
  const bad = (msg: string) => new UserError(`${tr('Block sleep')}: ${msg}`);
  const fqbn = def.board.fqbn;
  if (/^rp2040:/.test(fqbn)) throw bad(tr('not for RP2040/RP2350 (Pico) – their deep sleep loses WiFi and has no RTC memory; use an ESP32 or ESP8266'));
  if (!/^(esp32|esp8266):/.test(fqbn)) throw bad(tr('only ESP32 and ESP8266 boards'));
  const ver = String(b.version ?? (await bundledVersion()));
  if (compareVersions(ver, SLEEP_MIN_LIB) < 0) throw bad(tr('needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: SLEEP_MIN_LIB, cur: ver }));
  if (b.lora_gateway) throw bad(tr('not for a LoRa gateway (it must listen all the time)'));
  if (b.network?.type === 'ethernet') throw bad(tr('not with Ethernet (the network chip stays powered) – use WiFi or switch sleep off'));
  if (b.lora) {
    if (compareVersions(ver, LORA_SLEEP_MIN_LIB) < 0) throw bad(tr('together with LoRa it needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: LORA_SLEEP_MIN_LIB, cur: ver }));
  } else if (!b.network) throw bad(tr('needs the block network (the device reports and fetches commands on each wake)'));
  const esp8266 = /^esp8266:/.test(fqbn);
  const int = (v: unknown, dflt: number, lo: number, hi: number, msg: string) => {
    const x = v === undefined || v === null || v === '' ? dflt : Number(v);
    if (!Number.isInteger(x) || x < lo || x > hi) throw bad(msg);
    return x;
  };
  const sec = s.seconds === 0 ? 0 : int(s.seconds, 300, 10, esp8266 ? 10800 : 86400, esp8266 ? tr('sleep time 10 to 10800 seconds (ESP8266: at most 3 h), or 0') : tr('sleep time 10 to 86400 seconds, or 0 (wake pin only)'));
  const awake = int(s.awake_s, 30, 5, 600, tr('awake time per wake 5 to 600 seconds'));
  const out: Record<string, unknown> = { SY_SLEEP: 1, SY_SLEEP_S: sec, SY_SLEEP_AWAKE_S: awake };
  const hasPin = s.wake_pin !== undefined && s.wake_pin !== null && String(s.wake_pin) !== '';
  if (s.wake_level !== undefined && !['low', 'high'].includes(s.wake_level)) throw bad(tr('wake_level: low or high'));
  if (esp8266) {
    if (hasPin) throw bad(tr('the ESP8266 has no wake pin – a button between RST and GND wakes it'));
    if (sec > 0) {
      // Brücke GPIO16 (D0) → RST weckt: GPIO16 darf nicht in der Pin-Tabelle stehen
      // alle Pins der Zeile (auch pins.*, z. B. Reset eines Displays), nicht nur pin/pin2
      const used = (def.io ?? []).find((i) => (i.pin === 16 && !i.exp) || i.pin2 === 16 || Object.values(i.pins ?? {}).includes(16));
      if (used) throw bad(tr('GPIO16 (D0) is the wake bridge to RST – move “{name}” to another pin', { name: used.name }));
    }
  } else {
    if (hasPin) {
      const pin = Number(s.wake_pin);
      if (!Number.isInteger(pin) || pin < 0) throw bad(tr('wake_pin: GPIO number'));
      const ok = chip ? sleepWakePins(chip) : undefined;
      if (ok && !ok.includes(pin)) throw bad(tr('GPIO {pin} cannot wake this chip from deep sleep – possible: {list}', { pin, list: ok.join(', ') }));
      out.SY_SLEEP_WAKE_PIN = pin;
      out.SY_SLEEP_WAKE_LEVEL = s.wake_level === 'high' ? 1 : 0;
    } else if (sec === 0) throw bad(tr('with sleep time 0 a wake pin is needed (otherwise the device never wakes)'));
  }
  return out;
}

/** Speicherintervall der Persist-Variablen prüfen: ganze Sekunden 10…86400 (Flash-Verschleiß). */
export function persistInterval(v: unknown): number {
  const s = Number(v);
  if (!Number.isInteger(s) || s < 10 || s > 86400) throw new UserError(tr('Persist variables: save interval 10 to 86400 seconds'));
  return s;
}

/**
 * Baustein lora prüfen und die SY_LORA_*-Werte liefern – beim Speichern der Bausteine und beim Bauen
 * dieselben Regeln. Fehlertexte nennen nie den Schlüsselwert.
 */
/** pending: noch nicht geschriebene Secrets (beim Speichern erst prüfen, dann anlegen). */
export async function loraDefines(def: DeviceDef, pending: Record<string, string> = {}): Promise<Record<string, unknown>> {
  // Funk statt Netzwerk: Gateway (A12 Stufe 4) gibt alles an den Broker weiter
  const b = def.sketchyard!;
  const lo = b.lora!;
  const bad = (msg: string) => new UserError(`${tr('Block lora')}: ${msg}`);
  const ver = String(b.version ?? (await bundledVersion()));
  if (compareVersions(ver, LORA_MIN_LIB) < 0) throw bad(tr('needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: LORA_MIN_LIB, cur: ver }));
  if (!/^esp32:esp32:/.test(def.board.fqbn)) throw bad(tr('only ESP32 boards (SX1262 radio, e.g. Heltec Wireless Tracker)'));
  if (b.network) throw bad(tr('replaces the block network in this version – remove network'));
  if (b.status || b.logs) throw bad(tr('status and logs do not go over LoRa (airtime) – switch them off'));
  if (b.time) throw bad(tr('the block time needs the block network – switch time off'));
  if (!b.ha) throw bad(tr('needs the block ha (the values go to Home Assistant via the gateway)'));
  // A33: ab 0.20.0 Protokoll Version 2 – die Bibliothek bricht ohne SY_LORA_NET_ID ab (#error)
  const v2 = compareVersions(ver, LORA_V2_MIN_LIB) >= 0;
  const id = objectId(def.name);
  // A33 2b: Befehls-Reserve (leer = Standard der Bibliothek, 20 %)
  const res: Record<string, unknown> = {};
  if (lo.cmd_reserve_pct !== undefined && lo.cmd_reserve_pct !== null) {
    const p = Number(lo.cmd_reserve_pct);
    if (!v2) throw bad(tr('cmd_reserve_pct needs the device library {v} or newer (this device: {cur})', { v: LORA_V2_MIN_LIB, cur: ver }));
    if (!Number.isInteger(p) || p < 0 || p > 50) throw bad(tr('cmd_reserve_pct: whole number 0 to 50'));
    res.SY_LORA_CMD_RESERVE_PCT = p;
  }
  // 1.3: Abfrage-Abstand (leer = Standard der Bibliothek, 5 s) und „Schalter springt nicht zurück“
  const need = (k: string) => {
    if (compareVersions(ver, LORA_POLL_MIN_LIB) < 0) throw bad(tr('{k} needs the device library {v} or newer (this device: {cur})', { k, v: LORA_POLL_MIN_LIB, cur: ver }));
  };
  if (lo.poll_s !== undefined && lo.poll_s !== null) {
    need('poll_s');
    const p = Number(lo.poll_s);
    if (!Number.isInteger(p) || p < 0 || p > 3600) throw bad(tr('{k}: whole number {min} to {max}', { k: 'poll_s', min: 0, max: 3600 }));
    res.SY_LORA_POLL_S = p;
  }
  if (lo.assume_state !== undefined && lo.assume_state !== null && typeof lo.assume_state !== 'boolean') throw bad(tr('assume_state: true or false'));
  if (lo.assume_state) {
    need('assume_state');
    res.SY_HA_ASSUME_STATE = 1;
  }
  if (lo.network !== undefined && lo.network !== null) {
    // A31: Schlüssel aus dem Hauptschlüssel des Gateways; Funkwerte vom Gateway (Leistung, TCXO, Pins bleiben)
    if (compareVersions(ver, LORA_KDF_MIN_LIB) < 0) throw bad(tr('network (derived key) needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: LORA_KDF_MIN_LIB, cur: ver }));
    const { gw, g, master } = await loraNetOf(def, String(lo.network), bad, v2);
    const net = v2 ? loraNetId(master) : 0;
    const key = v2 ? loraKdf2(master, loraDevId2(net, id)) : loraKdf(master, loraDevId(id));
    addRedaction(key);
    const radio = { ...lo, frequency: g.frequency, bandwidth: g.bandwidth, spreading_factor: g.spreading_factor, coding_rate: g.coding_rate, sync_word: g.sync_word };
    // Anzeigename für HA: das Gerät meldet ihn dem Gateway selbst (dynamischer Slot, keine Liste im Gateway-Build)
    const out: Record<string, unknown> = { SY_NETWORK: 0, SY_LORA: 1, SY_LORA_KEY: key, SY_LORA_KDF: 1, SY_LORA_LABEL: utf8Cut(def.name, 32), ...loraRadio(radio, bad), ...res };
    if (v2) {
      await loraNeedV2Gateway(gw, ver, bad);
      out.SY_LORA_NET_ID = net;
    }
    return out;
  }
  const key = await loraKey(lo.key, bad, pending);
  const out: Record<string, unknown> = { SY_NETWORK: 0, SY_LORA: 1, SY_LORA_KEY: key, ...loraRadio(lo, bad), ...res };
  if (v2) out.SY_LORA_NET_ID = await loraListNetId(def, ver, bad);
  return out;
}

/** A33: Gerät mit Protokoll 2 braucht ein Gateway, das es versteht – sonst zuerst das Gateway aktualisieren. */
async function loraNeedV2Gateway(gw: DeviceDef, devVer: string, bad: (m: string) => UserError) {
  const gv = String(gw.sketchyard?.version ?? (await bundledVersion()));
  if (compareVersions(gv, LORA_V2_MIN_LIB) < 0)
    throw bad(tr('gateway “{gw}” has the device library {cur}, this device {dev} (LoRa protocol 2 from {v}) – update the gateway first (build and flash it to {v} or newer), then this device', { gw: gw.name, cur: gv, dev: devVer, v: LORA_V2_MIN_LIB }));
}

/** A33: gültige gespeicherte Netz-ID eines Gateways ohne Hauptschlüssel. */
const isNetId = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 0xffff;
let netIdQueue: Promise<unknown> = Promise.resolve();

/**
 * A33: Netz-ID eines Gateways. Mit net_key aus dem Hauptschlüssel (nie gespeichert), sonst lora_gateway.net_id –
 * fehlt sie (Gateway vor 0.20 angelegt), würfelt die App sie einmal und speichert sie offen in der Gerätedatei.
 * Nacheinander (Warteschlange), damit zwei gleichzeitige Builds nicht zwei verschiedene Netz-IDs anlegen.
 */
export async function loraGatewayNetId(gw: DeviceDef, bad: (m: string) => UserError, pending: Record<string, string> = {}): Promise<number> {
  const g = gw.sketchyard!.lora_gateway!;
  if (g.net_key !== undefined && g.net_key !== null) return loraNetId(await loraKey(g.net_key, (m) => bad(`${tr('network key of {name}', { name: gw.name })}: ${m}`), pending));
  if (isNetId(g.net_id)) return g.net_id;
  const run = netIdQueue.then(async () => {
    const cur = await loadDevice(gw.name).catch(() => undefined);
    const have = cur?.sketchyard?.lora_gateway?.net_id;
    if (isNetId(have)) return have;
    if (!cur?.sketchyard?.lora_gateway) throw bad(tr('gateway “{gw}” has no network ID yet – save its blocks once', { gw: gw.name }));
    const n = await loraFreshNetId(gw.name);
    await patchDevice(gw.name, (doc) => doc.setIn(['sketchyard', 'lora_gateway', 'net_id'], n));
    return n;
  });
  netIdQueue = run.catch(() => undefined);
  return run;
}

/** A33: Netz-ID eines Gateways ab 0.20.0 nur lesen (Anzeige, Prüfung) – nichts anlegen; unbekannt/älter → undefined. */
export async function loraGatewayNetIdKnown(gw: DeviceDef, pending: Record<string, string> = {}): Promise<number | undefined> {
  const g = gw.sketchyard?.lora_gateway;
  if (!g || compareVersions(String(gw.sketchyard!.version ?? (await bundledVersion())), LORA_V2_MIN_LIB) < 0) return undefined;
  if (g.net_key === undefined || g.net_key === null) return isNetId(g.net_id) ? g.net_id : undefined;
  return loraGatewayNetId(gw, (m) => new UserError(m), pending).catch(() => undefined);
}

/**
 * A33: neue Netz-ID für ein Gateway ohne Hauptschlüssel – zufällig, aber keine, die ein anderes Gateway dieser App
 * schon hat (gespeicherte net_id oder aus dem Hauptschlüssel). Alle Gateways zählen, auch ältere: sie steigen später um.
 */
export async function loraFreshNetId(gwName: string): Promise<number> {
  const used = new Set<number>();
  for (const e of await listDevices()) {
    const g = e.def?.sketchyard?.lora_gateway;
    if (!g || objectId(e.def!.name) === objectId(gwName)) continue;
    if (isNetId(g.net_id)) used.add(g.net_id);
    if (g.net_key !== undefined && g.net_key !== null) {
      const n = await loraKey(g.net_key, (m) => new UserError(m)).then(loraNetId, () => undefined);
      if (n !== undefined) used.add(n);
    }
  }
  if (used.size >= 0xffff) throw new UserError(tr('no free LoRa network ID left'));
  for (;;) {
    const n = crypto.randomInt(1, 0x10000);
    if (!used.has(n)) return n;
  }
}

/**
 * A33 (Befund Sicherheitsreview): die Kurz-ID fnv16 muss über ALLE Gateways mit derselben Netz-ID eindeutig sein
 * (gleicher Master oder gleiche net_id) – sonst gleiche devId2 auf demselben Funknetz. all = App-Stand mit dem
 * neuen Stand des geprüften Geräts/Gateways; netId = Netz-ID von gw. Dasselbe Gerät in zwei Listen ist kein
 * Konflikt (gleiche objectId). Sperrt, warnt nicht. Gateways vor 0.20.0 und ohne bekannte Netz-ID zählen nicht.
 */
export async function loraNetGroupCheck(gw: DeviceDef, netId: number, all: DeviceEntry[], bad: (m: string) => UserError, pending: Record<string, string> = {}) {
  const gid = objectId(gw.name);
  const group: DeviceDef[] = [gw];
  for (const e of all) {
    const d = e.def;
    if (!d?.sketchyard?.lora_gateway || objectId(d.name) === gid) continue;
    if ((await loraGatewayNetIdKnown(d, pending)) === netId) group.push(d);
  }
  if (group.length < 2) return;
  const seen = new Map<number, { id: string; name: string; gw: string }>();
  const short = (n: number) => n.toString(16).padStart(4, '0');
  for (const g of group) {
    const ms = [{ name: g.name, id: objectId(g.name), fnv16: loraFnv16(objectId(g.name)) }, ...loraNetMembers(g, all)];
    for (const m of ms) {
      const o = seen.get(m.fnv16);
      if (o && o.id !== m.id)
        throw bad(tr('“{b}” has the same short ID {id} as “{a}” (gateway “{ga}”), and the gateways “{ga}” and “{gb}” have the same network ID – choose another name', { a: o.name, b: m.name, id: short(m.fnv16), ga: o.gw, gb: g.name }));
      if (!o) seen.set(m.fnv16, { id: m.id, name: m.name, gw: g.name });
    }
  }
}

/**
 * A33: Netz-ID eines Listengeräts – die des Gateways, in dessen Liste es steht. In keiner Liste: 0 (Hinweis beim
 * Bau). Prüft dabei das Netz des Gateways mit dem neuen Stand dieses Geräts (Kurz-ID, Version des Gateways).
 */
async function loraListNetId(def: DeviceDef, ver: string, bad: (m: string) => UserError): Promise<number> {
  const all = await listDevices();
  const id = objectId(def.name);
  const others = all.filter((e) => !(e.def && objectId(e.def.name) === id));
  const gws = others.map((e) => e.def).filter((d): d is DeviceDef => !!d?.sketchyard?.lora_gateway?.devices?.some((x) => objectId(String(x?.name ?? '')) === id));
  const nets = new Map<number, string>();
  for (const gw of gws) {
    await loraNeedV2Gateway(gw, ver, bad);
    const now = [...others, { file: '', yaml: '', def }];
    loraNetCheck(gw, now, bad, true);
    const n = await loraGatewayNetId(gw, bad);
    await loraNetGroupCheck(gw, n, now, bad);
    nets.set(n, gw.name);
  }
  if (nets.size > 1) throw bad(tr('the device is in the lists of the gateways {list} – they have different network IDs, keep it in one list only', { list: [...nets.values()].map((n) => tr('“{name}”', { name: n })).join(', ') }));
  return [...nets.keys()][0] ?? 0;
}

/** Höchstens n UTF-8-Bytes, nie mitten in einem Zeichen abgeschnitten. */
function utf8Cut(s: string, n: number): string {
  let out = '';
  for (const ch of s) {
    if (Buffer.byteLength(out + ch, 'utf8') > n) break;
    out += ch;
  }
  return out;
}

/** Mitglieder eines LoRa-Netzes: Listen-Geräte des Gateways und Geräte mit lora.network: <gateway>. */
export function loraNetMembers(gw: DeviceDef, all: DeviceEntry[], netId?: number) {
  const gid = objectId(gw.name);
  const list = (gw.sketchyard?.lora_gateway?.devices ?? []).map((d) => ({ name: String(d.name), id: objectId(String(d.name)), kind: 'list' as const }));
  const net = all
    .filter((e) => e.def?.sketchyard?.lora?.network !== undefined && e.def.sketchyard.lora.network !== null && objectId(String(e.def.sketchyard.lora.network)) === gid)
    .map((e) => ({ name: e.def!.name, id: objectId(e.def!.name), kind: 'net' as const }));
  // A33: fnv16 = Kurz-ID im Protokoll 2; devId2 nur, wenn die Netz-ID bekannt ist
  return [...list, ...net].map((m) => ({ ...m, devId: loraDevId(m.id), fnv16: loraFnv16(m.id), ...(netId !== undefined ? { devId2: loraDevId2(netId, m.id) } : {}) }));
}

/**
 * Regeln eines LoRa-Netzes (Speichern und Bauen, Gateway und Gerät gleich): ein Gerät steht entweder in der
 * Liste oder hat network:, nie beides; keine zwei Geräte mit derselben devId (FNV-1a) – sonst wäre der
 * Rahmen nicht eindeutig. Fehlertexte nennen Namen und devId, nie Schlüssel.
 * A33 (v2 = Gateway ab 0.20.0): auch die Kurz-ID fnv16 darf im Netz (Liste + network: + Gateway) nur einmal
 * vorkommen – devId2 = Netz-ID ‖ fnv16, gleiche Kurz-ID hieße gleiche Funk-ID. Sperrt, warnt nicht.
 */
export function loraNetCheck(gw: DeviceDef, all: DeviceEntry[], bad: (m: string) => UserError, v2 = false) {
  const ms = loraNetMembers(gw, all);
  const short = (n: number) => n.toString(16).padStart(4, '0');
  for (const [i, a] of ms.entries())
    for (const b of ms.slice(i + 1)) {
      if (a.id === b.id && a.kind !== b.kind) throw bad(tr('“{name}” is in the device list of gateway “{gw}” and has network: – either own key (list) or derived key (network), not both', { name: b.name, gw: gw.name }));
      if (a.id !== b.id && a.devId === b.devId) throw bad(tr('“{a}” and “{b}” get the same radio ID {id} – rename one of the two devices', { a: a.name, b: b.name, id: devIdHex(a.devId) }));
      if (v2 && a.id !== b.id && a.fnv16 === b.fnv16) throw bad(tr('“{b}” has the same short ID {id} as “{a}” – choose another name', { a: a.name, b: b.name, id: short(a.fnv16) }));
    }
  const gid = objectId(gw.name);
  if (ms.some((m) => m.id !== gid && m.devId === loraDevId(gid))) throw bad(tr('a device has the same radio ID as the gateway “{gw}” – rename it', { gw: gw.name }));
  const g16 = v2 ? ms.find((m) => m.id !== gid && m.fnv16 === loraFnv16(gid)) : undefined;
  if (g16) throw bad(tr('“{b}” has the same short ID {id} as “{a}” – choose another name', { a: gw.name, b: g16.name, id: short(g16.fnv16) }));
}

/**
 * A31: alle abgeleiteten Geräteschlüssel dieser Instanz – für die Export-Prüfung (Paket-ZIP) und die
 * Schwärzung in Logs. Name = „<Secret des Hauptschlüssels> → <Gerät>“, nie der Wert.
 */
export async function derivedLoraKeys(): Promise<[string, string][]> {
  const all = await listDevices();
  const secrets = await loadSecrets();
  const out: [string, string][] = [];
  for (const e of all) {
    const n = e.def?.sketchyard?.lora?.network;
    if (n === undefined || n === null) continue;
    const nk = all.find((x) => x.def && objectId(x.def.name) === objectId(String(n)))?.def?.sketchyard?.lora_gateway?.net_key;
    if (!(nk instanceof Secret)) continue;
    const m = String(secrets[nk.name] ?? '');
    if (!/^[0-9a-fA-F]{32}$/.test(m)) continue;
    const id = objectId(e.def!.name);
    const k = loraKdf(m.toLowerCase(), loraDevId(id));
    addRedaction(k);
    out.push([`${nk.name} → ${e.def!.name}`, k]);
    // A33: Schlüssel für Protokoll 2 ebenso (je nach Bibliotheksversion ist der eine oder der andere im Gerät)
    const k2 = loraKdf2(m.toLowerCase(), loraDevId2(loraNetId(m), id));
    addRedaction(k2);
    out.push([`${nk.name} → ${e.def!.name} (v2)`, k2]);
  }
  return out;
}

/** Gateway eines Geräts mit lora.network: prüfen, Hauptschlüssel holen (nur für die Ableitung, nie ins Gerät). */
async function loraNetOf(def: DeviceDef, gwName: string, bad: (m: string) => UserError, devV2 = false) {
  const all = await listDevices();
  const gw = all.find((e) => e.def && objectId(e.def.name) === objectId(gwName))?.def;
  if (!gw) throw bad(tr('network: gateway “{name}” does not exist in this app', { name: gwName }));
  if (objectId(gw.name) === objectId(def.name)) throw bad(tr('network: a device cannot be its own gateway'));
  const g = gw.sketchyard?.lora_gateway;
  if (!g) throw bad(tr('network: “{name}” is not a LoRa gateway (block lora_gateway)', { name: gw.name }));
  if (g.net_key === undefined || g.net_key === null) throw bad(tr('network: gateway “{name}” has no network key – switch on “derived keys” at the gateway', { name: gw.name }));
  const master = await loraKey(g.net_key, (m) => bad(`${tr('network key of {name}', { name: gw.name })}: ${m}`));
  // dieses Gerät mit dem neuen Stand prüfen (beim Speichern steht es noch alt in der Liste)
  const others = all.filter((e) => !(e.def && objectId(e.def.name) === objectId(def.name)));
  // A33: Kurz-ID prüfen, sobald Gerät oder Gateway Protokoll 2 können (spätestens nach dem Umstieg zählt sie)
  const v2 = devV2 || compareVersions(String(gw.sketchyard?.version ?? (await bundledVersion())), LORA_V2_MIN_LIB) >= 0;
  const now = [...others, { file: '', yaml: '', def }];
  loraNetCheck(gw, now, bad, v2);
  // A33: Kurz-ID auch über die anderen Gateways mit derselben Netz-ID (gleicher Master)
  if (v2 && compareVersions(String(gw.sketchyard?.version ?? (await bundledVersion())), LORA_V2_MIN_LIB) >= 0) await loraNetGroupCheck(gw, loraNetId(master.toLowerCase()), now, bad);
  return { gw, g, master: master.toLowerCase() };
}

/** Schlüssel eines Funkgeräts aus secrets.yaml (32 Hex). Fehlertexte nennen nie den Wert. */
async function loraKey(k: unknown, bad: (m: string) => UserError, pending: Record<string, string> = {}): Promise<string> {
  if (!(k instanceof Secret)) throw bad(tr('give the key as !secret (e.g. key: !secret lora_key_tracker), never as plain text in the device file'));
  const secrets = { ...(await loadSecrets()), ...pending };
  if (!(k.name in secrets)) throw bad(tr('Secret “{name}” missing in secrets.yaml', { name: k.name }));
  const key = String(secrets[k.name]);
  if (!/^[0-9a-fA-F]{32}$/.test(key)) throw bad(tr('the key must have exactly 32 hex digits (16 bytes), one key per device'));
  return key;
}

/** Funkwerte (lora und lora_gateway gleich): nur innerhalb eines EU868-Teilbands. */
function loraRadio(lo: Omit<NonNullable<Blocks['lora']>, 'key'>, bad: (m: string) => UserError): Record<string, unknown> {
  const num = (v: unknown, def: number) => (v === undefined || v === null ? def : Number(v));
  const mhz = num(lo.frequency, 869.525);
  const khz = num(lo.bandwidth, 125);
  if (!LORA_BW.includes(khz)) throw bad(tr('bandwidth in kHz: {list}', { list: LORA_BW.join(', ') }));
  const fHz = Math.round(mhz * 1e6);
  const bwHz = Math.round(khz * 1000);
  const band = Number.isFinite(fHz) ? eu868Band(fHz, bwHz) : null;
  if (!band) throw bad(tr('{f} MHz with {bw} kHz is not completely inside an EU868 sub-band (e.g. 869.525 MHz with 125 kHz) – the device does not send outside the EU868 rules', { f: mhz, bw: khz }));
  const sf = num(lo.spreading_factor, 7);
  if (!Number.isInteger(sf) || sf < 7 || sf > 12) throw bad(tr('spreading_factor 7 to 12'));
  const crRaw = lo.coding_rate ?? '4/6';
  const cr = typeof crRaw === 'string' ? Number(/^4\/([5-8])$/.exec(crRaw.trim())?.[1]) : Number(crRaw);
  if (!(cr >= 5 && cr <= 8) || !Number.isInteger(cr)) throw bad(tr('coding_rate 4/5, 4/6, 4/7 or 4/8'));
  const sync = num(lo.sync_word, 0x12);
  if (!Number.isInteger(sync) || sync < 0 || sync > 255) throw bad(tr('sync_word one byte (0x12 = private, like ESPHome 0x14 0x24)'));
  const tcxo = num(lo.tcxo, 1.8);
  if (!LORA_TCXO.includes(tcxo)) throw bad(tr('tcxo in volts: {list} (0 = crystal without TCXO)', { list: LORA_TCXO.join(', ') }));
  const dbm = num(lo.power, Math.min(22, band.maxDbm));
  if (!Number.isInteger(dbm) || dbm < -9 || dbm > 22) throw bad(tr('power in dBm -9 to 22 (SX1262)'));
  if (dbm > band.maxDbm) throw bad(tr('power {p} dBm is more than this sub-band allows ({max} dBm)', { p: dbm, max: band.maxDbm }));
  const out: Record<string, unknown> = {};
  out.SY_LORA_FREQ_HZ = fHz;
  out.SY_LORA_BW_HZ = bwHz;
  out.SY_LORA_SF = sf;
  out.SY_LORA_CR = cr;
  out.SY_LORA_SYNC = sync;
  out.SY_LORA_TCXO_MV = Math.round(tcxo * 1000);
  out.SY_LORA_DBM = dbm;
  for (const k of LORA_PINS) {
    const p = lo.pins?.[k];
    if (p === undefined || p === null) continue;
    if (!Number.isInteger(p) || p < 0 || p > 48) throw bad(tr('pins.{k}: GPIO number', { k }));
    out[`SY_LORA_${k.toUpperCase()}`] = p;
  }
  return out;
}

/** Höchstens so viele Funkgeräte je Gateway (Speicher: je Gerät ein Puffer für HA-Discovery). */
export const LORA_GW_MAX = 16;

/**
 * A31: Geräteplätze je Chip aus der gebündelten Lib (loragw_radio.h), nicht doppelt gepflegt.
 * Zeilen `#define SY_LORA_GW_SLOTS_MAX <n>  // ESP32-S3, ESP32-C3` → { esp32s3: n, esp32c3: n },
 * ebenso die Lernplätze mit Netzschlüssel aus `#define SY_LORA_GW_DYN_DEFAULT <n>  // <Chips>`.
 */
export async function loraGwSlots(): Promise<{ slots: Record<string, number>; dyn: Record<string, number> }> {
  const src = await fsp.readFile(path.join(BUNDLED_DIR, 'src', 'sy', 'loragw_radio.h'), 'utf8');
  const perChip = (name: string) => {
    const r: Record<string, number> = {};
    for (const m of src.matchAll(new RegExp(`^\\s*#define\\s+${name}\\s+(\\d+)\\s*//\\s*(.+)$`, 'gm')))
      for (const c of m[2].split(',')) r[c.trim().toLowerCase().replace(/-/g, '')] = Number(m[1]);
    if (!Object.keys(r).length) throw new Error(`loragw_radio.h: ${name} not found`);
    return r;
  };
  return { slots: perChip('SY_LORA_GW_SLOTS_MAX'), dyn: perChip('SY_LORA_GW_DYN_DEFAULT') };
}

/** Höchstzahl Listengeräte für diesen Chip (build.mcu); null = Chip unbekannt (dann prüft nur die Lib beim Kompilieren). */
export async function loraGwListMax(chip: string | undefined, netKey: boolean): Promise<{ max: number; slots: number; dyn: number } | null> {
  const { slots, dyn } = await loraGwSlots();
  const c = chip?.toLowerCase();
  const s = c ? slots[c] : undefined;
  if (s === undefined) return null;
  const d = netKey ? (dyn[c!] ?? 0) : 0;
  return { max: Math.min(LORA_GW_MAX, s - d), slots: s, dyn: d };
}
const RADIO_SAME = ['SY_LORA_FREQ_HZ', 'SY_LORA_BW_HZ', 'SY_LORA_SF', 'SY_LORA_CR', 'SY_LORA_SYNC'];

/**
 * Baustein lora_gateway prüfen und die SY_LORA_*-Werte liefern. Je Funkgerät: Topic-Name, Schlüssel und
 * HA-Kennung (aus der Gerätedatei in der App, sonst Standard). Fehlertexte nennen nie einen Schlüsselwert.
 */
export async function loraGatewayDefines(def: DeviceDef, pending: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const b = def.sketchyard!;
  const g = b.lora_gateway!;
  const bad = (msg: string) => new UserError(`${tr('Block lora_gateway')}: ${msg}`);
  const ver = String(b.version ?? (await bundledVersion()));
  if (compareVersions(ver, LORA_MIN_LIB) < 0) throw bad(tr('needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: LORA_MIN_LIB, cur: ver }));
  if (!/^esp32:esp32:/.test(def.board.fqbn)) throw bad(tr('only ESP32 boards (SX1262 radio, e.g. Heltec Wireless Tracker)'));
  if (b.lora) throw bad(tr('a device is either a LoRa device (block lora) or a gateway, not both'));
  if (!b.network) throw bad(tr('needs the block network (the gateway brings the values to the broker)'));
  if (!b.ha) throw bad(tr('needs the block ha (radio devices appear in Home Assistant through the gateway)'));
  const devs = g.devices ?? [];
  if (devs.length > LORA_GW_MAX) throw bad(tr('at most {n} radio devices per gateway', { n: LORA_GW_MAX }));
  const radio = loraRadio(g, bad);
  const all = await listDevices();
  const out: Record<string, unknown> = { SY_LORA_GW: 1, SY_LORA_GW_N: devs.length, ...radio };
  if (g.cmd_valid_min !== undefined && g.cmd_valid_min !== null) {
    const p = Number(g.cmd_valid_min);
    if (compareVersions(ver, LORA_POLL_MIN_LIB) < 0) throw bad(tr('{k} needs the device library {v} or newer (this device: {cur})', { k: 'cmd_valid_min', v: LORA_POLL_MIN_LIB, cur: ver }));
    if (!Number.isInteger(p) || p < 0 || p > 10080) throw bad(tr('{k}: whole number {min} to {max}', { k: 'cmd_valid_min', min: 0, max: 10080 }));
    out.SY_LORA_GW_CMD_TTL_S = p * 60;
  }
  const ids = new Set<string>([objectId(def.name)]);
  const keys = new Set<string>();
  if (g.net_key !== undefined && g.net_key !== null) {
    // A31: Hauptschlüssel nur aufs Gateway; Geräte mit network: <gateway> leiten ihren Schlüssel daraus ab
    if (compareVersions(ver, LORA_KDF_MIN_LIB) < 0) throw bad(tr('network key (derived keys) needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { v: LORA_KDF_MIN_LIB, cur: ver }));
    const master = (await loraKey(g.net_key, (m) => bad(`${tr('network key')}: ${m}`), pending)).toLowerCase();
    keys.add(master);
    out.SY_LORA_GW_NETKEY = master;
    if (g.clear_blocks) throw bad(tr('“clear block list” is only for gateways without network key – with it, unblock the devices in the app'));
  } else if (g.clear_blocks) out.SY_LORA_GW_CLEAR_BLOCKS = 1;
  // A31: Speicher des Chips – Listengeräte + Lernplätze (Werte aus der Lib, siehe loraGwSlots)
  const net = out.SY_LORA_GW_NETKEY !== undefined;
  const lim = await loraGwListMax(await boardChip(def).catch(() => undefined), net);
  if (lim && devs.length > lim.max)
    throw bad(net
      ? tr('{n} devices in the list are too many for this board: with network key it holds at most {max} (plus {dyn} learn slots). Switch devices to “derived from gateway” (network:) – they need no list entry.', { n: devs.length, max: lim.max, dyn: lim.dyn })
      : tr('{n} devices in the list are too many for this board: at most {max}.', { n: devs.length, max: lim.max }));
  // gespeicherten Stand des Gateways durch diesen ersetzen (beim Speichern ist die Datei noch alt)
  const others = all.filter((e) => !(e.def && objectId(e.def.name) === objectId(def.name)));
  const v2 = compareVersions(ver, LORA_V2_MIN_LIB) >= 0;
  if (!v2)
    // A33: ein älteres Gateway versteht Geräte mit Protokoll 2 nicht
    for (const m of loraNetMembers(def, others)) {
      const md = others.find((e) => e.def && objectId(e.def.name) === m.id)?.def;
      const mv = md?.sketchyard?.lora ? String(md.sketchyard.version ?? (await bundledVersion())) : undefined;
      if (mv && compareVersions(mv, LORA_V2_MIN_LIB) >= 0)
        throw bad(tr('“{name}” has the device library {cur} (LoRa protocol 2) – the gateway needs {v} or newer (this gateway: {gv}); update the gateway first', { name: m.name, cur: mv, v: LORA_V2_MIN_LIB, gv: ver }));
    }
  loraNetCheck(def, others, bad, v2);
  // A33: ohne Hauptschlüssel kennt das Gateway seine Netz-ID nur aus dem Build (mit Hauptschlüssel rechnet es sie selbst)
  if (v2) {
    const netId = net ? loraNetId(String(out.SY_LORA_GW_NETKEY)) : await loraGatewayNetId(def, bad, pending);
    if (!net) out.SY_LORA_GW_NET_ID = netId;
    // A33: Kurz-ID auch über die anderen Gateways mit derselben Netz-ID
    await loraNetGroupCheck(def, netId, [...others, { file: '', yaml: '', def }], bad, pending);
  }
  for (const [i, d] of devs.entries()) {
    const id = objectId(String(d.name));
    if (ids.has(id)) throw bad(id === objectId(def.name) ? tr('the gateway cannot be in its own device list') : tr('device “{name}” twice in the list', { name: String(d.name) }));
    ids.add(id);
    const app = all.find((e) => e.def && objectId(e.def.name) === id)?.def;
    const lo = app?.sketchyard?.lora;
    const dbad = (msg: string) => bad(`${d.name}: ${msg}`);
    if (app && !lo) throw dbad(tr('this device has no block lora – switch it on there or remove the device from the list'));
    if (lo?.network !== undefined && lo?.network !== null) throw dbad(tr('this device uses network: (derived key) – remove it from the list'));
    const k = d.key ?? lo?.key;
    if (k === undefined || k === null) throw dbad(tr('key missing (key: !secret …, the same as at the device)'));
    const key = (await loraKey(k, dbad)).toLowerCase();
    if (keys.has(key)) throw dbad(tr('the same key as another device – each device needs its own key'));
    keys.add(key);
    if (lo) {
      // gleiche Funkwerte wie das Gerät, sonst hört das Gateway nichts
      const r = (() => {
        try {
          return loraRadio(lo, dbad);
        } catch {
          return null;
        }
      })();
      if (r && RADIO_SAME.some((x) => r[x] !== radio[x])) throw dbad(tr('frequency, bandwidth, spreading_factor, coding_rate and sync_word must be the same at the gateway and the device'));
    }
    out[`SY_LORA_GW_NAME_${i}`] = id;
    out[`SY_LORA_GW_KEY_${i}`] = key;
    out[`SY_LORA_GW_HA_${i}`] = app ? haDeviceId(app) : '';
    // Gerätename in HA = SKETCHYARD_DEVICE des Funkgeräts (Diagnose-Discovery des Gateways)
    out[`SY_LORA_GW_LABEL_${i}`] = app ? app.name : String(d.name);
  }
  return out;
}
