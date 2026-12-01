import fsp from 'node:fs/promises';
import path from 'node:path';
import { firmwareDir, fqbnFull, listFirmware, type FirmwareMeta } from './build.js';
import { resolveHost } from './discovery.js';
import { espota } from './espota.js';
import { jobs, type Job } from './jobs.js';
import { loadDevice, resolveSecrets, updateState, type DeviceDef } from './store.js';
import { UserError } from './util.js';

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
  }
  return problems;
}

export function startFlash(device: string, fwId?: string): Job {
  return jobs.start('flash', `Flash ${device}`, { device, lock: [`flash:${device}`] }, async (ctx) => {
    const def = await resolveSecrets(await loadDevice(device));
    const ota = def.ota ?? {};
    if (ota.method === 'none') throw new UserError('Für dieses Gerät ist kein OTA eingestellt');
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
    await espota({
      host: ip,
      port,
      password: ota.password !== undefined && ota.password !== null ? String(ota.password) : undefined,
      data,
      log: (s) => ctx.log(s),
      onProgress: (s, t) => ctx.progress(s, t, 'Übertragen'),
    }).catch(async (e) => {
      await updateState(device, (s) => (s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: false }));
      throw e;
    });
    await updateState(device, (s) => (s.lastFlash = { id: fw.id, version: fw.version, at: Date.now(), ok: true }));
    ctx.log('Flash erfolgreich');
    return { firmware: fw.id };
  });
}

export function defaultOtaPort(def: DeviceDef): number {
  const [packager, arch] = def.board.fqbn.split(':');
  if (packager === 'rp2040') return 2040;
  if (arch === 'esp32') return 3232;
  if (arch === 'esp8266') return 8266;
  return 8266;
}
