// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import { esp8266OtaText, esp8266OtaTooBig, firmwareDir, fqbnFull, listFirmware, stage, type FirmwareMeta } from './build.js';
import { cli } from './cli.js';
import { P } from './config.js';
import { devEvents, runtime, statusIp, type DevReport } from './devstate.js';
import { resolveHost } from './discovery.js';
import { espota, OtaAuthError } from './espota.js';
import { ESPHOME_PORT, esphomeOta, waitAfterEsphome, type EsphomeResult } from './esphomeota.js';
import { confirmInstalled, loginCandidates, otaWithFallback, setInstalled } from './otaauth.js';
import { HTTP_OTA_PORT, httpOta } from './httpota.js';
import { jobs, type Job } from './jobs.js';
import { ensureCoreDefs, prepareToolset } from './packages.js';
import { getState, installedOf, loadDevice, resolveSecrets, updateState, type DeviceDef } from './store.js';
import { ensureDir, UserError } from './util.js';
import { tr } from './i18n.js';
import { historyAfterFlash } from './history.js';

/**
 * Prüfungen vor dem Flash. Lehrgeld 2026-11-30: Build mit „no FS“ lief, danach ging kein OTA
 * mehr (arduino-pico braucht das Dateisystem für das Update) → USB nötig.
 */
export function preFlashChecks(def: DeviceDef, fw: FirmwareMeta, running?: number): string[] {
  const problems: string[] = [];
  if (fw.fqbn !== fqbnFull(def))
    problems.push(tr('Firmware was built with different board options ({built}) than set now ({now}). Please build again.', { built: fw.fqbn, now: fqbnFull(def) }));
  const [packager] = def.board.fqbn.split(':');
  if (packager === 'rp2040') {
    const flash = /(?:^|[:,])flash=(\d+)_(\d+)/.exec(fw.fqbn);
    if (!flash) problems.push(tr('arduino-pico: flash option missing in the firmware – without a file system the device can no longer do OTA afterwards.'));
    else if (Number(flash[2]) === 0)
      problems.push(tr('arduino-pico: flash option “{opt}” has no file system. With this firmware the device can no longer do OTA afterwards (USB only). Please choose an option with FS.', { opt: `${flash[1]}_0` }));
    // OTA legt die neue Firmware erst im Dateisystem ab → muss hineinpassen (Reserve für LittleFS)
    else if ((fw.binBytes ?? fw.flashBytes ?? 0) > Number(flash[2]) * 0.9)
      problems.push(
        tr('arduino-pico: firmware ({fw} KB) does not fit into the file system ({fs} KB). OTA stores it there temporarily – please choose a flash option with a larger FS.', { fw: Math.round((fw.binBytes ?? fw.flashBytes ?? 0) / 1024), fs: Math.round(Number(flash[2]) / 1024) }),
      );
  }
  if (def.board.fqbn.startsWith('esp32:')) {
    const ps = /(?:^|[:,])PartitionScheme=([^,]+)/.exec(fw.fqbn)?.[1] ?? '';
    if (/no_?ota|huge_app|rainmaker_\dMB_no_ota/i.test(ps))
      problems.push(tr('ESP32: partition scheme “{ps}” has no OTA area – flashing via USB only. Please choose a scheme with OTA.', { ps }));
  }
  if (esp8266OtaTooBig(fw, running)) problems.push(esp8266OtaText(fw));
  if (otaMethod(def) === 'http' && fw.flashMax && (fw.binBytes ?? 0) > fw.flashMax / 2)
    problems.push(
      tr('Firmware ({fw} KB) is larger than half the flash ({half} KB). ArduinoOTA stores it there temporarily – OTA not possible, USB only.', { fw: Math.round((fw.binBytes ?? 0) / 1024), half: Math.round(fw.flashMax / 2048) }),
    );
  return problems;
}

/** Größe der Firmware, die laut letztem Flash auf dem Gerät läuft (undefined = unbekannt). */
export function runningBytes(list: FirmwareMeta[], installedId: string | undefined): number | undefined {
  return installedId ? list.find((f) => f.id === installedId)?.binBytes : undefined;
}

