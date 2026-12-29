// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { KEEP_FIRMWARE, P } from './config.js';
import { cli } from './cli.js';
import { hexToBin } from './httpota.js';
import { blockDefines, bundledVersion, ensureLibrary, eu868Band, hasBlocks, LORA_ACK_BYTES, LORA_GW_OFFLINE_S, LORA_LIB, LORA_UP_BYTES, loraAirtimeMs, mqttAuthMissing } from './blocks.js';
import { ioForBuild, missingIoLibs, projectSources } from './iotable.js';
import { jobs, type Ctx, type Job } from './jobs.js';
import { resolveLibs } from './libraries.js';
import { moduleHash, ownModuleDirs } from './ownmodules.js';
import { ensureCoreDefs, esp8266OtaSpace, flashModeProps, indexUrlFor, profileFlashMode, knownBadFor, parseCore, prepareToolset } from './packages.js';
import { getSettings, getState, installedOf, loadDevice, patchDevice, projectDir, resolveSecrets, Secret, updateState, type DeviceDef } from './store.js';
import { compareVersions, ensureDir, exists, hashFile, readJson, stamp, UserError, writeIfChanged, writeJson } from './util.js';
import { tr } from './i18n.js';
import { snapshotForBuild } from './history.js';
import { rememberBuild } from './otaauth.js';

export interface Diagnostic {
  file: string;
  line: number;
  col?: number;
  severity: 'error' | 'warning' | 'note';
  message: string;
}

export interface FirmwareMeta {
  id: string;
  device: string;
  project: string;
  version?: string;
  core: string;
  fqbn: string;
  flashBytes?: number;
  flashMax?: number;
  ramBytes?: number;
  /** Größe der übertragenen Datei (.bin), für OTA-Prüfungen */
  binBytes?: number;
  /** ESP8266: Platz für OTA (Anfang des Dateisystems) – laufende und neue Firmware müssen zusammen hineinpassen */
  otaSpace?: number;
  builtAt: string;
  files: string[];
  sha256: string;
  md5: string;
  /** 1.1.3: Version der Geräte-Bibliothek in dieser Firmware */
  lib?: string;
  /** M7.4: Git-Tree der Projektquellen, aus denen gebaut wurde (nur eigener Verlauf) */
  tree?: string;
  /** M7.4: Verlaufseintrag, der nach dem Flashen dazu angelegt/gefunden wurde */
  commit?: string;
  /** Baustein sleep, mit dem gebaut wurde (OTA richtet das Wecken nach der installierten Firmware) */
  sleep?: NonNullable<NonNullable<DeviceDef['sketchyard']>['sleep']>;
  /** A31: diese Firmware leert die Sperrliste des Gateways einmal (SY_LORA_GW_CLEAR_BLOCKS) */
  clearBlocks?: boolean;
}

/** Baustein sleep: Hinweise im Build-Log zum Sketch (Kommentare zählen nicht). */
export function sleepBuildNotes(src: string, sleep: NonNullable<DeviceDef['sketchyard']>['sleep'], lora = false): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const cfg = typeof sleep === 'object' && sleep ? sleep : {};
  const out: string[] = [];
  // Taster in HA kommen nur an, solange das Gerät wach ist (nicht retained); über LoRa hält das Gateway sie bis zur Bestätigung
  if (!lora && /\bHaButton\b/.test(code)) out.push(tr('Warning: block sleep – HaButton presses in Home Assistant only arrive while the device is awake (they are not kept for the next wake). Use a HaSwitch for commands that must arrive.'));
  // sleepWhenDone(s) länger als die Schlafdauer: HA-expire_after (2 × Schlafdauer + 60 s) läuft vorher ab
  const secs = cfg.seconds ?? 300;
  const longest = Math.max(0, ...[...code.matchAll(/\bsleepWhenDone\s*\(\s*(\d+)\s*\)/g)].map((m) => Number(m[1])));
  if (secs > 0 && longest > secs) out.push(tr('Warning: block sleep – sleepWhenDone({s}) sleeps longer than the sleep time ({secs} s): Home Assistant shows the sensors as unavailable in between. Set the sleep time to at least {s} s.', { s: longest, secs }));
  if (!/\bsleepWhenDone\s*\(/.test(code)) out.push(tr('Note: block sleep – the sketch does not call node.sleepWhenDone(); the device then sleeps after the awake time ({s} s).', { s: cfg.awake_s ?? 30 }));
  // LoRa: das Gateway meldet das Funkgerät nach 30 min ohne Rahmen offline
  if (lora) {
    const longest2 = Math.max(secs, longest);
    if (secs === 0) out.push(tr('Warning: LoRa with sleep – only the wake pin wakes the device: the gateway shows it offline in Home Assistant after {min} min without a message.', { min: LORA_GW_OFFLINE_S / 60 }));
    else if (longest2 + (cfg.awake_s ?? 30) > LORA_GW_OFFLINE_S) out.push(tr('Warning: LoRa with sleep – the gateway shows a radio device offline after {min} min without a message; with {s} s sleep Home Assistant shows it unavailable between the wakes. Choose a sleep time below {max} s.', { min: LORA_GW_OFFLINE_S / 60, s: longest2, max: LORA_GW_OFFLINE_S - (cfg.awake_s ?? 30) }));
  }
  return out;
}

