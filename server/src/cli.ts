// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { ARDUINO, CLI_VERSION, P } from './config.js';
import type { Ctx } from './jobs.js';
import { download, ensureDir, exists, run, singleflight, writeIfChanged, type RunOptions } from './util.js';
import { tr } from './i18n.js';

/**
 * Eigene Kopie von arduino-cli (GPL-3.0 – wird nur als Programm aufgerufen, nie eingebunden)
 * mit eigener Konfiguration im Datenordner der App.
 */
const exe = process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli';
export const cliPath = () => process.env.SKETCHYARD_ARDUINO_CLI || path.join(P.bin, exe);

function cliAsset(): string {
  const arch = os.arch();
  if (process.platform === 'win32') return `arduino-cli_${CLI_VERSION}_Windows_64bit.zip`;
  if (process.platform === 'linux') {
    if (arch === 'x64') return `arduino-cli_${CLI_VERSION}_Linux_64bit.tar.gz`;
    if (arch === 'arm64') return `arduino-cli_${CLI_VERSION}_Linux_ARM64.tar.gz`;
    if (arch === 'arm') return `arduino-cli_${CLI_VERSION}_Linux_ARMv7.tar.gz`;
  }
  if (process.platform === 'darwin') return `arduino-cli_${CLI_VERSION}_macOS_${arch === 'arm64' ? 'ARM64' : '64bit'}.tar.gz`;
  throw new Error(tr('No arduino-cli for {p}', { p: `${process.platform}/${arch}` }));
}

export function ensureCli(ctx?: Ctx): Promise<string> {
  return singleflight('cli', async () => {
    await writeConfig();
    const p = cliPath();
    if (await exists(p)) return p;
    const asset = cliAsset();
    const archive = path.join(P.bin, asset);
    ctx?.log(tr('Loading arduino-cli {v} …', { v: CLI_VERSION }));
    await download(`https://downloads.arduino.cc/arduino-cli/${asset}`, archive, {
      onProgress: (d, t) => ctx?.progress(d, t, 'arduino-cli'),
    });
    if (asset.endsWith('.zip')) {
      new AdmZip(archive).extractEntryTo(exe, P.bin, false, true);
    } else {
      const r = await run('tar', ['-xzf', archive, '-C', P.bin, exe]);
      if (r.code !== 0) throw new Error(tr('Unpacking arduino-cli failed: {err}', { err: r.err }));
      await fsp.chmod(p, 0o755);
    }
    await fsp.rm(archive, { force: true });
    ctx?.log(tr('arduino-cli ready'));
    return p;
  });
}

async function writeConfig() {
  for (const d of [ARDUINO.data, ARDUINO.user, ARDUINO.downloads]) await ensureDir(d);
  const fwd = (p: string) => p.split(path.sep).join('/');
  await writeIfChanged(
    ARDUINO.config,
    [
      '# Generated automatically by Sketchyard',
      'directories:',
      `  data: ${fwd(ARDUINO.data)}`,
      `  user: ${fwd(ARDUINO.user)}`,
      `  downloads: ${fwd(ARDUINO.downloads)}`,
      'locale: en',
      'updater:',
      '  enable_notification: false',
      'build_cache:',
      '  compilations_before_purge: 20',
      '',
    ].join('\n'),
  );
}

/** arduino-cli mit der App-Konfiguration aufrufen. */
export async function cli(args: string[], o: RunOptions = {}) {
  const p = await ensureCli();
  const all = ['--config-file', ARDUINO.config, '--no-color', ...args];
  // Tests: Ersatzprogramm als Skript (SKETCHYARD_ARDUINO_CLI=….mjs)
  return p.endsWith('.mjs') ? run(process.execPath, [p, ...all], o) : run(p, all, o);
}
