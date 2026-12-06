// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A24: Werte aus Home Assistant – Hub-Logik ohne Netz (Drosselung, Verbindungsverlust, Aufräumen).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-havalues-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const hv = await import('../src/havalues.js');
const blocks = await import('../src/blocks.js');
type Def = import('../src/store.js').DeviceDef;

/** Uhr + Timer zum Weiterdrehen */
function fakeClock() {
  let now = 1_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (t: unknown) => void timers.delete(t as number),
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

function setup() {
  const clock = fakeClock();
  const sent: { t: number; topic: string; payload: string }[] = [];
  let online = true;
  const hub = new hv.HaValueHub({
    publish: (topic, payload) => {
      if (!online) return false;
      sent.push({ t: clock.now(), topic, payload });
      return true;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { hub, clock, sent, setOnline: (v: boolean) => (online = v) };
}

const st = (s: string, a: Record<string, unknown> = {}) => ({ s, a });
const want = (device: string, name: string, entity: string, attribute?: string): import('../src/havalues.js').Want => ({
  topic: hv.inTopic(device, name),
  device,
  name,
  entity,
  ...(attribute ? { attribute } : {}),
});

test('Topic und Payload: Zustand, Attribut, Sonderfälle, 255 Byte', () => {
  assert.equal(hv.inTopic('Wetter-Station', 'aussen'), 'sketchyard/wetter_station/in/aussen');
  assert.deepEqual(hv.valueText(st('21.4')), { text: '21.4' });
  assert.deepEqual(hv.valueText(undefined), { text: 'unavailable' });
  assert.deepEqual(hv.valueText(st('unknown')), { text: 'unknown' });
  assert.deepEqual(hv.valueText(st('on', { temperature: 21.5 }), 'temperature'), { text: '21.5' });
  assert.deepEqual(hv.valueText(st('on', { b: true }), 'b'), { text: 'true' });
  assert.deepEqual(hv.valueText(st('on', { l: [1, 'x'] }), 'l'), { text: '[1,"x"]' });
  assert.deepEqual(hv.valueText(st('on', { o: { a: 1 } }), 'o'), { text: '{"a":1}' });
  assert.deepEqual(hv.valueText(st('on'), 'fehlt'), { text: 'unknown' });
  assert.deepEqual(hv.valueText(st('on', { n: null }), 'n'), { text: 'unknown' });
  assert.deepEqual(hv.valueText(st('')), { text: 'unknown' }, 'leer hieße „gelöscht“');
  assert.deepEqual(hv.valueText(st('ä'.repeat(127) + 'x')), { text: 'ä'.repeat(127) + 'x' }, '255 Byte gehen');
  assert.deepEqual(hv.valueText(st('ä'.repeat(128))), { text: 'unknown', tooLong: true }, '256 Byte nicht, nie abgeschnitten');
});

test('Drosselung nachlaufend: höchstens 1 Publish je 5 s, letzter Wert kommt sicher', () => {
  const { hub, clock, sent } = setup();
  hub.setWanted([want('d', 'p', 'sensor.power')]);
  hub.setStates({ 'sensor.power': st('100') });
  assert.deepEqual(sent.map((s) => s.payload), ['100'], 'Start: sofort');
  // jede Sekunde ein neuer Wert
  for (let i = 1; i <= 12; i++) {
    clock.advance(1000);
    hub.update({ 'sensor.power': st(String(100 + i)) });
  }
  clock.advance(10_000);
  const t0 = 1_000_000;
  assert.deepEqual(
    sent.map((s) => [s.t - t0, s.payload]),
    [
      [0, '100'],
      [5000, '104'], // Fenster 0–5 s: Werte 101–104, der letzte kommt bei 5 s
      [10000, '109'],
      [15000, '112'], // letzter Wert (12 s) nach Ablauf des Fensters, nicht verworfen
    ],
  );
  for (let i = 1; i < sent.length; i++) assert.ok(sent[i].t - sent[i - 1].t >= 5000, 'Abstand ≥ 5 s');
});

test('Drosselung: erster Wert nach Ruhe sofort, gleicher Text nicht nochmal, Rückkehr zum alten Wert im Fenster entfällt', () => {
  const { hub, clock, sent } = setup();
  hub.setWanted([want('d', 'x', 'sensor.x')]);
  hub.setStates({ 'sensor.x': st('1') });
  clock.advance(60_000);
  hub.update({ 'sensor.x': st('2') });
  assert.equal(sent.at(-1)!.payload, '2', 'nach Ruhe sofort');
  hub.update({ 'sensor.x': st('2', { neu: 1 }) }); // nur Attribut geändert → Text gleich
  clock.advance(1000);
  hub.update({ 'sensor.x': st('3') });
  clock.advance(1000);
  hub.update({ 'sensor.x': st('2') }); // zurück auf den gesendeten Wert
  clock.advance(10_000);
  assert.deepEqual(sent.map((s) => s.payload), ['1', '2']);
});

test('Drosselung gilt je Wert (Topic), nicht global', () => {
  const { hub, clock, sent } = setup();
  hub.setWanted([want('d', 'a', 'sensor.a'), want('d', 'b', 'sensor.b'), want('e', 'a2', 'sensor.a')]);
  hub.setStates({ 'sensor.a': st('1'), 'sensor.b': st('1') });
  assert.equal(sent.length, 3);
  clock.advance(6000);
  hub.update({ 'sensor.a': st('2') });
  hub.update({ 'sensor.b': st('2') });
  assert.equal(sent.length, 6, 'alle drei sofort (je eigenes Fenster)');
});

test('HA-Verbindung > 60 s weg: alle "unavailable"; nach Neuverbinden sofort alle aktuellen Werte', () => {
  const { hub, clock, sent } = setup();
  hub.setWanted([want('d', 'a', 'sensor.a'), want('d', 'b', 'sun.sun', 'elevation')]);
  hub.setStates({ 'sensor.a': st('5'), 'sun.sun': st('above_horizon', { elevation: 12.3 }) });
  sent.length = 0;
  hub.down();
  clock.advance(59_000);
  assert.equal(sent.length, 0, 'kurze Trennung: nichts');
  hub.up(); // zurück vor 60 s
  clock.advance(10_000);
  assert.equal(sent.length, 0);
  hub.down();
  clock.advance(60_000);
  assert.deepEqual(sent.map((s) => s.payload), ['unavailable', 'unavailable']);
  // Werte im Drosselfenster dürfen „unavailable“ nicht überholen
  hub.update({ 'sensor.a': st('6') });
  clock.advance(10_000);
  assert.equal(sent.length, 2);
  sent.length = 0;
  hub.up();
  hub.setStates({ 'sensor.a': st('7'), 'sun.sun': st('below_horizon', { elevation: -3 }) });
  assert.deepEqual(sent.map((s) => [s.topic, s.payload]), [
    ['sketchyard/d/in/a', '7'],
    ['sketchyard/d/in/b', '-3'],
  ]);
});

test('Start und MQTT neu verbunden: alles einmal frisch, auch innerhalb des Drosselfensters', () => {
  const { hub, sent, setOnline } = setup();
  setOnline(false); // MQTT noch nicht da
  hub.setWanted([want('d', 'a', 'sensor.a')]);
  hub.setStates({ 'sensor.a': st('1') });
  assert.equal(sent.length, 0);
  setOnline(true);
  hub.resendAll();
  hub.resendAll();
  assert.deepEqual(sent.map((s) => s.payload), ['1', '1'], 'force ignoriert Drosselung und Gleichheit');
});

test('Wert entfernt oder Gerät weg: leere retained Nachricht; Altlasten am Broker werden gelöscht', () => {
  const { hub, clock, sent } = setup();
  hub.setWanted([want('d', 'a', 'sensor.a'), want('d', 'b', 'sensor.b')]);
  hub.setStates({ 'sensor.a': st('1'), 'sensor.b': st('2') });
  clock.advance(1000);
  hub.update({ 'sensor.b': st('3') }); // wartet im Fenster
  sent.length = 0;
  hub.setWanted([want('d', 'a', 'sensor.a')]);
  assert.deepEqual(sent, [{ t: clock.now(), topic: 'sketchyard/d/in/b', payload: '' }]);
  clock.advance(10_000);
  assert.equal(sent.length, 1, 'ausstehender Wert kommt nach dem Löschen nicht mehr');
  assert.deepEqual(hub.entities(), ['sensor.a']);
  sent.length = 0;
  hub.setOwnDevices(['d', 'Alt']);
  hub.retainedSeen('sketchyard/d/in/a', '1'); // gehört noch einem Wert → bleibt
  hub.retainedSeen('sketchyard/d/in/weg', '1'); // eigenes Gerät, Wert entfernt → löschen
  hub.retainedSeen('sketchyard/alt/in/x', '5'); // eigenes Gerät ohne Wert → löschen
  hub.retainedSeen('sketchyard/alt/dev/state', '{}'); // kein in-Topic → nie
  hub.retainedSeen('sketchyard/fremd/in/x', '7'); // Gerät einer anderen Instanz → nie (A24 M1)
  assert.deepEqual(sent.map((s) => [s.topic, s.payload]), [
    ['sketchyard/d/in/weg', ''],
    ['sketchyard/alt/in/x', ''],
  ]);
});

test('Neuer Wert bei bestehender Verbindung: sofort, wenn die Entität bekannt ist', () => {
  const { hub, sent } = setup();
  hub.setWanted([want('d', 'a', 'sensor.a')]);
  hub.setStates({ 'sensor.a': st('1') });
  hub.setWanted([want('d', 'a', 'sensor.a'), want('d', 'a_attr', 'sensor.a', 'unit')]);
  assert.deepEqual(sent.map((s) => [s.topic, s.payload]), [
    ['sketchyard/d/in/a', '1'],
    ['sketchyard/d/in/a_attr', 'unknown'],
  ]);
});

test('Neues Abo (Gerät gespeichert): gleiche Werte nicht nochmal, geänderte erst nach 5 s', () => {
  // Live-Test 2026-12-06: nach dem Speichern kam derselbe Wert 0,2 s später ein zweites Mal
  const { hub, clock, sent } = setup();
  hub.setWanted([want('d', 'a', 'sensor.a'), want('d', 'b', 'sensor.b')]);
  hub.setStates({ 'sensor.a': st('1'), 'sensor.b': st('2') });
  clock.advance(200);
  hub.setWanted([want('d', 'a', 'sensor.a'), want('d', 'b', 'sensor.b'), want('d', 'c', 'sensor.c')]);
  hub.setStates({ 'sensor.a': st('1'), 'sensor.b': st('3'), 'sensor.c': st('9') });
  assert.deepEqual(
    sent.map((s) => [s.t - 1_000_000, s.topic, s.payload]),
    [
      [0, 'sketchyard/d/in/a', '1'],
      [0, 'sketchyard/d/in/b', '2'],
      [200, 'sketchyard/d/in/c', '9'],
    ],
    'a gleich → nichts; c neu → sofort',
  );
  clock.advance(10_000);
  assert.deepEqual(sent.slice(3).map((s) => [s.t - 1_000_000, s.topic, s.payload]), [[5000, 'sketchyard/d/in/b', '3']], 'b geändert → nachlaufend nach 5 s');
});

test('subscribe_entities: a/c/r-Ereignisse richtig eingearbeitet', () => {
  const cur = new Map<string, import('../src/havalues.js').EntState>();
  hv.applyCompressed(cur, { a: { 'sun.sun': { s: 'above_horizon', a: { elevation: 10, rising: true } }, 'sensor.t': { s: '20.1', a: { unit_of_measurement: '°C' } } } });
  const ch = hv.applyCompressed(cur, { c: { 'sun.sun': { '+': { a: { elevation: 11 } }, '-': { a: ['rising'] } } } });
  assert.deepEqual(ch, { 'sun.sun': { s: 'above_horizon', a: { elevation: 11 } } });
  hv.applyCompressed(cur, { c: { 'sensor.t': { '+': { s: '20.4' } } } });
  assert.equal(cur.get('sensor.t')!.s, '20.4');
  assert.equal(cur.get('sensor.t')!.a.unit_of_measurement, '°C', 'Attribute bleiben');
  hv.applyCompressed(cur, { r: ['sensor.t'] });
  assert.equal(cur.has('sensor.t'), false);
});

test('Gerätedatei: Regeln für ha_values und SY_HA_VALUES', async () => {
  const def = (values: unknown, extra: Record<string, unknown> = {}) =>
    ({ name: 'Anzeige', project: 'p', board: { core: 'esp32:esp32@3.0.0', fqbn: 'esp32:esp32:esp32c3', options: {} }, sketchyard: { version: blocks.HA_VALUES_MIN_LIB, network: { type: 'wifi', improv: true }, ha: true, ha_values: values, ...extra } }) as unknown as Def;
  assert.equal(hv.checkHaValues(def({ aussen: 'sensor.aussen', soll: { entity: 'climate.wz', attribute: 'temperature' } })), 2);
  assert.equal(await blocks.haValuesCheck(def({ a: 'sun.sun' })), 1);
  assert.throws(() => hv.checkHaValues(def({ Aussen: 'sensor.a' })), /ha_values/);
  assert.throws(() => hv.checkHaValues(def({ '1a': 'sensor.a' })), /ha_values/);
  assert.throws(() => hv.checkHaValues(def({ ['a'.repeat(25)]: 'sensor.a' })), /ha_values/);
  assert.equal(hv.checkHaValues(def({ ['a'.repeat(24)]: 'sensor.a' })), 1);
  assert.throws(() => hv.checkHaValues(def({ a: 'kein_punkt' })), /ha_values/);
  assert.throws(() => hv.checkHaValues(def({ a: { entity: 'sensor.a', attribute: 'x y' } })), /ha_values/);
  const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`v${i}`, 'sensor.a']));
  assert.throws(() => hv.checkHaValues(def(many)), /16/);
  assert.equal(hv.checkHaValues(def(Object.fromEntries(Object.entries(many).slice(0, 16)))), 16);
  assert.throws(() => hv.checkHaValues(def({ a: 'sensor.a' }, { ha: false })), /ha_values/);
  await assert.rejects(blocks.haValuesCheck(def({ a: 'sensor.a' }, { version: '0.16.0' })), /0\.17\.0/);
  // LoRa-Gerät: nie (Werte kommen über MQTT im WLAN) – Abnahme A24 N2
  assert.throws(() => hv.checkHaValues(def({ a: 'sensor.a' }, { lora: { key: 'x' } })), /nicht bei LoRa-Geräten/);
  // wantsFrom: nur gültige Geräte mit network + ha, ohne LoRa
  const w = hv.wantsFrom([def({ a: 'sensor.a', B: 'sensor.b' }), def({ c: 'sensor.c' }, { ha: false }), { ...def({ d: 'sensor.d' }, { lora: { key: 'x' } }), name: 'Funk' }]);
  assert.deepEqual(w.map((x) => x.topic), ['sketchyard/anzeige/in/a']);
});

test('HA-Adresse für Docker: http(s) → ws(s)/api/websocket', () => {
  assert.equal(hv.wsUrl('http://192.168.1.10:8123'), 'ws://192.168.1.10:8123/api/websocket');
  assert.equal(hv.wsUrl('https://ha.example.org/'), 'wss://ha.example.org/api/websocket');
  assert.equal(hv.wsUrl('ws://h:8123/api/websocket'), 'ws://h:8123/api/websocket');
  assert.throws(() => hv.wsUrl('192.168.1.10'));
  assert.throws(() => hv.wsUrl('http://h:8123/pfad'));
});
