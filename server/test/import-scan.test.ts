// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectOta, isSketchFile } from '../src/import-scan.js';

// Muster wie ein typischer Pico-Sketch mit eigenem Flash-Skript (Werte erfunden)
const sketch = `#include <ArduinoOTA.h>
#define OTA_Hostname    "Heizung"
#define OTA_PASSWORD    "geheim123"
void setup_ota() {
  ArduinoOTA.setHostname(OTA_Hostname);
  ArduinoOTA.setPassword(OTA_PASSWORD);
  ArduinoOTA.begin();
}`;
const ps1 = `param(
  [Parameter(Mandatory = $true)][string]$Ip,
  [string]$Password = "geheim123",
  [int]$Versuche = 1
)
& $python -I $espota -i $Ip -p 2040 "--auth=$Password" -f $bin -r`;

test('OTA aus Sketch + Skript: Hostname, Port, Passwort eindeutig', () => {
  const r = detectOta([
    { file: 'Heizung.ino', text: sketch },
    { file: 'flash-ota.ps1', text: ps1 },
  ]);
  assert.equal(r.host.value, 'Heizung.local');
  assert.equal(r.port.value, 2040);
  assert.equal(r.password.value, 'geheim123');
  assert.deepEqual(r.password.sources.sort(), ['Heizung.ino', 'flash-ota.ps1']);
});

test('Feste IP im Skript hat Vorrang vor Hostname', () => {
  const r = detectOta([
    { file: 'a.ino', text: 'void s(){ ArduinoOTA.setHostname("geraet"); ArduinoOTA.setPassword("pw"); ArduinoOTA.setPort(3232); }' },
    { file: 'up.bat', text: 'python espota.py -i 10.0.0.7 -p 3232 -a pw -f fw.bin' },
  ]);
  assert.equal(r.host.value, '10.0.0.7');
  assert.equal(r.port.value, 3232);
  assert.equal(r.password.value, 'pw');
  assert.ok(r.notes.some((n) => n.includes('geraet.local')));
});

test('Widersprüchliche Passwörter: nicht vorschlagen, nachfragen', () => {
  const r = detectOta([
    { file: 'a.ino', text: 'ArduinoOTA.setPassword("eins");' },
    { file: 'up.sh', text: 'espota.py -i host -a zwei -f x.bin' },
  ]);
  assert.equal(r.password.value, undefined);
  assert.equal(r.password.ambiguous, true);
});

test('JAndrassy-ArduinoOTA (Mega + W5100): Methode http, Passwort, keine .local-Adresse', () => {
  const r = detectOta([
    { file: 'Mega.ino', text: '#define OTA_Hostname "Dach"\n#define OTA_PASSWORD "pw1"\n' },
    { file: 'Setup.ino', text: 'void s(){ ArduinoOTA.begin(Ethernet.localIP(), OTA_Hostname, OTA_PASSWORD, InternalStorage); }' },
  ]);
  assert.equal(r.method, 'http');
  assert.equal(r.password.value, 'pw1');
  assert.equal(r.host.value, undefined);
  assert.ok(r.notes.some((n) => n.includes('IP-Adresse') && n.includes('Dach')));
});

test('Nichts gefunden', () => {
  const r = detectOta([{ file: 'a.ino', text: 'void setup(){}' }]);
  assert.equal(r.host.value, undefined);
  assert.equal(r.password.sources.length, 0);
});

test('Sketch-Dateien vorausgewählt, Rest nicht', () => {
  for (const f of ['a.ino', 'b.cpp', 'c.h', 'd.hpp', 'e.c', 'src/x/y.txt', 'data/index.html', 'sketch.yaml']) assert.ok(isSketchFile(f), f);
  for (const f of ['flash-ota.ps1', 'README.md', 'tools/watch.py', 'notes.txt']) assert.ok(!isSketchFile(f), f);
});