/**
 * Wer flashen will: „ui“ = Oberfläche (Mensch), „mqtt“ = Home Assistant, „mcp“ = KI-Client (später).
 * Geschützte Geräte: nur aus der Oberfläche und nur mit eingetipptem Gerätenamen.
 */
export type FlashSource = 'ui' | 'mqtt' | 'mcp';
export interface FlashAuth {
  source: FlashSource;
  /** eingetippter Gerätename (Bestätigung für geschützte Geräte) */
  confirm?: string;
  /** nur intern: Flash aus dem laufenden Sammel-Update selbst (nie aus Anfragen übernehmen) */
  bulk?: boolean;
  /**
   * Nur Oberfläche: die gemeldete IP, die der Mensch in der Rückfrage bestätigt hat (ota.host leer).
   * Ohne sie gibt es keinen Ersatz – HA, KI und Sammel-Update brauchen ein festes ota.host.
   */
  expectHost?: string;
  /**
   * Nur Oberfläche (0.26.1): bisheriges OTA-Passwort, das auf dem Gerät noch gilt (Passwort geändert, bevor
   * Sketchyard es kannte). Wird nie angezeigt oder geloggt; leer = ignoriert.
   */
  oldPassword?: string;
  /**
   * Nur Oberfläche (1.2): Auf dem Gerät läuft noch ESPHome → über dessen OTA-Protokoll senden. oldPassword ist
   * dann das OTA-Passwort von ESPHome.
   */
  esphome?: boolean;
}

/** Umstieg von ESPHome per OTA: nur ESP32 (beim ESP8266 teilen Sketchyard und ESPHome den Flash anders auf). */
export const esphomePossible = (def: DeviceDef) => def.board.fqbn.startsWith('esp32:') && otaMethod(def) === 'espota';

/** M7: Geräte des laufenden Sammel-Updates. Undefined = kein Sammel-Update aktiv. */
let bulkDevices: Set<string> | undefined;
export function setBulkDevices(names?: string[]) {
  bulkDevices = names ? new Set(names) : undefined;
}

/**
 * Einzel-Flash während eines Sammel-Updates: Geräte aus dem Sammel-Update sind gesperrt, andere
 * warten, bis das Sammel-Update ganz fertig ist (jobs `after`) – nie mitten in die Erstgerät-Prüfung.
 */
function bulkAfter(device: string, auth: FlashAuth): Promise<unknown> | undefined {
  if (auth.bulk) return undefined;
  const bulk = jobs.jobs.find((j) => j.kind === 'update-all' && (j.state === 'queued' || j.state === 'running'));
  if (!bulk) return undefined;
  if (bulkDevices?.has(device)) throw new UserError(tr('“{name}” is in the running “Update all” – cancel it first', { name: device }));
  return jobs.wait(bulk);
}

export function checkProtection(def: DeviceDef, auth: FlashAuth) {
  if (!def.protected) return;
  if (auth.source !== 'ui')
    throw new UserError(auth.source === 'mqtt' ? tr('“{name}” is protected – flashing only in the Sketchyard interface after typing the device name (not from Home Assistant).', { name: def.name }) : tr('“{name}” is protected – flashing only in the Sketchyard interface after typing the device name (not via the AI interface).', { name: def.name }));
  if ((auth.confirm ?? '').trim() !== def.name) throw new UserError(tr('“{name}” is protected – type the device name exactly to flash.', { name: def.name }));
}

export type OtaMethod = 'espota' | 'http' | 'none';

/**
 * OTA-Weg je Gerät. „espota“: ArduinoOTA von ESP8266/ESP32/arduino-pico. „http“: ArduinoOTA-
 * Bibliothek von JAndrassy (z. B. Mega + W5100 mit Optiboot). AVR mit 32 KB (Nano/Uno): kein OTA.
 */