/**
 * Bausteine lora/lora_gateway: Sendezeit je Rahmen inkl. Bestätigung; ab SF10 eine Warnung (lange Sendezeit,
 * wenige Werte je Stunde im Sendezeit-Budget). d = SY_LORA_*-Werte aus blockDefines.
 */
export function loraBuildNotes(d: Record<string, unknown>, gateway = false): string[] {
  const sf = Number(d.SY_LORA_SF), bw = Number(d.SY_LORA_BW_HZ), cr = Number(d.SY_LORA_CR), f = Number(d.SY_LORA_FREQ_HZ);
  if (!(sf >= 7 && bw > 0 && cr >= 5)) return [];
  const up = loraAirtimeMs(LORA_UP_BYTES, sf, bw, cr);
  const ack = loraAirtimeMs(LORA_ACK_BYTES, sf, bw, cr);
  const ms = (x: number) => Math.round(x);
  const out = [tr('LoRa airtime: about {up} ms per value, {ack} ms for the confirmation (SF{sf}, {bw} kHz, 4/{cr})', { up: ms(up), ack: ms(ack), sf, bw: bw / 1000, cr })];
  // A33: Listengerät ohne Gateway in dieser App – Netz-ID 0 (ein Gateway nimmt es nur an, wenn es in seiner Liste steht)
  if (!gateway && d.SY_LORA_NET_ID === 0) out.push(tr('WARNING: the device is in no gateway list of this app – it is built with network ID 0. A gateway accepts it only if the device is in its device list.'));
  if (sf >= 10) {
    const duty = (eu868Band(f, bw)?.dutyPermille ?? 10) / 1000;
    const perHour = Math.floor((3600_000 * duty) / (gateway ? ack : up));
    const up7 = loraAirtimeMs(LORA_UP_BYTES, 7, bw, cr);
    out.push(gateway
      ? tr('Warning: LoRa SF{sf} – each confirmation and command of the gateway takes about {ack} ms airtime (SF7: {ack7} ms); with {pct} % airtime it can confirm at most about {n} messages per hour for all radio devices together. Use SF7 to SF9 if the range is enough.', { sf, ack: ms(ack), ack7: ms(loraAirtimeMs(LORA_ACK_BYTES, 7, bw, cr)), pct: duty * 100, n: perHour })
      : tr('Warning: LoRa SF{sf} – one value takes about {up} ms airtime (SF7: {up7} ms), more battery and longer awake times; with {pct} % airtime at most about {n} values per hour, the first start (discovery) takes correspondingly longer. Use SF7 to SF9 if the range is enough.', { sf, up: ms(up), up7: ms(up7), pct: duty * 100, n: perHour }));
  }
  return out;
}

export const fqbnFull =(d: DeviceDef) => {
  const opts = Object.entries(d.board.options ?? {}).map(([k, v]) => `${k}=${v}`);
  return opts.length ? `${d.board.fqbn}:${opts.join(',')}` : d.board.fqbn;
};

const stageRoot = (dev: string) => path.join(P.builds, dev);
export const firmwareDir = (dev: string) => path.join(P.firmware, dev);

/** Projekt in den Build-Ordner des Geräts spiegeln (nur geänderte Dateien, Zeitstempel bleiben). */
async function mirror(src: string, dst: string, keep: Set<string>) {
  await ensureDir(dst);
  const seen = new Set<string>();
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'build' || e.name === 'sketch.yaml' || e.name === 'sketch.json') continue;
    seen.add(e.name);
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) await mirror(s, d, new Set());
    else if (e.isFile()) {
      const ss = await fsp.stat(s);
      const ds = await fsp.stat(d).catch(() => null);
      if (!ds || ds.size !== ss.size || Math.abs(ds.mtimeMs - ss.mtimeMs) > 1) await fsp.cp(s, d, { preserveTimestamps: true });
    }
  }
  for (const e of await fsp.readdir(dst, { withFileTypes: true })) {
    if (!seen.has(e.name) && !keep.has(e.name)) await fsp.rm(path.join(dst, e.name), { recursive: true, force: true });
  }
}

