import fsp from 'node:fs/promises';
import path from 'node:path';
import { firmwareDir, fqbnFull, listFirmware } from './build.js';
import { checkProtection, preFlashChecks, type FlashAuth } from './flash.js';
import { hexToBin } from './httpota.js';
import { jobs, type Ctx } from './jobs.js';
import { uploadInfo } from './packages.js';
import { installedOf, loadDevice, updateState } from './store.js';
import { UserError } from './util.js';

/*
 * Flashen per USB im Browser (Web Serial): Der Server plant (welche Dateien wohin), prüft Schutz
 * und Board-Optionen und führt eine Aufgabe mit Log – das eigentliche Schreiben macht der Browser
 * am Rechner, an dem das Board steckt (in HA ist das nicht der Server).
 */

export type WebFlashKind = 'esp32' | 'esp8266' | 'uf2' | 'avr';

export interface WebFlashPlan {
  device: string;
  firmware: { id: string; version?: string };
  kind: WebFlashKind;
  mcu: string;
  /** AVR: STK500-Variante und Baudrate des Bootloaders */
  protocol?: 'stk500v1' | 'stk500v2';
  baud?: number;
  /** Dateien (unter api/devices/<gerät>/firmware/<id>/<datei>) mit Ziel-Adresse */
  files: { file: string; role: 'bootloader' | 'partitions' | 'app' | 'uf2' | 'bin'; offset?: number; size: number }[];
  /** Bereiche, die mit 0xFF überschrieben werden (ESP32: otadata → startet die neue App) */
  erase: { offset: number; size: number; what: string }[];
  /** Hinweise, die der Anwender bestätigen muss (z. B. Pico ohne Dateisystem → danach kein OTA) */
  warnings: string[];
  protected: boolean;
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
  if (!fw) throw new UserError('Keine Firmware vorhanden – zuerst bauen');
  if (fw.fqbn !== fqbnFull(def)) throw new UserError(`Firmware wurde mit anderen Board-Optionen gebaut (${fw.fqbn}). Bitte neu bauen.`);
  const dir = path.join(firmwareDir(device), fw.id);
  const size = async (f: string) => (await fsp.stat(path.join(dir, f))).size;
  const has = (f: string) => fw.files.includes(f);
  const info = await uploadInfo(def).catch(() => ({ mcu: '', protocol: '', speed: undefined, maxSize: undefined }));
  const [packager, arch] = def.board.fqbn.split(':');
  const plan: WebFlashPlan = { device, firmware: { id: fw.id, version: fw.version }, kind: 'esp32', mcu: info.mcu, files: [], erase: [], warnings: [], protected: !!def.protected };

  if (arch === 'esp32') {
    plan.kind = 'esp32';
    if (!has('firmware.bootloader.bin') || !has('firmware.partitions.bin')) throw new UserError('Firmware ohne Bootloader/Partitionen – bitte neu bauen');
    const parts = parsePartitions(await fsp.readFile(path.join(dir, 'firmware.partitions.bin')));
    const app = parts.find((p) => p.type === 0 && p.subtype === 0x00) ?? parts.find((p) => p.type === 0 && p.subtype === 0x10);
    if (!app) throw new UserError('Partitionstabelle ohne App-Bereich');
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
    if (!has('firmware.uf2')) throw new UserError('Firmware ohne .uf2 – bitte neu bauen');
    plan.files.push({ file: 'firmware.uf2', role: 'uf2', size: await size('firmware.uf2') });
  } else if (arch === 'avr' || arch === 'megaavr') {
    plan.kind = 'avr';
    if (arch === 'megaavr') throw new UserError('megaAVR (Nano Every, Uno WiFi Rev2) wird im Browser noch nicht unterstützt – Download und Arduino-IDE nutzen');
    // ältere Builds haben nur die .hex → .bin nachträglich erzeugen
    if (!has('firmware.bin')) {
      if (!has('firmware.hex')) throw new UserError('Firmware ohne .hex/.bin – bitte neu bauen');
      await fsp.writeFile(path.join(dir, 'firmware.bin'), hexToBin(await fsp.readFile(path.join(dir, 'firmware.hex'), 'utf8')));
    }
    plan.protocol = info.protocol === 'wiring' || info.protocol === 'stk500v2' ? 'stk500v2' : 'stk500v1';
    plan.baud = info.speed ?? 115200;
    plan.files.push({ file: 'firmware.bin', role: 'bin', offset: 0, size: await size('firmware.bin') });
  } else throw new UserError(`Für ${def.board.fqbn} gibt es noch kein Flashen im Browser – Firmware herunterladen`);

  // Gleiche Prüfungen wie beim OTA – beim USB-Flash als Hinweis (USB ist auch der Rettungsweg)
  plan.warnings = preFlashChecks(def, fw).filter((p) => !/anderen Board-Optionen/.test(p));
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

export async function startWebFlash(device: string, fwId: string | undefined, auth: FlashAuth) {
  const def = await loadDevice(device);
  checkProtection(def, auth);
  const plan = await planWebFlash(device, fwId);
  let ready!: () => void;
  const started = new Promise<void>((r) => (ready = r));
  const job = jobs.start('flash', `USB-Flash im Browser ${device}`, { device, lock: [`flash:${device}`] }, (ctx) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ext.delete(ctx.job.id);
        reject(new Error('Keine Rückmeldung vom Browser (Seite geschlossen?)'));
      }, 15 * 60_000);
      ext.set(ctx.job.id, { ctx, device, fw: plan.firmware, resolve, reject, timer });
      ctx.log(`Firmware ${plan.firmware.id}${plan.firmware.version ? ` (Version ${plan.firmware.version})` : ''} – Flashen im Browser (${plan.kind})`);
      ready();
    }),
  );
  await Promise.race([started, new Promise((r) => setTimeout(r, 5000))]);
  if (!ext.has(job.id)) throw new UserError('Für dieses Gerät läuft gerade ein anderer Flash-Vorgang');
  return { job: job.id, plan };
}

/** Meldungen vom Browser: Logzeilen, Fortschritt, Ende. */
export async function reportWebFlash(jobId: string, r: { log?: string[]; progress?: { done: number; total: number; text?: string }; done?: { ok: boolean; error?: string } }) {
  const e = ext.get(jobId);
  if (!e) throw new UserError('Aufgabe nicht (mehr) aktiv');
  for (const l of (r.log ?? []).slice(0, 200)) e.ctx.log(String(l).slice(0, 500));
  if (r.progress) e.ctx.progress(r.progress.done, r.progress.total, r.progress.text);
  if (r.done) {
    clearTimeout(e.timer);
    ext.delete(jobId);
    const at = Date.now();
    if (r.done.ok) {
      await updateState(e.device, (s) => {
        s.lastFlash = { id: e.fw.id, version: e.fw.version, at, ok: true };
        s.installed = { id: e.fw.id, version: e.fw.version, at };
      });
      e.ctx.log('Flash erfolgreich');
      e.resolve({ firmware: e.fw.id, via: 'browser' });
    } else {
      await updateState(e.device, (s) => {
        s.installed = installedOf(s);
        s.lastFlash = { id: e.fw.id, version: e.fw.version, at, ok: false };
      });
      e.reject(new Error(r.done.error || 'Flash im Browser fehlgeschlagen'));
    }
  }
  return { ok: true };
}