export function otaMethod(def: DeviceDef): OtaMethod {
  const m = def.ota?.method;
  if (m === 'none' || m === 'http') return m;
  const [packager, arch, board] = def.board.fqbn.split(':');
  if (arch === 'avr' || arch === 'megaavr') {
    if ((packager === 'arduino' && /^(mega|megaADK)$/.test(board)) || /^(MegaCore|MightyCore)$/i.test(packager)) return 'http';
    return 'none';
  }
  return 'espota';
}

export function otaPossible(def: DeviceDef): boolean {
  return otaMethod(def) !== 'none';
}

/** Schlafende Geräte: kein Ersatz aus dem Status (avail bleibt ohne Last Will gehalten „online“). */
function sleepDevice(def: DeviceDef, name: string): boolean {
  return !!def.sketchyard?.sleep || runtime.get(name)?.report?.wake !== undefined;
}

/** Ersatzadresse, die die Oberfläche anbieten darf: ota.host leer, kein Schlafgerät, gemeldete IP gültig. */
export function stateHost(def: DeviceDef, name: string): string | undefined {
  if (def.ota?.host?.trim() || sleepDevice(def, name)) return undefined;
  return statusIp(name);
}

/**
 * OTA-Ziel: ota.host hat immer Vorrang. Leer → die gemeldete IP, aber nur, wenn die Oberfläche genau diese
 * IP bestätigt mitschickt (expectHost). Sonst kein Ziel – wer auf dev/state schreiben kann, darf Firmware
 * (mit Passwörtern) nicht an eine beliebige IP umlenken.
 */
export function otaTarget(def: DeviceDef, name: string, expectHost?: string): { host: string; from: 'def' | 'state' } | undefined {
  const h = def.ota?.host?.trim();
  if (h) return { host: h, from: 'def' };
  const want = expectHost?.trim();
  if (!want) return undefined;
  return stateHost(def, name) === want ? { host: want, from: 'state' } : undefined;
}

/** Fehler „kein Ziel“: je nach Aufrufer mit passendem Hinweis. */
export function noTargetError(def: DeviceDef, name: string, auth: FlashAuth): UserError {
  const want = auth.expectHost?.trim();
  if (want && !def.ota?.host?.trim()) {
    const now = stateHost(def, name);
    return new UserError(now ? tr('The device now reports {now} instead of the confirmed {ip} – nothing flashed. Please check and start again.', { now, ip: want }) : tr('The device no longer reports the confirmed address {ip} – nothing flashed.', { ip: want }));
  }
  // HA, KI, Sammel-Update: nie Ersatz aus dem Status, auch wenn eine IP gemeldet ist
  if (auth.source !== 'ui' || auth.bulk) return new UserError(tr('Address missing: enter it in the Sketchyard app (OTA address) or flash from the app.'));
  // Oberfläche: Grund passend nennen – nie „meldet keine IP“, wenn sie nur nicht bestätigt/nicht nutzbar ist
  let why: string;
  if (stateHost(def, name)) why = tr('Address not confirmed – flash from the app (the question shows the reported address).');
  else if (sleepDevice(def, name)) why = tr('Devices with the block sleep need a fixed address – the address they report is not used.');
  else if (runtime.get(name)?.report?.ip) why = tr('The device has reported no current address (offline, or no status since it reconnected).');
  else why = tr('The device reports no IP via MQTT either.');
  return new UserError(`${tr('ota: host missing in the device definition')}\n${why}`);
}

export interface SerialPort {
  address: string;
  label: string;
  board?: string;
  vidpid?: string;
  chip?: string;
}

// Häufige USB-Seriell-Chips (Hersteller-ID), damit man das richtige Board erkennt
const USB_VENDORS: Record<string, string> = {
  '1A86': 'CH340/CH9102 (WCH)',
  '303A': 'Espressif USB',
  '2E8A': 'Raspberry Pi (RP2040/RP2350)',
  '10C4': 'CP210x (Silicon Labs)',
  '0403': 'FTDI',
  '2341': 'Arduino',
  '2A03': 'Arduino',
  '1B4F': 'SparkFun',
  '239A': 'Adafruit',
};

