// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import { firmwareDir, fqbnFull, listFirmware } from './build.js';
import { checkProtection, preFlashChecks, type FlashAuth } from './flash.js';
import { hexToBin } from './httpota.js';
import { jobs, type Ctx } from './jobs.js';
import { confirmInstalled } from './otaauth.js';
import { uploadInfo } from './packages.js';
import { installedOf, loadDevice, updateState } from './store.js';
import { UserError } from './util.js';
import { tr } from './i18n.js';
import { historyAfterFlash } from './history.js';
import { getProfile } from './profiles.js';

/*
 * Flashen per USB im Browser (Web Serial): Der Server plant (welche Dateien wohin), prüft Schutz
 * und Board-Optionen und führt eine Aufgabe mit Log – das eigentliche Schreiben macht der Browser
 * am Rechner, an dem das Board steckt (in HA ist das nicht der Server).
 */

export type WebFlashKind = 'esp32' | 'esp8266' | 'uf2' | 'avr' | 'sam';

export interface WebFlashPlan {
  device: string;
  firmware: { id: string; version?: string };
  kind: WebFlashKind;
  mcu: string;
  /** AVR: STK500-Variante und Baudrate des Bootloaders */
  protocol?: 'stk500v1' | 'stk500v2' | 'avr109';
  baud?: number;
  /** SAM (Arduino Due): true = Native-USB-Port, false = Programming Port (16U2) */
  native?: boolean;
  /** Dateien (unter api/devices/<gerät>/firmware/<id>/<datei>) mit Ziel-Adresse */
  files: { file: string; role: 'bootloader' | 'partitions' | 'app' | 'uf2' | 'bin'; offset?: number; size: number }[];
  /** Bereiche, die mit 0xFF überschrieben werden (ESP32: otadata → startet die neue App) */
  erase: { offset: number; size: number; what: string }[];
  /** Hinweise, die der Anwender bestätigen muss (z. B. Pico ohne Dateisystem → danach kein OTA) */
  warnings: string[];
  protected: boolean;
  /** Firmware hört auf Improv-Serial (Option network.improv) → nach dem Flashen „WLAN einrichten“ */
  improv: boolean;
  /** Hardware-Profil: wie das Board in den Flash-Modus kommt (ESP-01: GPIO0 an GND) */
  note?: string;
}

/** ESP-IDF-Partitionstabelle lesen (32-Byte-Einträge, Magic 0xAA50). Exportiert für Tests. */
export function parsePartitions(buf: Buffer) {
  const out: { type: number; subtype: number; offset: number; size: number; label: string }[] = [];
  for (let i = 0; i + 32 <= buf.length; i += 32) {
    if (buf.readUInt16LE(i) !== 0x50aa) break;
    out.push({
      type: buf[i + 2],
      subtype: buf[i + 3],
      offset: buf.readUInt32LE(i + 4),
      size: buf.readUInt32LE(i + 8),
      label: buf.subarray(i + 12, i + 28).toString('latin1').replace(/\0.*$/s, ''),
    });
  }
  return out;
}

