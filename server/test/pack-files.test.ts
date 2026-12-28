// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 1.1: Packskript – nur versionierte Dateien und bekannte Build-Ausgaben kommen ins Paket.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
// @ts-expect-error – Werkzeug ohne Typen
import { APP_PATHS, assertExact, buildOutputs, changed, filesIn, strayCode, tracked } from '../../tools/pack-files.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-pack-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const put = (f: string, s = 'x') => {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), s);
};
const git = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8' });
const skip = git('--version').status !== 0 && 'git fehlt';

test('Packen: unversionierte Dateien bleiben draußen oder brechen ab', { skip }, () => {
  for (const f of ['device-lib/Lib/src/a.h', 'device-lib/Lib/test/a_test.cpp', 'server/src/main.ts', 'server/src/modules/m.json', 'web/public/icon.svg']) put(f);
  put('.gitignore', 'dist/\n');
  assert.equal(git('init', '-q').status, 0);
  git('add', '-A');
  assert.equal(git('commit', '-q', '-m', 't').status, 0);

  // Testprogramm im Arbeitsordner: nicht in der Liste
  put('device-lib/Lib/test/a_test');
  assert.deepEqual(tracked(root, APP_PATHS), ['device-lib/Lib/src/a.h', 'device-lib/Lib/test/a_test.cpp']);

  // Build-Ausgaben: nur mit versionierter Quelle
  for (const f of ['server/dist/main.js', 'server/dist/modules/m.json', 'server/dist/vendor/mcp.mjs', 'web/dist/index.html', 'web/dist/assets/index-AbC_12-x.js', 'web/dist/icon.svg']) put(f);
  assert.deepEqual(buildOutputs(root).bad, []);
  assert.equal(buildOutputs(root).ok.length, 6);
  put('server/dist/alt.js');
  put('web/dist/notiz.txt');
  assert.deepEqual(buildOutputs(root).bad, ['server/dist/alt.js', 'web/dist/notiz.txt']);

  // Quellcode: unversionierte und geänderte Dateien fallen auf
  assert.deepEqual(strayCode(root), []);
  put('server/src/neu.ts');
  assert.deepEqual(strayCode(root), ['server/src/neu.ts']);
  assert.deepEqual(changed(root), []);
  put('device-lib/Lib/src/a.h', 'y');
  assert.equal(changed(root).length, 1);
});

test('assertExact: jede Abweichung im Paketordner ist ein Fehler', () => {
  const d = path.join(root, 'paket');
  put('paket/a.txt');
  put('paket/sub/b.txt');
  assert.deepEqual(filesIn(d), ['a.txt', 'sub/b.txt']);
  assertExact(d, ['a.txt', 'sub/b.txt']);
  assert.throws(() => assertExact(d, ['a.txt']), /nicht erlaubt: sub\/b\.txt/);
  assert.throws(() => assertExact(d, ['a.txt', 'sub/b.txt', 'c.txt']), /fehlt: c\.txt/);
});