/** Serielle Schnittstellen am Rechner, auf dem Sketchyard läuft. */
export async function listSerialPorts(): Promise<SerialPort[]> {
  const r = await cli(['board', 'list', '--format', 'json']);
  if (r.code !== 0) throw new Error(r.err || r.out);
  const j = JSON.parse(r.out || '{}') as {
    detected_ports?: { port: { address: string; label?: string; protocol: string; properties?: Record<string, string> }; matching_boards?: { name: string }[] }[];
  };
  return (j.detected_ports ?? [])
    .filter((p) => p.port.protocol === 'serial')
    .map((p) => ({
      address: p.port.address,
      label: p.port.label ?? p.port.address,
      board: p.matching_boards?.[0]?.name,
      vidpid: p.port.properties?.vid ? `${p.port.properties.vid}:${p.port.properties.pid}` : undefined,
      chip: p.port.properties?.vid ? (USB_VENDORS[p.port.properties.vid.replace(/^0x/i, '').toUpperCase()] ?? 'USB') : undefined,
    }))
    .sort((a, b) => Number(!a.vidpid) - Number(!b.vidpid) || a.address.localeCompare(b.address, undefined, { numeric: true }));
}

/** Fehler im Upload-Text, auch wenn das Werkzeug mit 0 endet (esp8266 upload.py). */
export function usbFlashFailed(text: string): boolean {
  return /A fatal esptool\.py error occurred|Failed to connect to ESP/i.test(text);
}

/**
 * Per USB flashen (lokal): arduino-cli upload mit dem Profil des Geräts und der gespeicherten
 * Firmware. Gilt für alle Boards gleich (esptool, avrdude, picotool … kommen aus dem Core).
 */
export function startUsbFlash(device: string, port: string, fwId: string | undefined, auth: FlashAuth): Job {
  return jobs.start('flash', tr('USB flash {device}', { device }), { device, lock: ['cli', `flash:${device}`], after: bulkAfter(device, auth) }, async (ctx) => {
    if (!/^[\w./:\\-]+$/.test(port)) throw new UserError(tr('Invalid port'));
    const def = await loadDevice(device);
    checkProtection(def, auth);
    const list = await listFirmware(device);
    const fw = fwId ? list.find((f) => f.id === fwId) : list[0];
    if (!fw) throw new UserError(tr('No firmware available – build first'));
    if (fw.fqbn !== fqbnFull(def)) throw new UserError(tr('Firmware was built with different board options ({built}). Please build again.', { built: fw.fqbn }));
    await ensureCoreDefs(def.board.core, ctx);
    await prepareToolset(def, ctx);
    const { sketch } = await stage(def, ctx);
    // arduino-cli erwartet <sketch>.ino.<ext> im Eingabeordner
    const input = path.join(P.builds, device, 'upload');
    await fsp.rm(input, { recursive: true, force: true });
    await ensureDir(input);
    for (const f of fw.files) await fsp.copyFile(path.join(firmwareDir(device), fw.id, f), path.join(input, f.replace(/^firmware/, `${def.project}.ino`)));
    ctx.log(`Firmware ${fw.id}${fw.version ? ` (Version ${fw.version})` : ''} → ${port}`);
    await updateState(device, (s) => { s.usbPort = port; });
    const r = await cli(['upload', '--profile', 'sketchyard', '-p', port, '--input-dir', input, sketch], {
      onLine: (line) => {
        const pct = /(\d+(?:\.\d+)?) ?%/.exec(line);
        if (pct) ctx.progress(Number(pct[1]), 100, tr('Transferring'));
        ctx.log(line);
      },
    });
    // esp8266-Core: upload.py fängt esptool-Fehler ab und endet trotzdem mit 0 → Meldung selbst erkennen
    if (r.code !== 0 || usbFlashFailed(r.out + r.err)) {
      await updateState(device, (s) => { s.installed = installedOf(s); s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: false }; });
      throw new Error(tr('USB flash failed (see log)'));
    }
    await updateState(device, (s) => { s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: true }; s.installed = { id: fw.id, version: fw.version, at: Date.now() }; });
    // USB braucht kein Passwort: ab jetzt gilt das Passwort dieser Firmware (0.26.1)
    await confirmInstalled(device, fw.id);
    ctx.log(tr('Flash successful'));
    await historyAfterFlash(device, fw, ctx.log);
    return { firmware: fw.id };
  });
}

