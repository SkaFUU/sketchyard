// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');

test('Versionen gleich: App, HA-App, Geräte-Bibliothek (library.properties und sy/version.h)', () => {
  const app = JSON.parse(read('package.json')).version as string;
  const found = {
    'server/package.json': JSON.parse(read('server/package.json')).version,
    'web/package.json': JSON.parse(read('web/package.json')).version,
    'ha-app/sketchyard/config.yaml': /^version:\s*"([^"]+)"/m.exec(read('ha-app/sketchyard/config.yaml'))?.[1],
    'library.properties': /^version=(.+)$/m.exec(read('device-lib/Sketchyard/library.properties'))?.[1]?.trim(),
    'sy/version.h': /SKETCHYARD_LIB_VERSION "([^"]+)"/.exec(read('device-lib/Sketchyard/src/sy/version.h'))?.[1],
  };
  for (const [f, v] of Object.entries(found)) assert.equal(v, app, f);
});
