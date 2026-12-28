// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Tests prüfen die deutschen Meldungen (deckt die Übersetzung mit ab); generierte Dateien bleiben Englisch.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setBackgroundLang } from '../src/i18n.js';
setBackgroundLang('de');

// Datenordner der Testdatei (mkdtemp „sy-…“) am Ende löschen – auch bei --test-force-exit, das after() überspringt
process.on('exit', () => {
  const d = process.env.SKETCHYARD_DATA;
  if (!d || path.dirname(path.resolve(d)) !== path.resolve(os.tmpdir()) || !path.basename(d).startsWith('sy-')) return;
  try {
    fs.rmSync(d, { recursive: true, force: true });
  } catch {
    /* noch offen – bleibt liegen */
  }
});