export async function planWebFlash(device: string, fwId?: string): Promise<WebFlashPlan> {
  const def = await loadDevice(device);
  const list = await listFirmware(device);
  const fw = fwId ? list.find((f) => f.id === fwId) : list[0];
  if (!fw) throw new UserError(tr('No firmware available – build first'));
  if (fw.fqbn !== fqbnFull(def)) throw new UserError(tr('Firmware was built with different board options ({built}). Please build again.', { built: fw.fqbn }));
  const dir = path.join(firmwareDir(device), fw.id);
  const size = async (f: string) => (await fsp.stat(path.join(dir, f))).size;
  const has = (f: string) => fw.files.includes(f);
  const info = await uploadInfo(def).catch(() => ({ mcu: '', protocol: '', speed: undefined, maxSize: undefined, nativeUsb: false }));
  const [packager, arch] = def.board.fqbn.split(':');
  const plan: WebFlashPlan = { device, firmware: { id: fw.id, version: fw.version }, kind: 'esp32', mcu: info.mcu, files: [], erase: [], warnings: [], protected: !!def.protected, improv: def.sketchyard?.network?.type === 'wifi' && !!def.sketchyard.network.improv };

  if (arch === 'esp32') {
    plan.kind = 'esp32';
    if (!has('firmware.bootloader.bin') || !has('firmware.partitions.bin')) throw new UserError(tr('Firmware without bootloader/partitions – please build again'));
    const parts = parsePartitions(await fsp.readFile(path.join(dir, 'firmware.partitions.bin')));
    const app = parts.find((p) => p.type === 0 && p.subtype === 0x00) ?? parts.find((p) => p.type === 0 && p.subtype === 0x10);
    if (!app) throw new UserError(tr('Partition table without app area'));
    const otadata = parts.find((p) => p.type === 1 && p.subtype === 0x00);
    // Bootloader-Adresse hängt vom Chip ab (ESP32/S2: 0x1000, neuere: 0x0) → legt der Browser nach Chip-Erkennung fest
    plan.files.push({ file: 'firmware.bootloader.bin', role: 'bootloader', size: await size('firmware.bootloader.bin') });
    plan.files.push({ file: 'firmware.partitions.bin', role: 'partitions', offset: 0x8000, size: await size('firmware.partitions.bin') });
    plan.files.push({ file: 'firmware.bin', role: 'app', offset: app.offset, size: await size('firmware.bin') });
    // otadata leeren → Bootloader startet die erste App (auch wenn vorher per OTA eine andere lief).
    // NVS (Einstellungen des Geräts) bleibt unberührt.
    if (otadata) plan.erase.push({ offset: otadata.offset, size: otadata.size, what: 'otadata' });
  } else if (arch === 'esp8266') {
    plan.kind = 'esp8266';
    plan.files.push({ file: 'firmware.bin', role: 'bin', offset: 0, size: await size('firmware.bin') });
  } else if (packager === 'rp2040') {
    plan.kind = 'uf2';
    if (!has('firmware.uf2')) throw new UserError(tr('Firmware without .uf2 – please build again'));
    plan.files.push({ file: 'firmware.uf2', role: 'uf2', size: await size('firmware.uf2') });
  } else if (arch === 'avr' || arch === 'megaavr') {
    plan.kind = 'avr';
    if (arch === 'megaavr') throw new UserError(tr('megaAVR (Nano Every, Uno WiFi Rev2) is not supported in the browser yet – use the download and the Arduino IDE'));
    // ältere Builds haben nur die .hex → .bin nachträglich erzeugen
    if (!has('firmware.bin')) {
      if (!has('firmware.hex')) throw new UserError(tr('Firmware without .hex/.bin – please build again'));
      await fsp.writeFile(path.join(dir, 'firmware.bin'), hexToBin(await fsp.readFile(path.join(dir, 'firmware.hex'), 'utf8')));
    }
    // avr109 = Caterina (Leonardo/Micro, ATmega32U4): 1200-Baud-Reset, Bootloader meldet sich als neues USB-Gerät
    plan.protocol = info.protocol === 'avr109' ? 'avr109' : info.protocol === 'wiring' || info.protocol === 'stk500v2' ? 'stk500v2' : 'stk500v1';
    plan.baud = info.speed ?? (plan.protocol === 'avr109' ? 57600 : 115200);
    plan.files.push({ file: 'firmware.bin', role: 'bin', offset: 0, size: await size('firmware.bin') });
  } else if (arch === 'sam') {
    // Arduino Due (SAM3X8E): SAM-BA im ROM – 1200-Baud-Reset löscht den Chip und startet SAM-BA
    plan.kind = 'sam';
    plan.native = info.nativeUsb;
    plan.files.push({ file: 'firmware.bin', role: 'bin', offset: 0x80000, size: await size('firmware.bin') });
  } else throw new UserError(tr('There is no flashing in the browser for {fqbn} yet – download the firmware', { fqbn: def.board.fqbn }));

  // Gleiche Prüfungen wie beim OTA – beim USB-Flash als Hinweis (USB ist auch der Rettungsweg)
  plan.warnings = preFlashChecks(def, fw).filter((p) => !/anderen Board-Optionen/.test(p));
  const note = getProfile(def.profile)?.flash;
  if (note) plan.note = note;
  return plan;
}

// ---------- Aufgabe, die der Browser füllt ----------

interface Ext {
  ctx: Ctx;
  device: string;
  fw: { id: string; version?: string };
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}
const ext = new Map<string, Ext>();