/** 32-Bit-Kennung aus den Projektdateien (ohne erzeugte) und weiteren Angaben. */
async function firmwareId(sketch: string, parts: string[]): Promise<number> {
  const h = createHash('sha256');
  for (const p of parts) h.update(p).update('\0');
  const walk = async (d: string, rel: string) => {
    for (const e of (await fsp.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!rel && ['sketch.yaml', 'sketchyard_config.h', 'sketchyard_io.h'].includes(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f, `${rel}${e.name}/`);
      else if (e.isFile()) h.update(`${rel}${e.name}\0`).update(await fsp.readFile(f));
    }
  };
  await walk(sketch, '');
  return parseInt(h.digest('hex').slice(0, 8), 16);
}

function cString(v: string) {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

export function configHeader(def: DeviceDef, defines: Record<string, unknown>, withIo = false): string {
  const lines = [
    '// Generated automatically by Sketchyard – do not edit by hand.',
    '// Values come from the device definition (defines:).',
    '#pragma once',
    '#define SKETCHYARD 1',
    `#define SKETCHYARD_DEVICE ${cString(def.name)}`,
    // Modell des HA-Geräts (Standard der Bibliothek, mit setModel() änderbar)
    `#define SKETCHYARD_BOARD ${cString(def.board.fqbn.split(':')[2] ?? '')}`,
  ];
  for (const [k, v] of Object.entries(defines)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new UserError(tr('define “{name}” is not a valid C name', { name: k }));
    const val = typeof v === 'string' ? cString(v) : typeof v === 'boolean' ? (v ? '1' : '0') : v === null || v === undefined ? '' : String(v);
    lines.push(`#define ${k} ${val}`);
  }
  // Pin-Tabelle (io.NAME) – Pfad relativ zu dieser Datei, klappt auch aus src/ über ../sketchyard_config.h
  if (withIo) lines.push('#include "sketchyard_io.h"');
  return lines.join('\n') + '\n';
}

/**
 * arduino-cli-Profil. `flash` (profileFlashMode): ESP32 auch außerhalb der App im DIO-Modus bauen –
 * 'menu' setzt FlashMode=dio in die FQBN, 'note' schreibt einen Hinweis (Board ohne DIO-Menü).
 */
export function profileYaml(def: DeviceDef, libs: { line: string }[], flash: 'menu' | 'note' | null = null): string {
  const { packager, arch, version } = parseCore(def.board.core);
  const fqbn = flash === 'menu' ? `${fqbnFull(def)}${def.board.options && Object.keys(def.board.options).length ? ',' : ':'}FlashMode=dio` : fqbnFull(def);
  const out = [
    '# Generated automatically by Sketchyard',
    ...(flash === 'note'
      ? [
          '# Note: Sketchyard builds this board in DIO mode (--build-property build.boot=dio and',
          '# build.memory_type=dio_...). Built from here without these, the firmware uses QIO and may',
          '# not start behind a DIO bootloader (e.g. after an OTA from ESPHome or Tasmota).',
        ]
      : []),
    'profiles:',
    '  sketchyard:',
    `    fqbn: ${fqbn}`,
    '    platforms:',
    `      - platform: ${packager}:${arch} (${version})`,
    `        platform_index_url: ${indexUrlFor(def.board.core)}`,
  ];
  if (libs.length) {
    out.push('    libraries:');
    for (const l of libs) out.push(`      - ${l.line}`);
  }
  out.push('default_profile: sketchyard', '');
  return out.join('\n');
}

/** 0.26: OTA-Passwort als !secret angegeben, aber das Secret fehlt/ist leer → Name + ob der Build stoppt (protected). */
export function otaSecretMissing(def: Pick<DeviceDef, 'ota' | 'protected'>, otaPw: unknown): { name: string; stop: boolean } | null {
  const pw = def.ota?.password;
  if (!(pw instanceof Secret) || (otaPw !== undefined && otaPw !== null && otaPw !== '')) return null;
  return { name: pw.name, stop: !!def.protected };
}

/** Gerät für den Build vorbereiten: Projekt spiegeln, sketch.yaml und sketchyard_config.h erzeugen. */
export async function stage(def: DeviceDef, ctx?: Ctx) {
  const src = projectDir(def.project);
  if (!(await exists(path.join(src, `${def.project}.ino`)))) throw new UserError(tr('Project “{name}” has no {file}', { name: def.project, file: `${def.project}.ino` }));
  const sketch = path.join(stageRoot(def.name), 'sketch', def.project);
  const generated = new Set(['sketch.yaml', 'sketchyard_config.h', 'sketchyard_io.h']);
  await mirror(src, sketch, generated);
  // Pin-Tabelle zuerst: Fehler (falscher Pin, doppelt …) stoppen vor dem Kompilieren
  const io = await ioForBuild(def, ctx);
  // Nur die defines brauchen Secrets – ein fehlendes OTA-Passwort soll den Build nicht stoppen
  const defines = await resolveSecrets((def.defines ?? {}) as Record<string, unknown>);
  // OTA-Passwort/-Port aus der Definition, damit der Sketch dasselbe verwendet wie das Flashen
  const otaPw = await resolveSecrets({ p: def.ota?.password }).then((r) => r.p, () => undefined);
  // 0.26: OTA-Passwort als Secret angegeben, aber das Secret fehlt/leer → Firmware hätte kein OTA-Passwort.
  // Geschützte (produktive) Geräte: Build stoppt. Sonst deutliche Warnung im Build-Ergebnis.
  const otaMiss = otaSecretMissing(def, otaPw);
  if (otaMiss?.stop) throw new UserError(tr('Secret “{name}” (OTA password) is missing – protected devices are not built without an OTA password. Create the secret under Settings.', { name: otaMiss.name }));
  if (otaMiss) ctx?.log(tr('WARNING: secret “{name}” (OTA password) is missing – this firmware has NO OTA password. Create the secret under Settings and build again before flashing.', { name: otaMiss.name }));
  const extra: Record<string, unknown> = {};
  if (otaPw !== undefined && otaPw !== null && otaPw !== '') extra.SKETCHYARD_OTA_PASSWORD = String(otaPw);
  if (def.ota?.port) extra.SKETCHYARD_OTA_PORT = def.ota.port;
  // Bausteine: SY_*-Werte und die Geräte-Bibliothek in der festen Version des Geräts
  Object.assign(extra, await blockDefines(def));
  if (mqttAuthMissing(def, (await getSettings()).deviceMqtt)) ctx?.log(tr('WARNING: no MQTT user or password under Settings → Default credentials. The Mosquitto of Home Assistant refuses such devices (not authorised) – the device stays offline.'));
  let libDef = def;
  if (hasBlocks(def)) {
    const id = await ensureLibrary(String(def.sketchyard!.version ?? (await bundledVersion())));
    libDef = { ...def, libraries: [...(def.libraries ?? []), { local: id }] };
    ctx?.log(tr('Blocks: {list} (library {id})', { list: ['network', 'lora', 'lora_gateway', 'ota', 'status', 'logs', 'ha', 'sleep'].filter((k) => def.sketchyard![k as 'ota']).join(', '), id }));
    // Baustein sleep: Taster in HA kommen nur an, solange das Gerät wach ist (nicht retained)
    if (def.sketchyard!.sleep) {
      for (const n of sleepBuildNotes((await projectSources(def.project)).join('\n'), def.sketchyard!.sleep, !!def.sketchyard!.lora)) ctx?.log(n);
    }
    if (def.sketchyard!.lora || def.sketchyard!.lora_gateway) for (const n of loraBuildNotes(extra, !!def.sketchyard!.lora_gateway)) ctx?.log(n);
    if (extra.SY_LORA_GW_CLEAR_BLOCKS) ctx?.log(tr('WARNING: clear block list – once this firmware is flashed, blocked radio devices are accepted again after its first start.'));
    // Bausteine lora/lora_gateway: Funk-Bibliothek in fester Version (eine eingetragene gleichen Namens bleibt)
    if ((def.sketchyard!.lora || def.sketchyard!.lora_gateway) &&!(def.libraries ?? []).some((l) => typeof l === 'string' && l.startsWith('RadioLib@'))) libDef = { ...libDef, libraries: [...(libDef.libraries ?? []), LORA_LIB] };
  } else if (io.needsLib) {
    // Pin-Tabelle ohne Bausteine: Bibliothek nur für io.* (kein Netzwerk, kein OTA-Fenster)
    const id = await ensureLibrary(String(def.sketchyard?.version ?? (await bundledVersion())));
    libDef = { ...def, libraries: [...(def.libraries ?? []), { local: id }] };
    extra.SY_OTA = 0;
    ctx?.log(tr('Pin table without blocks: call io.begin() in setup() and io.loop() in loop() (library {id})', { id }));
  } else if (!(def.libraries ?? []).some((l) => typeof l === 'object' && 'local' in l && /^Sketchyard@/.test(l.local))) {
    // Ohne Bausteine, aber der Code bindet Teile der Geräte-Bibliothek ein (SketchyardHA.h auf dem
    // Mega, SketchyardPLC.h …) → Bibliothek in der mitgelieferten Version dazu
    const code = (await projectSources(def.project)).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');  // ohne Kommentare
    const inc = /^\s*#\s*include\s*[<"](Sketchyard\w*\.h)[>"]/m.exec(code);
    if (inc) {
      const id = await ensureLibrary(String(def.sketchyard?.version ?? (await bundledVersion())));
      libDef = { ...def, libraries: [...(def.libraries ?? []), { local: id }] };
      extra.SY_OTA = 0;
      ctx?.log(tr('Device library without blocks ({inc}): {id}', { inc: inc[1], id }));
    }
  }
  // Sensoren der Pin-Tabelle: fehlende Bibliotheken (Definition von Hand geändert) für diesen Build dazu
  const ioMiss = missingIoLibs(def);
  if (ioMiss.length) {
    libDef = { ...libDef, libraries: [...(libDef.libraries ?? []), ...ioMiss] };
    ctx?.log(tr('Pin table: sensor libraries added (only for this build, they are entered when the table is saved): {list}', { list: ioMiss.join(', ') }));
  }
  const libs = await resolveLibs(libDef, ctx);
  // Eigene Module der Pin-Tabelle (A23): Ordner als dir:-Bibliothek, Inhalt fließt in die Firmware-Kennung
  const own = ownModuleDirs((def.io ?? []).map((i) => i.type));
  for (const o of own) libs.push({ line: `dir: ${o.dir.split(path.sep).join('/')}`, label: `module: ${o.id}` });
  const ownHashes = await Promise.all(own.map((o) => moduleHash(o.dir)));
  // Kennung der Firmware: Reset-fester RAM (Zähler, Safe-Mode-Merker) gilt nur für dieselbe Firmware –
  // nach einem Update kommen Zähler aus dem Flash, ein Safe-Mode-Befehl ist vergessen.
  // Fester Hash über alles, was die Firmware bestimmt – gleiche Quellen = gleiche Kennung, kein Neubau.
  // ESP32: DIO statt QIO, damit die Firmware hinter jedem Bootloader läuft (OTA von ESPHome/Tasmota)
  const buildProps = await flashModeProps(def);
  if (libs.some((l) => /^local: Sketchyard@/.test(l.label))) extra.SY_FW_ID = await firmwareId(sketch, [def.board.core, fqbnFull(def), io.header, JSON.stringify(defines), JSON.stringify(extra), ...libs.map((l) => l.line), ...ownHashes, ...buildProps]);
  await writeIfChanged(path.join(sketch, 'sketch.yaml'), profileYaml(def, libs, await profileFlashMode(def, buildProps)));
  await writeIfChanged(path.join(sketch, 'sketchyard_io.h'), io.header || '// No pin table\n#pragma once\n');
  await writeIfChanged(path.join(sketch, 'sketchyard_config.h'), configHeader(def, { ...extra, ...defines }, !!io.header));
  return { sketch, buildPath: path.join(stageRoot(def.name), 'cache'), libs, buildProps };
}

const DIAG = /^(.*?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.*)$/;

/** arduino-cli: „Error downloading library X@1.2.3...“ / „X@1.2.3 Download failed: …“ → „X@1.2.3“. */
export function libDownloadFailed(line: string): string | undefined {
  const m = /^Error downloading library (.+?)\.{0,3}$/.exec(line.trim()) ?? /^(\S(?:.*\S)?@[\w.+-]+) Download failed:/.exec(line.trim());
  return m?.[1];
}

/**
 * trial (M7 Core-Updates, 1.1.3 Geräte-Bibliothek): Probebau mit einer anderen Core- bzw. Bibliotheks-Version,
 * ohne die Definition vorher zu ändern. Nur wenn der Bau klappt, ruft der Job accept() (stellt die Definition um)
 * und speichert die Firmware; schlägt er fehl, bleibt das Gerät unverändert (auch lastBuild).
 */
export interface Trial {
  core?: string;
  lib?: string;
  title: string;
  accept: () => Promise<void>;
}

/** Bau mit der mitgelieferten Geräte-Bibliothek; klappt er, steht sie danach auch in der Definition. */
export async function startLibBuild(device: string): Promise<Job> {
  const def = await loadDevice(device);
  const lib = await bundledVersion();
  const old = def.sketchyard?.version === undefined ? undefined : String(def.sketchyard.version);
  if (!hasBlocks(def) || !old || compareVersions(old, lib) >= 0) return startBuild(device); // nichts umzustellen
  return startBuild(device, {
    lib,
    title: `Build ${device} (Sketchyard ${old} → ${lib})`,
    accept: async () => void (await patchDevice(device, (doc) => void doc.setIn(['sketchyard', 'version'], lib))),
  });
}

export function startBuild(device: string, trial?: Trial): Job {
  return jobs.start('build', trial?.title ?? `Build ${device}`, { device, lock: ['cli'] }, async (ctx) => {
    const saved = await loadDevice(device);
    const def: DeviceDef = {
      ...saved,
      ...(trial?.core ? { board: { ...saved.board, core: trial.core } } : {}),
      ...(trial?.lib ? { sketchyard: { ...saved.sketchyard, version: trial.lib } } : {}),
    };
    // Core oder Geräte-Bibliothek, so steht es im Log
    const tried = { core: trial?.core ?? `Sketchyard@${trial?.lib}`, old: trial?.core ? saved.board.core : `Sketchyard@${saved.sketchyard?.version}` };
    if (trial) ctx.log(tr('Trial build with {core} – the device definition is only changed if it succeeds.', { core: tried.core }));
    const bad = knownBadFor(def.board.core, def);
    if (bad) ctx.log(tr('WARNING: {core} is known to be problematic – {why}', { core: def.board.core, why: bad }));
    ctx.log(tr('Device {name}: project {project}, {fqbn} (core {core})', { name: def.name, project: def.project, fqbn: fqbnFull(def), core: def.board.core }));
    if (def.board.fqbn.startsWith('rp2040:') && /_0$/.test(def.board.options?.flash ?? ''))
      ctx.log(tr('WARNING: flash option without file system – with this firmware the device can no longer do OTA afterwards. Flashing is blocked.'));
    await ensureCoreDefs(def.board.core, ctx);
    await prepareToolset(def, ctx);
    const { sketch, buildPath, libs, buildProps } = await stage(def, ctx);
    if (buildProps.length) ctx.log(tr('Flash mode: DIO (runs behind any bootloader, also after OTA from ESPHome/Tasmota)'));
    // Verlauf: Stand der Quellen festhalten (Eintrag erst nach dem Flashen); Fehler stoppen den Bau nie
    const snap = await snapshotForBuild(def.project).catch((e: Error) => ({ tree: undefined, note: `${tr('History:')} ${e.message.split('\n')[0]}` }));
    if (snap.note) ctx.log(snap.note);
    if (libs.length) ctx.log(tr('Libraries: {list}', { list: libs.map((l) => l.label).join(', ') }));
    const diags: Diagnostic[] = [];
    let flashBytes: number | undefined;
    let flashMax: number | undefined;
    let ramBytes: number | undefined;
    const prefix = path.resolve(sketch) + path.sep;
    const toProject = (f: string) => {
      const abs = path.resolve(f);
      if (abs.startsWith(prefix)) return abs.slice(prefix.length).split(path.sep).join('/');
      return f;
    };
    ctx.log(tr('Compiling …'));
    const t0 = Date.now();
    const libFail = new Set<string>();
    const r = await cli(['compile', '--profile', 'sketchyard', '--build-path', buildPath, '--jobs', '0', '--warnings', 'default', ...buildProps.flatMap((b) => ['--build-property', b]), sketch], {
      onLine: (line) => {
        // Download-Fortschritt von arduino-cli nicht zeilenweise ins Log
        const dl = /^(.+?)\s+([\d.]+ [KMG]?i?B) \/ ([\d.]+ [KMG]?i?B)\s+([\d.]+)%/.exec(line);
        if (dl) {
          ctx.progress(Number(dl[4]), 100, dl[1]);
          return;
        }
        const lf = libDownloadFailed(line);
        if (lf) libFail.add(lf);
        const m = DIAG.exec(line);
        if (m && !line.startsWith('In file included')) {
          const sev = m[4] === 'warning' ? 'warning' : m[4] === 'note' ? 'note' : 'error';
          const file = toProject(m[1]);
          diags.push({ file, line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined, severity: sev, message: m[5] });
          ctx.log(`${file}:${m[2]}${m[3] ? ':' + m[3] : ''}: ${m[4]}: ${m[5]}`);
          return;
        }
        const s = /Sketch uses (\d+) bytes .*Maximum is (\d+) bytes/.exec(line);
        if (s) {
          flashBytes = Number(s[1]);
          flashMax = Number(s[2]);
        }
        const g = /Global variables use (\d+) bytes/.exec(line);
        if (g) ramBytes = Number(g[1]);
        // ESP8266 meldet die Größen in eigenem Format
        const ef = /Code in flash.*used (\d+) \/ (\d+) bytes/.exec(line);
        if (ef && flashBytes === undefined) {
          flashBytes = Number(ef[1]);
          flashMax = Number(ef[2]);
        }
        const er = /Variables and constants in RAM.*used (\d+) \//.exec(line);
        if (er && ramBytes === undefined) ramBytes = Number(er[1]);
        ctx.log(line.split(prefix).join(''));
      },
    });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    // arduino-cli kompiliert weiter, wenn eine Profil-Bibliothek nicht geladen werden kann (z. B. offline) –
    // dann fehlt sie still bzw. es kommt nur „xyz.h: No such file“ → als Fehler mit klarem Hinweis
    if (libFail.size) ctx.log(`${tr('NOTE:')} ${tr('Library {list} could not be downloaded (no network?). Build once with network, or go back to the version used before (tab “Libraries”).', { list: [...libFail].join(', ') })}`);
    if (r.code !== 0 || libFail.size) {
      const out = r.out + r.err;
      if (out.includes('{runtime.tools.')) ctx.log(tr('NOTE: a tool is missing. Set “board: all_tools: true” in the device definition and build again.'));
      // Code nutzt io.*, das Gerät hat aber keine Pin-Tabelle → verständlicher als der Compiler-Fehler
      const noIo = !def.io?.length && diags.some((d) => d.severity === 'error' && /'io' (was not declared|has not been declared)/.test(d.message));
      const hint = noIo ? ` – ${tr('the code uses io.… (pin table), but this device has none. Enter the pins in the tab “I/O” (names as in the code)')}` : libFail.size ? ` – ${tr('library {list} not downloaded', { list: [...libFail].join(', ') })}` : '';
      if (noIo) { const h = hint.slice(3); ctx.log(`${tr('NOTE:')} ${h[0].toUpperCase()}${h.slice(1)}`); }
      if (trial) ctx.log(tr('Trial build failed – the device stays on {core}.', { core: tried.old }));
      else await updateState(device, (s) => (s.lastBuild = { id: '', at: Date.now(), ok: false, version: String(def.defines?.FW_VERSION ?? '') || undefined }));
      const nErr = diags.filter((d) => d.severity === 'error').length;
      const err = new Error(tr('Build failed after {s} s', { s: secs }) + (nErr ? ` (${tr('{n} errors', { n: nErr })})` : '') + hint);
      ctx.job.result = { diags };
      throw Object.assign(err, { diags });
    }
    ctx.log(tr('Done in {s} s', { s: secs }));
    if (trial) {
      await trial.accept();
      ctx.log(tr('Trial build OK – the device now uses {core} (before: {old}).', tried));
    }
    const otaSpace = await esp8266OtaSpace(def);
    const lib = libs.map((l) => /^local: Sketchyard@(.+)$/.exec(l.label)?.[1]).find(Boolean);
    const meta = await saveFirmware(def, buildPath, { flashBytes, flashMax, ramBytes, ...(otaSpace ? { otaSpace } : {}), ...(lib ? { lib } : {}) }, snap.tree);
    if (esp8266OtaTooBig(meta)) ctx.log(`${tr('NOTE:')} ${esp8266OtaText(meta)}`);
    ctx.log((meta.version ? tr('Firmware {id} saved (version {v}): {files}', { id: meta.id, v: meta.version, files: meta.files.join(', ') }) : tr('Firmware {id} saved: {files}', { id: meta.id, files: meta.files.join(', ') })));
    await updateState(device, (s) => (s.lastBuild = { id: meta.id, at: Date.now(), ok: true, version: meta.version }));
    // 0.26.1: welches OTA-Passwort in dieser Firmware steckt (für den Passwortwechsel per OTA, nie im Log)
    await rememberBuild(device, meta.id, await resolveSecrets({ p: def.ota?.password }).then((r) => r.p, () => undefined));
    // A31: „Sperrliste leeren“ bleibt an, bis eine Firmware damit geflasht oder heruntergeladen ist (clearBlocksDelivered)
    if (meta.clearBlocks) ctx.log(tr('Clear block list: firmware {id} empties the block list once at its first start – it takes effect when you flash it. The option stays on until a firmware with it is flashed or downloaded.', { id: meta.id }));
    return { diags, firmware: meta };
  });
}

/** ESP8266: Sektor-gerundete Größe – laufende + neue Firmware müssen vor das Dateisystem passen.
 *  running = Größe der Firmware auf dem Gerät (bekannt aus dem letzten Flash), sonst gleich groß wie die neue angenommen. */
export function esp8266OtaTooBig(fw: Pick<FirmwareMeta, 'otaSpace' | 'binBytes'>, running?: number): boolean {
  if (!fw.otaSpace || !fw.binBytes) return false;
  const sec = (n: number) => Math.ceil(n / 4096) * 4096;
  return sec(running || fw.binBytes) + sec(fw.binBytes) > fw.otaSpace;
}
export function esp8266OtaText(fw: Pick<FirmwareMeta, 'otaSpace' | 'binBytes'>): string {
  return tr('ESP8266: firmware ({fw} KB) is too large for OTA with this flash layout – the running and the new firmware must fit together into {space} KB in front of the file system. Flash via USB, or choose a flash size option with a smaller file system.', {
    fw: Math.round((fw.binBytes ?? 0) / 1024),
    space: Math.round((fw.otaSpace ?? 0) / 1024),
  });
}

async function saveFirmware(def: DeviceDef, buildPath: string, size: { flashBytes?: number; flashMax?: number; ramBytes?: number; otaSpace?: number; lib?: string }, tree?: string): Promise<FirmwareMeta> {
  const id = stamp();
  const dir = path.join(firmwareDir(def.name), id);
  await ensureDir(dir);
  const base = `${def.project}.ino`;
  const files: string[] = [];
  for (const ext of ['bin', 'uf2', 'hex', 'elf']) {
    const f = path.join(buildPath, `${base}.${ext}`);
    if (await exists(f)) {
      await fsp.copyFile(f, path.join(dir, `firmware.${ext}`));
      files.push(`firmware.${ext}`);
    }
  }
  // ESP32: Bootloader/Partitionen für die Erstinstallation
  for (const extra of [`${base}.bootloader.bin`, `${base}.partitions.bin`, `${base}.merged.bin`]) {
    const f = path.join(buildPath, extra);
    if (await exists(f)) {
      await fsp.copyFile(f, path.join(dir, extra.replace(base, 'firmware')));
      files.push(extra.replace(base, 'firmware'));
    }
  }
  if (!files.includes('firmware.bin') && !files.includes('firmware.hex')) throw new Error(tr('The build delivered no .bin/.hex'));
  // AVR liefert nur .hex – für OTA (ArduinoOTA/JAndrassy) wird die .bin gebraucht
  if (!files.includes('firmware.bin')) {
    await fsp.writeFile(path.join(dir, 'firmware.bin'), hexToBin(await fsp.readFile(path.join(dir, 'firmware.hex'), 'utf8')));
    files.push('firmware.bin');
  }
  const main = path.join(dir, files.includes('firmware.bin') ? 'firmware.bin' : 'firmware.hex');
  const meta: FirmwareMeta = {
    id,
    device: def.name,
    project: def.project,
    version: def.defines?.FW_VERSION !== undefined ? String(def.defines.FW_VERSION) : undefined,
    core: def.board.core,
    fqbn: fqbnFull(def),
    ...size,
    binBytes: (await fsp.stat(main)).size,
    builtAt: new Date().toISOString(),
    files,
    sha256: await hashFile(main),
    md5: await hashFile(main, 'md5'),
    ...(tree ? { tree } : {}),
    ...(def.sketchyard?.sleep ? { sleep: def.sketchyard.sleep } : {}),
    // loraGatewayDefines lehnt clear_blocks mit net_key ab – hier also gleichbedeutend mit SY_LORA_GW_CLEAR_BLOCKS
    ...(def.sketchyard?.lora_gateway?.clear_blocks ? { clearBlocks: true } : {}),
  };
  await writeJson(path.join(dir, 'meta.json'), meta);
  await pruneFirmware(def.name);
  return meta;
}

/**
 * A31 (N1): „Sperrliste leeren“ erst ausschalten, wenn eine Firmware damit geflasht (OTA, USB, Browser) oder
 * heruntergeladen wurde – ein Probe-Bau allein schaltet nichts aus. Nie ein Fehler für den Flash/Download.
 */
export async function clearBlocksDelivered(device: string, fwId: string, log?: (s: string) => void): Promise<boolean> {
  try {
    const meta = (await listFirmware(device)).find((f) => f.id === fwId);
    if (!meta?.clearBlocks) return false;
    if (!(await loadDevice(device))?.sketchyard?.lora_gateway?.clear_blocks) return false;
    await patchDevice(device, (doc) => void doc.deleteIn(['sketchyard', 'lora_gateway', 'clear_blocks']));
    log?.(tr('Clear block list: firmware {id} with this option was handed over – the option is switched off for the next build.', { id: fwId }));
    return true;
  } catch (e) {
    log?.(`${tr('Clear block list:')} ${(e as Error).message.split('\n')[0]}`);
    return false;
  }
}

export async function listFirmware(device: string): Promise<FirmwareMeta[]> {
  const dir = firmwareDir(device);
  if (!(await exists(dir))) return [];
  const out: FirmwareMeta[] = [];
  for (const e of await fsp.readdir(dir)) {
    const m = await readJson<FirmwareMeta | null>(path.join(dir, e, 'meta.json'), null);
    if (m) out.push(m);
  }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}

/** Die letzten Stände behalten; der zuletzt geflashte bleibt immer (zum Zurückgehen). */
async function pruneFirmware(device: string) {
  const list = await listFirmware(device);
  const flashed = installedOf((await getState())[device])?.id;
  let kept = 0;
  for (const f of list) {
    if (kept < KEEP_FIRMWARE || f.id === flashed) {
      kept++;
      continue;
    }
    await fsp.rm(path.join(firmwareDir(device), f.id), { recursive: true, force: true });
  }
}
