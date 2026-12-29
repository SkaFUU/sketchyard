// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * M7 „Alle aktualisieren“: mehrere Geräte bauen und per OTA flashen.
 *
 * Regeln (fest, nicht abschaltbar):
 * - Zuerst werden alle gewählten Geräte gebaut, erst dann wird geflasht. Ein Baufehler → nichts wird geflasht.
 * - „Erst ein Gerät, dann der Rest“ (Standard an): das erste Gerät wird geflasht und muss sich danach
 *   wieder melden (ohne Safe-Mode), sonst bleibt der Rest unberührt.
 * - OTA läuft nie parallel: ein Gerät nach dem anderen, und nur ein Sammel-Update gleichzeitig.
 * - Gar nicht in der Liste: geschützte Geräte, Geräte ohne OTA (nur USB), Mega & Co. mit HTTP-OTA,
 *   LoRa-Geräte und LoRa-Gateways. ESPHome-Geräte kennt Sketchyard ohnehin nicht (keine Gerätedefinition).
 */
import { startBuild, startLibBuild, type FirmwareMeta } from './build.js';
import { ping, refreshNow, resolveHost, status } from './discovery.js';
import { runtime } from './devstate.js';
import { otaMethod, setBulkDevices, startFlash } from './flash.js';
import { tr } from './i18n.js';
import { jobs, type Ctx, type Job } from './jobs.js';
import { libUpdateFor, type LibUpdate } from './libchanges.js';
import { mqttState } from './mqtt.js';
import { listDevices, loadDevice, type DeviceDef } from './store.js';
import { UserError } from './util.js';

export type BulkBlock = 'protected' | 'usb' | 'http-ota' | 'no-host' | 'lora';

/** Warum ein Gerät nie im Sammel-Update steht (undefined = darf). Feste Sperre, auch serverseitig geprüft. */
export function bulkBlocked(def: DeviceDef): BulkBlock | undefined {
  if (def.protected) return 'protected';
  if (def.sketchyard?.lora || def.sketchyard?.lora_gateway) return 'lora';
  const m = otaMethod(def);
  if (m === 'none') return 'usb';
  if (m === 'http') return 'http-ota';
  if (!def.ota?.host) return 'no-host';
  return undefined;
}

export interface BulkCandidate {
  name: string;
  friendlyName?: string;
  online: boolean;
  version?: string;
  busy: boolean;
  /** neuere Geräte-Bibliothek mit Änderungen für dieses Gerät */
  libUpdate?: LibUpdate;
}