/** Ohne Meldung vom Browser so lange → abgebrochen. Der Browser meldet sich alle 20 s (auch beim
 *  Warten auf den Speichern-Dialog), eine geschlossene Seite blockiert das Gerät also nicht lange. */
export const IDLE_MS = 2 * 60_000;
const idle = (jobId: string) =>
  setTimeout(() => {
    const e = ext.get(jobId);
    if (e) void endExt(jobId, e, { ok: false, error: tr('No response from the browser (page closed or reloaded?)') });
  }, IDLE_MS);

export async function startWebFlash(device: string, fwId: string | undefined, auth: FlashAuth) {
  const def = await loadDevice(device);
  checkProtection(def, auth);
  const plan = await planWebFlash(device, fwId);
  // Hängender Browser-Flash desselben Geräts (Seite verlassen, Dialog offen gelassen) → der neue
  // Versuch gewinnt. Andere Flash-Arten (OTA, USB am Server) → ablehnen statt still einzureihen.
  for (const [id, e] of ext) if (e.device === device) await endExt(id, e, { ok: false, error: tr('cancelled – new attempt started') });
  await new Promise((r) => setImmediate(r)); // Aufgabe als beendet markieren lassen
  if (jobs.activeFor(device, 'flash').length) throw new UserError(tr('Another flash process is running for this device – wait for it first'));
  let ready!: () => void;
  const started = new Promise<void>((r) => (ready = r));
  let gaveUp = false;
  const job = jobs.start('flash', tr('USB flash in the browser {device}', { device }), { device, lock: [`flash:${device}`] }, (ctx) =>
    new Promise((resolve, reject) => {
      if (gaveUp) return reject(new Error(tr('cancelled – device was busy')));
      ext.set(ctx.job.id, { ctx, device, fw: plan.firmware, resolve, reject, timer: idle(ctx.job.id) });
      ctx.log(tr('Firmware {id}{v} – flashing in the browser ({kind})', { id: plan.firmware.id, v: plan.firmware.version ? ` (${tr('version {v}', { v: plan.firmware.version })})` : '', kind: plan.kind }));
      ready();
    }),
  );
  await Promise.race([started, new Promise((r) => setTimeout(r, 5000))]);
  if (!ext.has(job.id)) {
    gaveUp = true; // falls die Aufgabe später doch startet: sofort beenden, nicht auf den Browser warten
    throw new UserError(tr('Another flash process is running for this device – wait for it first'));
  }
  return { job: job.id, plan };
}

async function endExt(jobId: string, e: Ext, done: { ok: boolean; error?: string }) {
  clearTimeout(e.timer);
  ext.delete(jobId);
  const at = Date.now();
  if (done.ok) {
    await updateState(e.device, (s) => {
      s.lastFlash = { id: e.fw.id, version: e.fw.version, at, ok: true };
      s.installed = { id: e.fw.id, version: e.fw.version, at };
    });
    await confirmInstalled(e.device, e.fw.id); // 0.26.1: USB ohne Passwort → ab jetzt das dieser Firmware
    e.ctx.log(tr('Flash successful'));
    await historyAfterFlash(e.device, e.fw, e.ctx.log);
    e.resolve({ firmware: e.fw.id, via: 'browser' });
  } else {
    await updateState(e.device, (s) => {
      s.installed = installedOf(s);
      s.lastFlash = { id: e.fw.id, version: e.fw.version, at, ok: false };
    });
    e.reject(new Error(done.error || tr('Flash in the browser failed')));
  }
}

/** Meldungen vom Browser: Logzeilen, Fortschritt, Ende. */
export async function reportWebFlash(jobId: string, r: { log?: string[]; progress?: { done: number; total: number; text?: string }; done?: { ok: boolean; error?: string } }) {
  const e = ext.get(jobId);
  if (!e) throw new UserError(tr('Job not active (any more)'));
  for (const l of (r.log ?? []).slice(0, 200)) e.ctx.log(String(l).slice(0, 500));
  if (r.progress) e.ctx.progress(r.progress.done, r.progress.total, r.progress.text);
  if (r.done) await endExt(jobId, e, r.done);
  else {
    clearTimeout(e.timer); // Lebenszeichen → Wartezeit neu
    e.timer = idle(jobId);
  }
  return { ok: true };
}
