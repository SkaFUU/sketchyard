// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// M7 Core-Updates: bekannte Probleme mit Versionsbereich und Klartext je Sprache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { knownBadFor, pickNewer, usesW5500 } from '../src/packages.js';
import { withLang } from '../src/i18n.js';
import knownBad from '../src/known-bad.json' with { type: 'json' };

test('knownBad: Pico-Core ab 6.x mit W5500-Grund, 5.x frei', () => {
  for (const v of ['6.0.0', '6.3.2', '6.10.1']) assert.match(knownBadFor(`rp2040:rp2040@${v}`) ?? '', /W5500 \(Ethernet\) geht ab Pico-Core 6\.x nicht/, v);
  for (const v of ['5.6.1', '5.9.9', '4.0.0']) assert.equal(knownBadFor(`rp2040:rp2040@${v}`), undefined, v);
  assert.equal(knownBadFor('esp32:esp32@3.3.0'), undefined);
});

test('knownBad: W5500-Sperre nur für Geräte mit W5500/Ethernet', () => {
  const pico = { board: { core: 'rp2040:rp2040@6.3.2', fqbn: 'rp2040:rp2040:rpipicow' } };
  const wifi = { ...pico, sketchyard: { network: { type: 'wifi' as const } } };
  const eth = { ...pico, sketchyard: { network: { type: 'ethernet' as const } } };
  const enc = { ...pico, sketchyard: { network: { type: 'ethernet' as const, chip: 'enc28j60' as const } } };
  const evb = { board: { core: 'rp2040:rp2040@6.3.2', fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico' } };
  assert.equal(knownBadFor('rp2040:rp2040@6.3.2', pico), undefined, 'Pico ohne Netzwerk-Baustein');
  assert.equal(knownBadFor('rp2040:rp2040@6.3.2', wifi), undefined, 'Pico W mit WLAN');
  assert.equal(knownBadFor('rp2040:rp2040@6.3.2', enc), undefined, 'ENC28J60');
  assert.match(knownBadFor('rp2040:rp2040@6.3.2', eth) ?? '', /W5500/, 'Ethernet-Baustein, Chip Standard w5500');
  assert.match(knownBadFor('rp2040:rp2040@6.0.0', evb) ?? '', /W5500/, 'W5500-EVB-Pico ohne Baustein');
  assert.equal(knownBadFor('rp2040:rp2040@5.6.1', eth), undefined, '5.6.1 mit W5500 frei');
  assert.ok(usesW5500({ board: { core: 'x:y@1', fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico2' } }));
});

test('Abzeichen: neueste freie Version je Gerät, sonst Hinweis „6.x für W5500 gesperrt“', () => {
  const idx = ['5.6.1', '5.5.0', '6.0.0', '6.3.2', '5.7.0'];
  const eth = { board: { core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:rpipico2' }, sketchyard: { network: { type: 'ethernet' as const } } };
  const wifi = { board: { core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:rpipicow' }, sketchyard: { network: { type: 'wifi' as const } } };
  assert.deepEqual(pickNewer('rp2040:rp2040@5.6.1', idx, wifi), { version: '6.3.2' });
  assert.deepEqual(pickNewer('rp2040:rp2040@5.6.1', idx, eth), { version: '5.7.0' }, 'neueste freie, nicht 6.3.2');
  const only = pickNewer('rp2040:rp2040@5.7.0', idx, eth);
  assert.equal(only.version, undefined);
  assert.match(only.blocked ?? '', /^6\.x für W5500 gesperrt \(W5500 \(Ethernet\) geht ab/);
  assert.deepEqual(pickNewer('rp2040:rp2040@6.3.2', idx, eth), {}, 'schon neueste');
});

test('knownBad: Grund in der Sprache der Anfrage', () => {
  assert.match(withLang('en', () => knownBadFor('rp2040:rp2040@6.3.2')) ?? '', /^W5500 \(Ethernet\) does not work reliably from Pico core 6\.x/);
  assert.match(withLang('de', () => knownBadFor('rp2040:rp2040@6.3.2')) ?? '', /^W5500 \(Ethernet\) geht ab/);
});

test('known-bad.json: jeder Eintrag mit Core, Versionen oder Bereich und Grund auf Deutsch und Englisch', () => {
  for (const k of knownBad as { core: string; versions?: string[]; from?: string; before?: string; only?: string; hint: { en?: string; de?: string } }[]) {
    assert.match(k.core, /^[^:@\s]+:[^:@\s]+$/);
    assert.ok(k.only === undefined || k.only === 'w5500', `${k.core}: only`);
    assert.ok(k.versions?.length || k.from || k.before, k.core);
    assert.ok(k.hint.en && k.hint.de, k.core);
  }
});
