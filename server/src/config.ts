// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Port der App. Muss fest bleiben: die URL der Paket-Indizes (siehe packages.ts) enthält ihn,
 *  und arduino-cli installiert einen Core neu, wenn sich die Index-URL ändert. */
export const PORT = Number(process.env.SKETCHYARD_PORT || 6062);
export const HOST = process.env.SKETCHYARD_HOST || '0.0.0.0';

function defaultDataDir(): string {
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || os.homedir(), 'Sketchyard');
  if (fs.existsSync('/data')) return '/data'; // HA-App
  return path.join(os.homedir(), '.local', 'share', 'sketchyard');
}

export const DATA = path.resolve(process.env.SKETCHYARD_DATA || defaultDataDir());

export const P = {
  projects: path.join(DATA, 'projects'),
  devices: path.join(DATA, 'devices'),
  secrets: path.join(DATA, 'secrets.yaml'),
  /** 0.26.1: OTA-Passwort in der Firmware auf dem Gerät (Passwortwechsel per OTA) – nie API/MCP/Export */
  otaAuth: path.join(DATA, 'ota-auth.json'),
  libraries: path.join(DATA, 'libraries'),
  firmware: path.join(DATA, 'firmware'),
  builds: path.join(DATA, 'builds'),
  indexes: path.join(DATA, 'indexes'),
  cores: path.join(DATA, 'cores'),
  bin: path.join(DATA, 'bin'),
  arduino: path.join(DATA, 'arduino'),
  settings: path.join(DATA, 'settings.json'),
  state: path.join(DATA, 'state.json'),
};

/** Eigene arduino-cli-Verzeichnisse – die Arduino-IDE-Installation wird nie angefasst. */
export const ARDUINO = {
  config: path.join(P.arduino, 'arduino-cli.yaml'),
  data: path.join(P.arduino, 'data'),
  user: path.join(P.arduino, 'user'),
  downloads: path.join(P.arduino, 'downloads'),
  internal: path.join(P.arduino, 'data', 'internal'),
};

export const INDEX_BASE = `http://127.0.0.1:${PORT}/pkgindex`;
export const CLI_VERSION = '1.6.0';
export const KEEP_FIRMWARE = 5;
/** Version aus package.json (Repo oder HA-App), damit sie nur an einer Stelle steht. */
function readVersion(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const p of [path.resolve(here, '..', '..', 'package.json'), path.resolve(here, '..', 'package.json')]) {
    try {
      const v = JSON.parse(fs.readFileSync(p, 'utf8')).version;
      if (v) return v;
    } catch {
      /* weiter */
    }
  }
  return '0.0.0';
}
export const APP_VERSION = readVersion();