/** Geräte, die im Sammel-Update erscheinen dürfen (gesperrte fehlen ganz). */
export async function bulkCandidates(): Promise<BulkCandidate[]> {
  const out: BulkCandidate[] = [];
  for (const e of await listDevices()) {
    const d = e.def;
    if (!d || bulkBlocked(d)) continue;
    out.push({
      name: d.name,
      friendlyName: d.friendly_name?.trim() || undefined,
      online: !!status.get(d.name)?.online,
      version: d.defines?.FW_VERSION !== undefined ? String(d.defines.FW_VERSION) : undefined,
      busy: jobs.jobs.some((j) => j.device === d.name && (j.state === 'queued' || j.state === 'running')),
      libUpdate: await libUpdateFor(d),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

let cancelRequested = false;
export const bulkActive = () => jobs.jobs.find((j) => j.kind === 'update-all' && (j.state === 'queued' || j.state === 'running'));

export function cancelUpdateAll(): boolean {
  if (!bulkActive()) return false;
  cancelRequested = true;
  return true;
}

/** Prüft die Auswahl, bevor die Aufgabe startet (Fehler direkt an die Oberfläche). */
export async function checkSelection(names: unknown): Promise<string[]> {
  if (!Array.isArray(names) || !names.length) throw new UserError(tr('No device selected'));
  const list = [...new Set(names.map(String))];
  if (bulkActive()) throw new UserError(tr('An update of several devices is already running'));
  for (const n of list) {
    const def = await loadDevice(n);
    if (bulkBlocked(def)) throw new UserError(tr('“{name}” is excluded from “Update all”', { name: n }));
    if (jobs.jobs.some((j) => j.device === n && (j.state === 'queued' || j.state === 'running'))) throw new UserError(tr('A job for {name} is still running', { name: n }));
  }
  return list;
}

type Outcome = { name: string; result: 'flashed' | 'failed' | 'offline' | 'not-flashed' | 'cancelled'; note?: string };

/** Wartet, bis sich ein frisch geflashtes Gerät wieder meldet (Status-Bericht ohne Safe-Mode, sonst Ping). */
async function cameBack(def: DeviceDef, since: number, ctx: Ctx, timeoutMs = 180000): Promise<boolean> {
  const viaReport = !!def.sketchyard?.status && mqttState.connected;
  ctx.log(viaReport ? tr('Waiting for {name} to report back (up to {s} s) …', { name: def.name, s: timeoutMs / 1000 }) : tr('Waiting for {name} to answer a ping (up to {s} s) …', { name: def.name, s: timeoutMs / 1000 }));
  const end = Date.now() + timeoutMs;
  // Neustart abwarten, sonst antwortet das Gerät noch vor dem Neustart
  for (let w = 0; w < 10 && !cancelRequested; w++) await new Promise((r) => setTimeout(r, 1000));
  while (Date.now() < end) {
    if (cancelRequested) return false;
    if (viaReport) {
      const rt = runtime.get(def.name);
      if (rt?.reportAt && rt.reportAt > since && rt.report) {
        if (rt.report.safe_mode) {
          ctx.log(tr('{name} is in safe mode after the flash.', { name: def.name }));
          return false;
        }
        ctx.log(tr('{name} is back (version {v}).', { name: def.name, v: rt.report.version ?? '?' }));
        return true;
      }
    } else {
      const ip = await resolveHost(def.ota!.host!);
      if (ip && (await ping(ip))) {
        ctx.log(tr('{name} answers again.', { name: def.name }));
        return true;
      }
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  ctx.log(tr('{name} did not report back in time.', { name: def.name }));
  return false;
}

/** lib: Geräte mit Hinweis „neue Geräte-Bibliothek“ damit bauen (die anderen behalten ihre Version) */
export function startUpdateAll(names: string[], firstAlone = true, first?: string, lib = false): Job {
  cancelRequested = false;
  // gewähltes Erstgerät nach vorn (Vorgabe: das erste der Liste)
  if (first !== undefined) {
    if (!names.includes(first)) throw new UserError(tr('First device “{name}” is not among the selected devices', { name: first }));
    names = [first, ...names.filter((n) => n !== first)];
  }
  // Geräte im Sammel-Update sind für Einzel-Flashes gesperrt, bis es fertig ist
  setBulkDevices(names);
  return jobs.start('update-all', names.length === 1 ? tr('Update 1 device') : tr('Update {n} devices', { n: names.length }), { lock: ['update-all'] }, (ctx) => runUpdateAll(ctx, names, firstAlone, lib).finally(() => setBulkDevices()));
}

async function runUpdateAll(ctx: Ctx, names: string[], firstAlone: boolean, lib: boolean) {
  const total = names.length * 2;
  const outcome: Outcome[] = [];
  ctx.log(tr('Devices: {list}', { list: names.join(', ') }));
  ctx.log(firstAlone ? tr('Order: build all → flash the first device → check → flash the rest one by one.') : tr('Order: build all → flash one by one.'));

  // 1) Alle bauen – ein Fehler, und nichts wird geflasht
  const fw = new Map<string, string>();
  for (const [i, n] of names.entries()) {
    if (cancelRequested) throw new UserError(tr('Cancelled before flashing – nothing was flashed.'));
    ctx.progress(i, total, tr('Building {name}', { name: n }));
    ctx.log(tr('— Build {name}', { name: n }));
    const newLib = lib && (await libUpdateFor(await loadDevice(n)))?.pinned;
    const b = await jobs.wait(newLib ? await startLibBuild(n) : startBuild(n));
    if (b.state === 'failed') throw new UserError(tr('Build of {name} failed – nothing was flashed. {err}', { name: n, err: b.error ?? '' }));
    fw.set(n, (b.result as { firmware: FirmwareMeta }).firmware.id);
  }
  if (cancelRequested) throw new UserError(tr('Cancelled before flashing – nothing was flashed.'));
  ctx.log(tr('All {n} builds OK.', { n: names.length }));

  // 2) Flashen, eines nach dem anderen
  await refreshNow().catch(() => undefined);
  let checked = !firstAlone;
  let stop: string | undefined;
  for (const [i, n] of names.entries()) {
    if (stop || cancelRequested) {
      outcome.push({ name: n, result: cancelRequested ? 'cancelled' : 'not-flashed' });
      continue;
    }
    ctx.progress(names.length + i, total, tr('Flashing {name}', { name: n }));
    const def = await loadDevice(n);
    if (bulkBlocked(def)) {
      // Definition hat sich während des Laufs geändert (z. B. jetzt geschützt)
      outcome.push({ name: n, result: 'not-flashed', note: tr('excluded') });
      continue;
    }
    if (!status.get(n)?.online) {
      ctx.log(tr('— {name} is offline – skipped.', { name: n }));
      outcome.push({ name: n, result: 'offline' });
      continue;
    }
    ctx.log(tr('— Flash {name}', { name: n }));
    const f = await jobs.wait(startFlash(n, fw.get(n), { source: 'ui', bulk: true }));
    if (f.state === 'failed') {
      outcome.push({ name: n, result: 'failed', note: f.error });
      if (!checked) stop = tr('The first device failed – the others were not flashed.');
      continue;
    }
    if (!checked) {
      if (!(await cameBack(def, f.endedAt ?? Date.now(), ctx))) {
        // Abbruch während der Prüfung: geflasht ist es, nur die Prüfung fehlt – kein Fehlschlag
        if (cancelRequested) {
          outcome.push({ name: n, result: 'flashed', note: tr('check cancelled') });
          continue;
        }
        outcome.push({ name: n, result: 'failed', note: tr('did not report back after the flash') });
        stop = tr('The first device did not come back properly – the others were not flashed.');
        continue;
      }
      checked = true;
    }
    outcome.push({ name: n, result: 'flashed' });
  }

  const label: Record<Outcome['result'], string> = {
    flashed: tr('flashed'),
    failed: tr('failed'),
    offline: tr('offline – skipped'),
    'not-flashed': tr('not flashed'),
    cancelled: tr('cancelled'),
  };
  ctx.log(tr('Summary:'));
  for (const o of outcome) ctx.log(`  ${o.name}: ${label[o.result]}${o.note ? ` (${o.note})` : ''}`);
  if (stop) ctx.log(stop);
  const bad = outcome.filter((o) => o.result === 'failed').length;
  if (bad || stop || cancelRequested) {
    const e = new UserError(stop ?? (cancelRequested ? tr('Cancelled – the remaining devices were not flashed.') : tr('{n} of {total} devices failed', { n: bad, total: names.length })));
    ctx.job.result = { devices: outcome };
    throw e;
  }
  return { devices: outcome };
}
