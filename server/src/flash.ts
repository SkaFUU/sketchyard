import fsp from 'node:fs/promises';
import path from 'node:path';
import { firmwareDir, fqbnFull, listFirmware, stage, type FirmwareMeta } from './build.js';
import { cli } from './cli.js';
import { P } from './config.js';
import { resolveHost } from './discovery.js';
import { espota } from './espota.js';
import { HTTP_OTA_PORT, httpOta } from './httpota.js';
import { jobs, type Job } from './jobs.js';
import { ensureCoreDefs, prepareToolset } from './packages.js';
import { installedOf, loadDevice, resolveSecrets, updateState, type DeviceDef } from './store.js';
import { ensureDir, UserError } from './util.js';

/**
 * Prüfungen vor dem Flash. Lehrgeld 2026-11-30: Build mit „no FS“ lief, danach ging kein OTA
 * mehr (arduino-pico braucht das Dateisystem für das Update) → USB nötig.
 */
export function preFlashChecks(def: DeviceDef, fw: FirmwareMeta): string[] {
  const problems: string[] = [];
  if (fw.fqbn !== fqbnFull(def))
    problems.push(`Firmware wurde mit anderen Board-Optionen gebaut (${fw.fqbn}) als jetzt eingestellt (${fqbnFull(def)}). Bitte neu bauen.`);
  const [packager] = def.board.fqbn.split(':');
  if (packager === 'rp2040') {
    const flash = /(?:^|[:,])flash=(\d+)_(\d+)/.exec(fw.fqbn);
    if (!flash) problems.push('arduino-pico: Flash-Option fehlt in der Firmware – ohne Dateisystem kann das Gerät danach kein OTA mehr.');
    else if (Number(flash[2]) === 0)
      problems.push(`arduino-pico: Flash-Option „${flash[1]}_0“ hat kein Dateisystem. Mit dieser Firmware kann das Gerät danach kein OTA mehr (nur noch USB). Bitte eine Option mit FS wählen.`);
    // OTA legt die neue Firmware erst im Dateisystem ab → muss hineinpassen (Reserve für LittleFS)
    else if ((fw.binBytes ?? fw.flashBytes ?? 0) > Number(flash[2]) * 0.9)
      problems.push(
        `arduino-pico: Firmware (${Math.round((fw.binBytes ?? fw.flashBytes ?? 0) / 1024)} KB) passt nicht ins Dateisystem (${Math.round(Number(flash[2]) / 1024)} KB). OTA legt sie dort zwischen – bitte eine Flash-Option mit größerem FS wählen.`,
      );
  }
  if (def.board.fqbn.startsWith('esp32:')) {
    const ps = /(?:^|[:,])PartitionScheme=([^,]+)/.exec(fw.fqbn)?.[1] ?? '';
    if (/no_?ota|huge_app|rainmaker_\dMB_no_ota/i.test(ps))
      problems.push(`ESP32: Partitionsschema „${ps}“ hat keinen OTA-Bereich – Flashen nur per USB. Bitte ein Schema mit OTA wählen.`);
  }
  if (otaMethod(def) === 'http' && fw.flashMax && (fw.binBytes ?? 0) > fw.flashMax / 2)
    problems.push(
      `Firmware (${Math.round((fw.binBytes ?? 0) / 1024)} KB) ist größer als der halbe Flash (${Math.round(fw.flashMax / 2048)} KB). ArduinoOTA legt sie dort zwischen – OTA nicht möglich, nur USB.`,
    );
  return problems;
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
}