/** Vorab-Prüfung für Aufrufer (API), damit der Fehler direkt kommt statt als fehlgeschlagene Aufgabe. */
export async function assertFlashAllowed(device: string, auth: FlashAuth) {
  checkProtection(await loadDevice(device), auth);
}

export function startFlash(device: string, fwId: string | undefined, auth: FlashAuth): Job {
  // „ota“: OTA-Übertragungen nie parallel (M7), auch nicht zwischen verschiedenen Geräten
  return jobs.start('flash', `Flash ${device}`, { device, lock: [`flash:${device}`, 'ota'], after: bulkAfter(device, auth) }, async (ctx) => {
    const def = await resolveSecrets(await loadDevice(device));
    checkProtection(def, auth);
    const ota = def.ota ?? {};
    if (!otaPossible(def)) throw new UserError(tr('This device has no OTA – flash via USB only'));
    const noHost = () => noTargetError(def, device, auth);
    const list = await listFirmware(device);
    const fw = fwId ? list.find((f) => f.id === fwId) : list[0];
    if (!fw) throw new UserError(tr('No firmware available – build first'));
    const installedId = installedOf((await getState())[device])?.id;
    const problems = preFlashChecks(def, fw, runningBytes(list, installedId));
    if (problems.length) throw new UserError(problems.join('\n'));
    const esphome = auth.source === 'ui' && auth.esphome === true;
    if (esphome && !esphomePossible(def)) throw new UserError(tr('Switching from ESPHome over the air only works with the ESP32 – install via USB cable once'));
    // ota.port gilt für die neue Firmware, ESPHome hat seinen eigenen
    const port = esphome ? ESPHOME_PORT : (ota.port ?? defaultOtaPort(def));
    // Baustein sleep: Gerät erst wach halten (Merker über MQTT), der Merker wird danach immer gelöscht.
    // Entscheidend ist die Firmware AUF dem Gerät, nicht die aktuelle Konfiguration (Umstellung auf/weg von sleep).
    const sleep = esphome ? undefined : otaSleep(list, installedId, runtime.get(device)?.report);
    // ohne Adresse und ohne gemeldete IP gleich abbrechen (schlafende Geräte melden die IP erst nach dem Aufwachen)
    // Schlafgeräte (laut Firmware auf dem Gerät): nie Ersatz aus dem Status, nur ota.host
    const expect = sleep ? undefined : auth.expectHost;
    if (sleep && !ota.host?.trim()) throw new UserError(`${tr('ota: host missing in the device definition')}\n${tr('Devices with the block sleep need a fixed address – the address they report is not used.')}`);
    if (!otaTarget(def, device, expect)) throw noHost();
    const stay = sleep ? await import('./mqtt.js') : undefined;
    let usedPw: string | undefined;
    let sentTo = '';
    try {
      if (stay && sleep) await waitAwake(device, sleep, stay.setStayAwake, ctx.log);
      const target = otaTarget(def, device, expect);
      if (!target) throw noHost();
      const host = target.host;
      if (target.from === 'state') ctx.log(tr('Address from status: {ip} (ota.host empty)', { ip: host }));
      const prev = (await getState())[device]?.lastFlash;
      const ip = await resolveHost(host);
      if (!ip) {
        // Gateway nach Update: bis zur Bestätigung auch per mDNS unsichtbar
        const hint = gatewayVerifyHint(def, prev);
        throw new UserError(tr('{host} cannot be resolved', { host }) + (hint ? `\n${hint}` : ''));
      }
      sentTo = ip;
      const data = await fsp.readFile(path.join(firmwareDir(device), fw.id, 'firmware.bin'));
      ctx.log(`Firmware ${fw.id}${fw.version ? ` (Version ${fw.version})` : ''} → ${host}${ip !== host ? ` (${ip})` : ''}:${port}`);
      const opts = {
        host: ip,
        port,
        data,
        log: (s: string) => ctx.log(s),
        onProgress: (s: number, t: number) => ctx.progress(s, t, tr('Transferring')),
      };
      // 0.26.1: Anmeldung mit dem Passwort auf dem Gerät (kann das alte sein), bei Ablehnung mit dem anderen
      const given = auth.source === 'ui' && auth.oldPassword ? auth.oldPassword : undefined;
      const tries = esphome ? [given] : await loginCandidates(device, ota.password, given);
      try {
        if (esphome) await esphomeOta({ ...opts, password: given });
        else usedPw = await otaWithFallback(tries, (password) => (otaMethod(def) === 'http' ? httpOta({ ...opts, password }) : espota({ ...opts, password })), ctx.log);
      } catch (e) {
        await updateState(device, (s) => { s.installed = installedOf(s); s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: false, ...(esphome ? { esphome } : {}) }; });
        const hint = esphome ? undefined : gatewayVerifyHint(def, prev);
        if (hint && e instanceof Error) e.message += `\n${hint}`;
        if (e instanceof OtaAuthError && esphome) e.message += `\n${tr('Enter the OTA password from the ESPHome configuration in the flash dialog. Nothing was changed on the device.')}`;
        else if (e instanceof OtaAuthError) e.message += `\n${tr('OTA password changed? Enter the previous password in the flash dialog (“Previous OTA password”) – it is only used for logging in.')}`;
        throw e;
      }
    } finally {
      if (stay) await stay.setStayAwake(device, false).catch((e) => ctx.log(tr('Could not clear "stay awake": {err}', { err: (e as Error).message })));
    }
    const flashedAt = Date.now();
    if (esphome) {
      const w = esphomeTimes(def);
      const min = Math.ceil((w.timeoutMs + w.settleMs) / 60_000);
      ctx.log(tr('Waiting until the new firmware runs without interruption for {sec} s (at most {min} min) …', { sec: Math.round(w.settleMs / 1000), min }));
      ctx.progress(1, 1, tr('Waiting for the device'));
      // Baustein sleep: wach halten, damit das Gerät durchgehend antworten kann. Der Merker wird danach immer gelöscht.
      const mq = fw.sleep ? await import('./mqtt.js') : undefined;
      let res: EsphomeResult;
      try {
        res = await waitAfterEsphome({ device, host: sentTo, port, version: fw.version, ...w, ping: mq && (() => mq.setStayAwake(device, true)) });
      } finally {
        if (mq) await mq.setStayAwake(device, false).catch((e) => ctx.log(tr('Could not clear "stay awake": {err}', { err: (e as Error).message })));
      }
      // Ohne Rückmeldung ist der Umstieg nicht fertig: kein Erfolg, nichts als installiert vermerken (A2.9)
      if (res !== 'sketchyard') {
        // Safe Mode: die neue Firmware ist drauf (ab jetzt gilt ihr Passwort), nur der eigene Code läuft nicht
        const at = Date.now();
        await updateState(device, (s) => { s.lastFlash = { id: fw.id, version: fw.version, at, ok: false, ...(res === 'safemode' ? {} : { esphome }) }; if (res === 'safemode') s.installed = { id: fw.id, version: fw.version, at }; });
        if (res === 'safemode') {
          await confirmInstalled(device, fw.id);
          throw new UserError(tr('The new firmware is on the device, but it runs in safe mode: it crashed several times at start, your own code does not run. Correct the sketch and install again over WiFi (without the ESPHome tick).'));
        }
        if (res === 'unknown') throw new UserError(tr('The firmware was transferred, but the device was not online without interruption within {min} min – it is not certain that it runs. Check in the router whether it is online, and check WiFi and MQTT in the device definition. A device without MQTT cannot report in.', { min }));
        throw new UserError(tr('ESPHome is running on the device again: the new firmware did not start properly and the device switched back. Check WiFi and MQTT in the device definition, then try again.'));
      }
      ctx.log(tr('The new firmware is running – the switch from ESPHome is done'));
    }
    await updateState(device, (s) => { s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: true }; s.installed = { id: fw.id, version: fw.version, at: Date.now() }; });
    // Das Gerät hat dieses Passwort angenommen → gilt, bis es sich mit der neuen Firmware zurückmeldet
    // Umstieg von ESPHome: dessen Passwort gilt nicht mehr, ab jetzt das der neuen Firmware
    if (esphome) await confirmInstalled(device, fw.id);
    else {
      await setInstalled(device, usedPw);
      void confirmWhenBack(device, fw.id, flashedAt, CONFIRM_BACK_MS, fw.version).catch(() => {});
    }
    ctx.log(tr('Flash successful'));
    await historyAfterFlash(device, fw, ctx.log);
    return { firmware: fw.id };
  });
}

