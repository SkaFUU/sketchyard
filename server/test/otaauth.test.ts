// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.26.1 OTA-Passwort per OTA wechseln: Anmeldung mit dem Passwort auf dem Gerät, Wechsel erst nach
// Rückmeldung, USB setzt direkt, fehlende ota-auth.json = wie Bestandsgeräte, Datei nie in API/Sicherung.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-otaauth-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const { P } = await import('../src/config.js');
const oa = await import('../src/otaauth.js');
const { OtaAuthError } = await import('../src/espota.js');
const { confirmWhenBack } = await import('../src/flash.js');
const { setReport } = await import('../src/devstate.js');
const { redactSecrets } = await import('../src/store.js');

// Testdaten: alle Werte erfunden
const ALT = 'AltesOtaPw1';
const NEU = 'NeuesOtaPw2';

test('ohne ota-auth.json (Wiederherstellung, Bestandsgerät): nur das Passwort aus der Definition, kein Abzeichen', async () => {
  assert.equal(fs.existsSync(P.otaAuth), false);
  assert.deepEqual(await oa.loginCandidates('bestand', NEU), [NEU]);
  assert.deepEqual(await oa.loginCandidates('bestand', undefined), [undefined]);
  assert.equal(await oa.passwordChangePending('bestand', NEU), false);
});

test('Wechsel: altes Passwort zuerst, nach Bestätigung nur noch das neue', async () => {
  await oa.rememberBuild('dev1', '20261226-100000', ALT);
  await oa.confirmInstalled('dev1', '20261226-100000');
  assert.equal(await oa.passwordChangePending('dev1', ALT), false);
  // Anwender ändert das Passwort in der Definition und baut neu
  await oa.rememberBuild('dev1', '20261226-110000', NEU);
  assert.deepEqual(await oa.loginCandidates('dev1', NEU), [ALT, NEU]);
  assert.equal(await oa.passwordChangePending('dev1', NEU), true);
  // Flash mit ALT angenommen, Gerät meldet sich mit der neuen Firmware
  await oa.setInstalled('dev1', ALT);
  await oa.confirmInstalled('dev1', '20261226-110000');
  assert.deepEqual(await oa.loginCandidates('dev1', NEU), [NEU]);
  assert.equal(await oa.passwordChangePending('dev1', NEU), false);
});

test('eingegebenes bisheriges Passwort kommt zuerst, doppelte fallen weg', async () => {
  assert.deepEqual(await oa.loginCandidates('dev1', NEU, 'Eingabe3'), ['Eingabe3', NEU]);
  assert.deepEqual(await oa.loginCandidates('dev1', NEU, NEU), [NEU]);
});

test('Anmeldung abgelehnt → nächstes Passwort; andere Fehler brechen sofort ab; Log ohne Werte', async () => {
  const log: string[] = [];
  const seen: (string | undefined)[] = [];
  const used = await oa.otaWithFallback([ALT, NEU], async (pw) => {
    seen.push(pw);
    if (pw !== NEU) throw new OtaAuthError('rejected');
  }, (s) => log.push(s));
  assert.equal(used, NEU);
  assert.deepEqual(seen, [ALT, NEU]);
  assert.equal(log.length, 1);
  assert.ok(!log.join('\n').includes(ALT) && !log.join('\n').includes(NEU));

  let n = 0;
  await assert.rejects(oa.otaWithFallback([ALT, NEU], async () => { n++; throw new Error('Zeitüberschreitung'); }, () => {}), /Zeitüberschreitung/);
  assert.equal(n, 1);
  await assert.rejects(oa.otaWithFallback([ALT, NEU], async () => { throw new OtaAuthError('rejected'); }, () => {}), (e) => e instanceof OtaAuthError);
});

test('Gerät meldet sich nach dem Flash nicht → beide Passwörter bleiben', async () => {
  await oa.rememberBuild('dev2', '20261226-100000', ALT);
  await oa.confirmInstalled('dev2', '20261226-100000');
  await oa.rememberBuild('dev2', '20261226-110000', NEU);
  setReport('dev2', {}); // hat schon einmal Status gemeldet
  const since = Date.now();
  await oa.setInstalled('dev2', ALT);
  assert.equal(await confirmWhenBack('dev2', '20261226-110000', since, 50), false);
  assert.deepEqual(await oa.loginCandidates('dev2', NEU), [ALT, NEU]);
});

test('Rollback: Gerät meldet sich mit anderer Version → altes Passwort bleibt vorn', async () => {
  const since = Date.now() - 1;
  const p = confirmWhenBack('dev2', '20261226-110000', since, 5000, '2.0');
  setReport('dev2', { version: '1.0' });
  assert.equal(await p, false);
  assert.deepEqual(await oa.loginCandidates('dev2', NEU), [ALT, NEU]);
});

test('Gerät meldet sich nach dem Flash → neues Passwort gilt', async () => {
  const since = Date.now() - 1;
  const p = confirmWhenBack('dev2', '20261226-110000', since, 5000);
  setReport('dev2', {});
  assert.equal(await p, true);
  assert.deepEqual(await oa.loginCandidates('dev2', NEU), [NEU]);
});

test('Gerät ohne Status (kein MQTT) gilt nach dem Flash sofort als bestätigt', async () => {
  await oa.rememberBuild('dev3', '20261226-100000', ALT);
  await oa.confirmInstalled('dev3', '20261226-100000');
  await oa.rememberBuild('dev3', '20261226-110000', NEU);
  assert.equal(await confirmWhenBack('dev3', '20261226-110000', Date.now(), 50), true);
  assert.deepEqual(await oa.loginCandidates('dev3', NEU), [NEU]);
});

test('USB-Flash: Passwort der Firmware gilt sofort; Build vor 0.26.1 (unbekannt) → Eintrag weg', async () => {
  await oa.setInstalled('dev4', ALT);
  await oa.confirmInstalled('dev4', 'alt-build-ohne-eintrag');
  assert.deepEqual(await oa.loginCandidates('dev4', NEU), [NEU]);
  assert.equal(await oa.passwordChangePending('dev4', NEU), false);
});

test('Werte aus ota-auth.json werden in Logs ausgeblendet', async () => {
  await oa.loginCandidates('dev1', NEU); // lädt die Datei
  assert.ok(!redactSecrets(`login ${NEU} ok`).includes(NEU));
});

test('ota-auth.json nur in otaauth.ts/config.ts – nie API, MCP, Sicherung', () => {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.ts$/.test(f.name) && /ota-auth|P\.otaAuth/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(src, p).replace(/\\/g, '/'));
    }
  };
  walk(src);
  assert.deepEqual(hits.sort(), ['config.ts', 'otaauth.ts']);
});
