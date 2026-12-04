// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { boardPins, checkIo, validateIo, type IoItem } from '../src/io.js';
import { getProfile, listProfiles } from '../src/profiles.js';
import { validateDevice, type DeviceDef } from '../src/store.js';
import de from '../src/i18n/de.js';

const ctxOf = (id: string) => {
  const p = getProfile(id)!;
  return { board: boardPins(p.chip, p.fqbn.split(':')[2]), fixed: p.fixed, profileRows: p.io.map((r) => ({ pin: r.pin, type: r.type })) };
};
const codes = (items: IoItem[], id: string) => checkIo(items, ctxOf(id)).map((i) => `${i.row}:${i.level}:${i.code}`);

test('Hardware-Profile: Heltec Tracker und WiFi LoRa 32 V3, Zeilen gültig, Board hat ein Bild', () => {
  assert.deepEqual(listProfiles().map((p) => p.id).sort(), ['heltec-lora32-v3', 'heltec-tracker']);
  for (const p of listProfiles()) {
    validateIo(p.io);
    const b = boardPins(p.chip, p.fqbn.split(':')[2])!;
    assert.equal(b.layouts.length, 1, `${p.id}: Board-Bild`);
    // vorbelegte Zeilen: keine Fehler, keine Hinweise (die Onboard-LED ist dort erwartet)
    assert.deepEqual(codes(p.io, p.id), [], p.id);
    // kein Pin ist zugleich Zeile und gesperrt
    for (const r of p.io) assert.ok(!p.fixed[r.pin], `${p.id}: ${r.name} auf gesperrtem Pin`);
    // gesperrte Pins gibt es am Chip
    for (const g of Object.keys(p.fixed)) assert.ok(b.pins.some((x) => x.gpio === Number(g)), `${p.id}: GPIO${g}`);
  }
  // Vext: Tracker HIGH = ein, V3 LOW = ein (invertiert)
  assert.equal(getProfile('heltec-tracker')!.io.find((r) => r.name === 'VEXT_EIN')!.active, 'high');
  assert.equal(getProfile('heltec-lora32-v3')!.io.find((r) => r.name === 'VEXT_EIN')!.active, 'low');
  // Pegel aus laufender Konfiguration echter Geräte bestätigt (Quelle nennt es); Bild bleibt „docs“
  for (const p of listProfiles()) {
    assert.equal(p.levels, 'config', p.id);
    assert.match(p.source, /running configuration on (a )?real/, p.id);
    assert.equal(boardPins(p.chip, p.fqbn.split(':')[2])!.layouts[0].checked, 'docs', p.id);
  }
  // Tracker: Akku-Teiler (GPIO2 HIGH) + Messpin GPIO1 frei als Zeilen; V3: Akku bleibt gesperrt (Pegel unbestätigt)
  const tr = getProfile('heltec-tracker')!;
  assert.deepEqual(tr.io.filter((r) => r.pin === 1 || r.pin === 2).map((r) => `${r.pin}:${r.type}:${r.active ?? ''}`), ['2:output:high', '1:analog:']);
  assert.ok(getProfile('heltec-lora32-v3')!.fixed[1] && getProfile('heltec-lora32-v3')!.fixed[37]);
});

test('Hardware-Profil: fest verbauter Pin gesperrt (Fehler mit Grund), je Zeile übersteuerbar (Hinweis)', () => {
  const rel: IoItem = { name: 'RELAIS', pin: 38, type: 'relay' };
  const iss = checkIo([rel], ctxOf('heltec-tracker'));
  assert.deepEqual(iss.map((i) => `${i.level}:${i.code}`), ['error:fixed']);
  assert.match(iss[0].text, /fest verbaut: Display CS/);
  const over = checkIo([{ ...rel, override: true }], ctxOf('heltec-tracker'));
  assert.deepEqual(over.map((i) => `${i.level}:${i.code}`), ['warn:fixed']);
  assert.match(over[0].text, /übersteuert/);
  // freier Pin: nichts
  assert.deepEqual(codes([{ name: 'RELAIS', pin: 4, type: 'relay' }], 'heltec-tracker'), []);
  // Profil-Zeile mit anderer Art (LED-Pin als Eingang): Board-Hinweis bleibt
  assert.deepEqual(codes([{ name: 'EIN', pin: 18, type: 'input' }], 'heltec-tracker'), ['0:warn:pinwarn']);
  // ohne Profil: nur der Board-Hinweis, keine Sperre
  const plain = checkIo([rel], { board: boardPins('esp32s3', 'heltec_wireless_tracker') });
  assert.deepEqual(plain.map((i) => `${i.level}:${i.code}`), ['warn:pinwarn']);
  assert.throws(() => validateIo([{ ...rel, override: 'ja' }]), /override/);
});

test('Hardware-Profil im Gerät: nur bekannte Profile, nur zum passenden Board', () => {
  const def = (fqbn: string, profile: string) => ({ name: 'tracker', project: 'p', board: { core: 'esp32:esp32@3.3.12', fqbn }, profile }) as DeviceDef;
  validateDevice(def('esp32:esp32:heltec_wireless_tracker', 'heltec-tracker'));
  assert.throws(() => validateDevice(def('esp32:esp32:heltec_wireless_tracker', 'gibtsnicht')), /unbekanntes Hardware-Profil/);
  assert.throws(() => validateDevice(def('esp32:esp32:esp32s3', 'heltec-tracker')), /gehört zum Board/);
});

test('Hardware-Profile: jeder Text hat eine deutsche Übersetzung', async () => {
  const raw = JSON.parse(await readFile(new URL('../src/profiles.json', import.meta.url), 'utf8')) as Record<string, { hardware: string[]; io: IoItem[]; fixed: Record<string, string> }>;
  const texts = Object.values(raw).flatMap((p) => [...p.hardware, ...p.io.flatMap((r) => (r.label ? [r.label] : [])), ...Object.values(p.fixed)]);
  assert.deepEqual([...new Set(texts.filter((t) => !de[t]))], []);
});
