// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// M7 Core-Updates: bekannte Probleme mit Versionsbereich und Klartext je Sprache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { knownBadFor } from '../src/packages.js';
import { withLang } from '../src/i18n.js';
import knownBad from '../src/known-bad.json' with { type: 'json' };

test('knownBad: Pico-Core ab 6.x mit W5500-Grund, 5.x frei', () => {
  for (const v of ['6.0.0', '6.3.2', '6.10.1']) assert.match(knownBadFor(`rp2040:rp2040@${v}`) ?? '', /W5500 \(Ethernet\) geht ab Pico-Core 6\.x nicht/, v);
  for (const v of ['5.6.1', '5.9.9', '4.0.0']) assert.equal(knownBadFor(`rp2040:rp2040@${v}`), undefined, v);
  assert.equal(knownBadFor('esp32:esp32@3.3.0'), undefined);
});

test('knownBad: Grund in der Sprache der Anfrage', () => {
  assert.match(withLang('en', () => knownBadFor('rp2040:rp2040@6.3.2')) ?? '', /^W5500 \(Ethernet\) does not work reliably from Pico core 6\.x/);
  assert.match(withLang('de', () => knownBadFor('rp2040:rp2040@6.3.2')) ?? '', /^W5500 \(Ethernet\) geht ab/);
});

test('known-bad.json: jeder Eintrag mit Core, Versionen oder Bereich und Grund auf Deutsch und Englisch', () => {
  for (const k of knownBad as { core: string; versions?: string[]; from?: string; before?: string; hint: { en?: string; de?: string } }[]) {
    assert.match(k.core, /^[^:@\s]+:[^:@\s]+$/);
    assert.ok(k.versions?.length || k.from || k.before, k.core);
    assert.ok(k.hint.en && k.hint.de, k.core);
  }
});