/** So lange wartet Sketchyard nach einem OTA auf die Rückmeldung des Geräts (0.26.1). */
export const CONFIRM_BACK_MS = 180_000;
/** Zeiten nach dem Umstieg von ESPHome kürzen (nur Tests). */
export const esphomeWait: { timeoutMs?: number; settleMs?: number; graceMs?: number; intervalMs?: number } = {};
/**
 * Nach dem Umstieg von ESPHome: wie lange auf die erste Meldung gewartet wird und wie lange das Gerät danach
 * ohne Unterbrechung online sein muss: so lange, wie die Firmware zum Bootloader zurückfallen kann (SY_STABLE_S,
 * beim LoRa-Gateway die Prüf-Frist SY_LORA_GW_VERIFY_S), und dazu die Zeit, die der Broker bis „offline“ braucht
 * (1,5 × SY_MQTT_KEEPALIVE) – sonst bliebe ein Gerät unbemerkt, das kurz vor der Frist verstummt. Plus Reserve, nie unter 90 s (A2.9).
 */
export function esphomeTimes(def: DeviceDef) {
  const num = (k: string, std: number) => {
    const n = Number(def.defines?.[k]);
    return Number.isFinite(n) && n > 0 ? n : std;
  };
  const verify = def.sketchyard?.lora_gateway ? num('SY_LORA_GW_VERIFY_S', GATEWAY_VERIFY_MS / 1000) : 0;
  const fallback = Math.max(num('SY_STABLE_S', 60), verify);
  return {
    timeoutMs: Math.max(CONFIRM_BACK_MS, fallback * 1000 + 60_000),
    settleMs: Math.max(90, fallback + 1.5 * num('SY_MQTT_KEEPALIVE', 30) + 30) * 1000,
    ...esphomeWait,
  };
}