export function checkProtection(def: DeviceDef, auth: FlashAuth) {
  if (!def.protected) return;
  if (auth.source !== 'ui')
    throw new UserError(`„${def.name}“ ist geschützt – Flashen nur in der Sketchyard-Oberfläche nach Eintippen des Gerätenamens (${auth.source === 'mqtt' ? 'nicht aus Home Assistant' : 'nicht über die KI-Schnittstelle'}).`);
  if ((auth.confirm ?? '').trim() !== def.name) throw new UserError(`„${def.name}“ ist geschützt – zum Flashen den Gerätenamen genau eintippen.`);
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

/**
 * Per USB flashen (lokal): arduino-cli upload mit dem Profil des Geräts und der gespeicherten
 * Firmware. Gilt für alle Boards gleich (esptool, avrdude, picotool … kommen aus dem Core).
 */
export function startUsbFlash(device: string, port: string, fwId: string | undefined, auth: FlashAuth): Job {
  return jobs.start('flash', `USB-Flash ${device}`, { device, lock: ['cli', `flash:${device}`] }, async (ctx) => {
    if (!/^[\w./:\\-]+$/.test(port)) throw new UserError('Ungültige Schnittstelle');
    const def = await loadDevice(device);
    checkProtection(def, auth);
    const list = await listFirmware(device);
    const fw = fwId ? list.find((f) => f.id === fwId) : list[0];
    if (!fw) throw new UserError('Keine Firmware vorhanden – zuerst bauen');
    if (fw.fqbn !== fqbnFull(def)) throw new UserError(`Firmware wurde mit anderen Board-Optionen gebaut (${fw.fqbn}). Bitte neu bauen.`);
    await ensureCoreDefs(def.board.core, ctx);
    await prepareToolset(def, ctx);
    const { sketch } = await stage(def, ctx);
    // arduino-cli erwartet <sketch>.ino.<ext> im Eingabeordner
    const input = path.join(P.builds, device, 'upload');
    await fsp.rm(input, { recursive: true, force: true });
    await ensureDir(input);
    for (const f of fw.files) await fsp.copyFile(path.join(firmwareDir(device), fw.id, f), path.join(input, f.replace(/^firmware/, `${def.project}.ino`)));
    ctx.log(`Firmware ${fw.id}${fw.version ? ` (Version ${fw.version})` : ''} → ${port}`);
    const r = await cli(['upload', '--profile', 'sketchyard', '-p', port, '--input-dir', input, sketch], {
      onLine: (line) => {
        const pct = /(\d+(?:\.\d+)?) ?%/.exec(line);
        if (pct) ctx.progress(Number(pct[1]), 100, 'Übertragen');
        ctx.log(line);
      },
    });
    if (r.code !== 0) {
      await updateState(device, (s) => { s.installed = installedOf(s); s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: false }; });
      throw new Error('USB-Flash fehlgeschlagen (Log beachten)');
    }
    await updateState(device, (s) => { s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: true }; s.installed = { id: fw.id, version: fw.version, at: Date.now() }; });
    ctx.log('Flash erfolgreich');
    return { firmware: fw.id };
  });
}

/** Vorab-Prüfung für Aufrufer (API), damit der Fehler direkt kommt statt als fehlgeschlagene Aufgabe. */
export async function assertFlashAllowed(device: string, auth: FlashAuth) {
  checkProtection(await loadDevice(device), auth);
}

export function startFlash(device: string, fwId: string | undefined, auth: FlashAuth): Job {
  return jobs.start('flash', `Flash ${device}`, { device, lock: [`flash:${device}`] }, async (ctx) => {
    const def = await resolveSecrets(await loadDevice(device));
    checkProtection(def, auth);
    const ota = def.ota ?? {};
    if (!otaPossible(def)) throw new UserError('Für dieses Gerät gibt es kein OTA – nur per USB flashen');
    if (!ota.host) throw new UserError('ota: host fehlt in der Gerätedefinition');
    const list = await listFirmware(device);
    const fw = fwId ? list.find((f) => f.id === fwId) : list[0];
    if (!fw) throw new UserError('Keine Firmware vorhanden – zuerst bauen');
    const problems = preFlashChecks(def, fw);
    if (problems.length) throw new UserError(problems.join('\n'));
    const port = ota.port ?? defaultOtaPort(def);
    const ip = await resolveHost(ota.host);
    if (!ip) throw new UserError(`${ota.host} nicht auflösbar`);
    const data = await fsp.readFile(path.join(firmwareDir(device), fw.id, 'firmware.bin'));
    ctx.log(`Firmware ${fw.id}${fw.version ? ` (Version ${fw.version})` : ''} → ${ota.host}${ip !== ota.host ? ` (${ip})` : ''}:${port}`);
    const opts = {
      host: ip,
      port,
      password: ota.password !== undefined && ota.password !== null ? String(ota.password) : undefined,
      data,
      log: (s: string) => ctx.log(s),
      onProgress: (s: number, t: number) => ctx.progress(s, t, 'Übertragen'),
    };
    await (otaMethod(def) === 'http' ? httpOta(opts) : espota(opts)).catch(async (e) => {
      await updateState(device, (s) => { s.installed = installedOf(s); s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: false }; });
      throw e;
    });
    await updateState(device, (s) => { s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: true }; s.installed = { id: fw.id, version: fw.version, at: Date.now() }; });
    ctx.log('Flash erfolgreich');
    return { firmware: fw.id };
  });
}

export function defaultOtaPort(def: DeviceDef): number {
  if (otaMethod(def) === 'http') return HTTP_OTA_PORT;
  const [packager, arch] = def.board.fqbn.split(':');
  if (packager === 'rp2040') return 2040;
  if (arch === 'esp32') return 3232;
  if (arch === 'esp8266') return 8266;
  return 8266;
}