/**
 * 0.26.1: Nach einem OTA gilt das Passwort der neuen Firmware erst, wenn das Gerät sich danach wieder
 * meldet. Geräte, die nie einen Status gemeldet haben (ohne MQTT), gelten sofort als bestätigt. Ohne
 * Rückmeldung bleibt das bisher angenommene Passwort vorn – das neue ist ohnehin der nächste Versuch.
 */
export function confirmWhenBack(device: string, fwId: string, since: number, timeoutMs = CONFIRM_BACK_MS, version?: string): Promise<boolean> {
  if (runtime.get(device)?.reportAt === undefined) return confirmInstalled(device, fwId).then(() => true);
  // Rollback: Gerät meldet eine andere Version als geflasht → alte Firmware, altes Passwort bleibt vorn
  const sameFw = (r: { report?: { version?: string } }) => !version || !r.report?.version || r.report.version === version;
  return new Promise((resolve, reject) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      devEvents.off('state', onState);
      if (ok) confirmInstalled(device, fwId).then(() => resolve(true), reject);
      else resolve(false);
    };
    const onState = (name: string, r: { online?: boolean; reportAt?: number; report?: { version?: string } }) => {
      if (name === device && r.online === true && (r.reportAt ?? 0) > since) done(sameFw(r));
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    devEvents.on('state', onState);
  });
}

/** So lange prüft ein LoRa-Gateway nach einem Update die neue Firmware, bevor es den OTA-Port öffnet (Rollback-Schutz der Bibliothek). */
export const GATEWAY_VERIFY_MS = 300_000;

/**
 * Rollback-Schutz (0.16): Ein LoRa-Gateway öffnet den OTA-Port erst, wenn es die neue Firmware als gültig
 * markiert hat (bis zu 5 min nach dem Update). Schlägt ein OTA kurz nach einem erfolgreichen Update fehl,
 * ist das meist kein Fehler – dann diesen Hinweis an die Fehlermeldung hängen.
 */
export function gatewayVerifyHint(def: DeviceDef, prev: { at: number; ok: boolean } | undefined, now = Date.now()): string | undefined {
  if (!def.sketchyard?.lora_gateway || !prev?.ok) return undefined;
  const age = now - prev.at;
  if (age < 0 || age > GATEWAY_VERIFY_MS + 60_000) return undefined;
  return tr('Gateway is still checking the last update, please wait up to 5 min');
}

type SleepCfg = NonNullable<NonNullable<DeviceDef['sketchyard']>['sleep']>;

/**
 * Schläft die Firmware, die gerade auf dem Gerät läuft? Maßgeblich ist die installierte Firmware
 * (meta.sleep beim Bauen), ohne bekannte Firmware der Statusbericht (wake = Baustein sleep).
 * Meldet das Gerät eine längere Schlafdauer (sleepWhenDone(s)), wird so lange gewartet.
 */
export function otaSleep(list: FirmwareMeta[], installedId: string | undefined, report?: DevReport): SleepCfg | undefined {
  const fw = installedId ? list.find((f) => f.id === installedId) : undefined;
  const sleep: SleepCfg | undefined = fw ? fw.sleep : report?.wake !== undefined ? { seconds: report.sleep_s ?? 300 } : undefined;
  if (!sleep) return undefined;
  const cfg = typeof sleep === 'object' ? { ...sleep } : {};
  const secs = cfg.seconds ?? 300;
  if (secs > 0 && report?.sleep_s && report.sleep_s > secs) cfg.seconds = report.sleep_s;
  return cfg;
}

/**
 * Schlafendes Gerät für das OTA wach halten: Merker „1“ setzen (retained) und auf die Bestätigung
 * „awake“ warten. Wartezeit = Schlafdauer + Wachzeit + 60 s Reserve; nur Weck-Pin → 15 min.
 */
export async function waitAwake(device: string, sleep: SleepCfg, setStayAwake: (name: string, on: boolean) => Promise<void>, log: (s: string) => void, timeoutMs?: number) {
  const cfg = typeof sleep === 'object' ? sleep : {};
  const secs = cfg.seconds ?? 300;
  const waitS = (secs > 0 ? secs : 900) + (cfg.awake_s ?? 30) + 60;
  const ms = timeoutMs ?? waitS * 1000;
  let onAwake: ((n: string) => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  const awake = new Promise<void>((res, rej) => {
    onAwake = (n: string) => { if (n === device) res(); };
    devEvents.on('awake', onAwake);
    timer = setTimeout(() => rej(new UserError(tr('Device did not wake up within {min} min – check power/battery and the wake settings', { min: Math.ceil(ms / 60000) }))), ms);
  });
  awake.catch(() => undefined);
  try {
    await setStayAwake(device, true);
    log(secs > 0
      ? tr('Device sleeps – waiting until it wakes up (at most {min} min) …', { min: Math.ceil(ms / 60000) })
      : tr('Device sleeps until the wake button – press the wake button now (waiting at most {min} min) …', { min: Math.ceil(ms / 60000) }));
    await awake;
    log(tr('Device is awake and stays awake for the update'));
  } finally {
    if (onAwake) devEvents.off('awake', onAwake);
    clearTimeout(timer);
  }
}

export function defaultOtaPort(def: DeviceDef): number {
  if (otaMethod(def) === 'http') return HTTP_OTA_PORT;
  const [packager, arch] = def.board.fqbn.split(':');
  if (packager === 'rp2040') return 2040;
  if (arch === 'esp32') return 3232;
  if (arch === 'esp8266') return 8266;
  return 8266;
}
