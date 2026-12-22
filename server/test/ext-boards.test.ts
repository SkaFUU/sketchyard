// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A34: Erweiterungsboard (sy_ext) – Profile gleich wie die Firmware, Pin-Regeln, Generator
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardPins, checkIo, ioHeader, uartBuses, validateIo, type IoItem } from '../src/io.js';
import { EXT_BOARDS, EXT_CHANNELS, extLabel, extPins, extProfile } from '../src/extboards.js';
import { loadModules, modulesForWeb } from '../src/modules.js';
import type { DeviceDef } from '../src/store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const def = { name: 'test', project: 'p', board: { core: 'esp32:esp32@3.3.0', fqbn: 'esp32:esp32:esp32c3' } } as DeviceDef;
const ext = (board = 'nano', extra: Partial<IoItem> = {}): IoItem => ({ name: 'EXT1', pin: 4, pin2: 5, type: 'sy_ext', board, ...extra });
const c3 = boardPins('esp32c3', 'x')!;
const codes = (items: IoItem[], board = c3) => checkIo(items, { board }).map((i) => `${i.row}:${i.level}:${i.code}`);
const row1 = (items: IoItem[], board = c3) => codes(items, board).filter((c) => c.startsWith('1:'));

test('ext: Profile gleich wie firmware/sy-ext/ext_profiles.h', () => {
  const h = fs.readFileSync(path.join(here, '../../firmware/sy-ext/ext_profiles.h'), 'utf8');
  const cut = h.search(/^#else\r?$/m); // erstes #else trennt Mega / 328P
  const [mega, avr] = [h.slice(0, cut), h.slice(cut)];
  const arr = (src: string, n: string) => (src.match(new RegExp(`${n}\\[\\] = \\{([^}]*)\\}`))![1].split(',').map((s) => Number(s.trim())).filter((v) => v !== 0xff));
  const tail = (src: string) => src.match(/DEF = \{[^}]*?(\d+), (\d+), (\d+)\};/)!.slice(1).map(Number);
  const pinsOf = (src: string) => Number(src.match(/DEF = \{\w+, (\d+),/)![1]);
  for (const [src, ids] of [[mega, ['mega']], [avr, ['nano', 'promini5', 'promini3']]] as const)
    for (const id of ids) {
      const p = EXT_BOARDS[id];
      assert.deepEqual(p.pwm, arr(src, 'P_PWM'), `${id} pwm`);
      assert.deepEqual(p.adc, arr(src, 'P_ADC'), `${id} adc`);
      assert.deepEqual(p.adcOnly, arr(src, 'P_ADC_ONLY'), `${id} adcOnly`);
      assert.deepEqual(p.link, arr(src, 'P_LINK'), `${id} link`);
      assert.deepEqual(p.servoKill, arr(src, 'P_SERVO_KILL'), `${id} servoKill`);
      assert.equal(p.pins, pinsOf(src), `${id} pins`);
      assert.deepEqual([p.ledMax, p.maxServos, p.maxDs], tail(src), `${id} limits`);
    }
  // Uno: gleiche Firmware, aber ohne A6/A7 – die App ist strenger
  assert.equal(EXT_BOARDS.uno.pins, 20);
  assert.deepEqual(EXT_BOARDS.uno.adcOnly, []);
  // Baud wie SYEXT_BAUD der Firmware (8 MHz → 57600)
  assert.equal(EXT_BOARDS.promini3.baud, 57600);
  for (const id of ['nano', 'uno', 'promini5', 'mega'] as const) assert.equal(EXT_BOARDS[id].baud, 115200);
  // vorgebaute HEX-Dateien liegen im Repo
  for (const p of Object.values(EXT_BOARDS)) assert.ok(fs.existsSync(path.join(here, '../../firmware/sy-ext/prebuilt', p.hex)), p.hex);
  assert.ok(Math.max(...Object.values(EXT_BOARDS).map((p) => p.pins)) <= EXT_CHANNELS);
});

test('ext: Pin-Namen und Auswahllisten je Bedarf', () => {
  const n = extProfile('nano');
  assert.equal(extLabel(n, 5), 'D5');
  assert.equal(extLabel(n, 14), 'A0');
  assert.equal(extLabel(extProfile('mega'), 54), 'A0');
  assert.equal(extLabel(extProfile('mega'), 53), 'D53');
  assert.equal(extProfile('gibtsnicht').id, 'nano');
  assert.ok(!extPins(n, 'dio').some((p) => [0, 1, 20, 21].includes(p)));
  assert.deepEqual(extPins(n, 'pwm'), [3, 5, 6, 9, 10, 11]);
  assert.deepEqual(extPins(n, 'adc'), [14, 15, 16, 17, 18, 19, 20, 21]);
  assert.ok(!extPins(extProfile('mega'), 'dio').some((p) => [0, 1, 18, 19].includes(p)));
  const web = modulesForWeb().find((m) => m.id === 'sy_ext')! as unknown as { ext: Record<string, { pins: { n: number; label: string }[] }> };
  assert.equal(web.ext.uno.pins.length, 18); // 20 ohne D0/D1 (Verbindung)
  assert.equal(web.ext.nano.pins.find((p) => p.n === 20)!.label, 'A6');
  const onExt = modulesForWeb().filter((m) => (m as { onExt?: boolean }).onExt).map((m) => m.id).sort();
  assert.deepEqual(onExt, ['analog', 'pwm']);
});

test('ext: Manifest-Regeln (expander.ext, feature ext)', () => {
  const mod = (id: string) => JSON.parse(fs.readFileSync(path.join(here, '../src/modules', `${id}.json`), 'utf8'));
  const sy = mod('sy_ext');
  loadModules([sy]);
  const bad = (patch: (m: Record<string, any>) => void, re: RegExp) => {
    const m = structuredClone(sy);
    patch(m);
    assert.throws(() => loadModules([m]), re);
  };
  bad((m) => delete m.uart, /expander\.ext/);
  bad((m) => (m.uart = { share: true }), /expander\.ext|uart/);
  bad((m) => delete m.params.board, /expander\.ext|board/);
  bad((m) => (m.expander.ext = 1), /expander\.ext: true/);
  bad((m) => (m.expander.channels = 71), /channels/);
  const pwm = mod('pwm');
  loadModules([pwm]);
  const p2 = structuredClone(pwm);
  p2.features = ['ext', 'expander'];
  assert.throws(() => loadModules([p2]), /features (ext|expander)/);
  const out = structuredClone(mod('output'));
  out.features = [...(out.features ?? []), 'ext'];
  assert.throws(() => loadModules([out]), /features ext/);
});

test('ext: Struktur – Typen, Kanalbereich, Pull-down', () => {
  validateIo([ext(), { name: 'L', pin: 13, type: 'output', exp: 'EXT1' }, { name: 'P', pin: 5, type: 'pwm', exp: 'EXT1', active: 'high' }, { name: 'A', pin: 14, type: 'analog', exp: 'EXT1' }]);
  assert.throws(() => validateIo([ext(), { name: 'A', pin: 70, type: 'input', exp: 'EXT1' }]), /0–69/);
  assert.throws(() => validateIo([ext(), { name: 'A', pin: 2, type: 'input', exp: 'EXT1', pull: 'down' }]), /Pull-down/);
  // PWM/analog nur am Erweiterungsboard, nicht am PCF8574
  assert.throws(() => validateIo([{ name: 'EXP', pin: 8, pin2: 9, type: 'pcf8574' }, { name: 'P', pin: 1, type: 'pwm', exp: 'EXP' }]), /„exp“ nur bei/);
});

test('ext: Pin-Prüfungen', () => {
  const r = (it: Partial<IoItem>, board = 'nano') => row1([ext(board), { name: 'X', pin: 2, type: 'input', exp: 'EXT1', ...it } as IoItem]);
  assert.deepEqual(r({}), []);
  assert.deepEqual(r({ pin: 0 }), ['1:error:extlink']);
  assert.deepEqual(r({ pin: 19 }, 'mega'), ['1:error:extlink']);
  assert.deepEqual(r({ pin: 20 }), ['1:error:extadconly']);
  assert.deepEqual(r({ pin: 20, type: 'analog' }), []);
  assert.deepEqual(r({ pin: 20 }, 'uno'), ['1:error:nopin']);
  assert.deepEqual(r({ pin: 2, type: 'analog' }), ['1:error:noadc']);
  assert.deepEqual(r({ pin: 14, type: 'analog', mv: true }), ['1:error:mv']);
  assert.deepEqual(r({ pin: 4, type: 'pwm', active: 'high' }), ['1:error:noout']);
  assert.deepEqual(r({ pin: 5, type: 'pwm', active: 'high' }), []);
  assert.deepEqual(r({ pin: 5, type: 'pwm' }), ['1:error:extpwmhigh']);
  assert.deepEqual(r({ pin: 5, type: 'pwm', active: 'high', freq: 20000 }), ['1:warn:extfreq']);
  assert.deepEqual(r({ pin: 46, type: 'pwm', active: 'high' }, 'mega'), []);
  assert.deepEqual(r({ invert: false }), ['1:error:extactive']);
  assert.deepEqual(r({ type: 'button', invert: false }), ['1:error:extactive']);
  // doppelt am selben Board
  assert.ok(codes([ext(), { name: 'A', pin: 3, type: 'input', exp: 'EXT1' }, { name: 'B', pin: 3, type: 'output', exp: 'EXT1' }]).includes('2:error:expdouble'));
});

test('ext: Pegelhinweis 5 V an der Board-Zeile, nicht beim Pro Mini 3,3 V; kein vcc33', () => {
  const row0 = (board: string) => codes([ext(board)]).filter((c) => c.startsWith('0:'));
  assert.ok(row0('nano').includes('0:warn:extlevel'));
  assert.ok(row0('mega').includes('0:warn:extlevel'));
  assert.ok(!row0('promini3').includes('0:warn:extlevel'));
  assert.ok(!row0('nano').includes('0:warn:vcc33'));
});

test('ext: Baud je Board – ESP8266 warnt (SoftwareSerial), ESP32 nicht', () => {
  const w8266 = uartBuses([ext('nano', { pin: 13, pin2: 15 })], 'esp8266').warnings.map((w) => w.code);
  assert.ok(w8266.includes('uartbaud'), w8266.join());
  assert.deepEqual(uartBuses([ext()], 'esp32c3').warnings, []);
});

test('ext: sketchyard_io.h – SyExtBoard mit Baud je Board, SyPin(&EXT1, n), Kommentar EXT1.D5', () => {
  const items: IoItem[] = [ext(), { name: 'LUEFTER', pin: 5, type: 'pwm', exp: 'EXT1', active: 'high' }, { name: 'POTI', pin: 14, type: 'analog', exp: 'EXT1' }, { name: 'TASTER', pin: 2, type: 'button', exp: 'EXT1' }];
  validateIo(items);
  const h = ioHeader(def, items, { withLib: true, ha: false, family: 'esp32c3' });
  assert.match(h, /#include <SketchyardExt.h>/);
  assert.match(h, /SyExtBoard EXT1\{[^}]*"EXT1", 115200\}/);
  assert.match(h, /SyPin\(&EXT1, 5\)/);
  assert.match(h, /SyPin\(&EXT1, 14\), 0, 1023, 0, 1023/);
  assert.match(h, /EXT1\.D5/);
  assert.match(h, /EXT1\.A0/);
  assert.match(h, /EXT1\.D2/);
  assert.ok(!/constexpr uint8_t LUEFTER\b/.test(h));
  const pm = ioHeader(def, [ext('promini3')], { withLib: true, ha: false, family: 'esp32c3' });
  assert.match(pm, /"EXT1", 57600\}/);
});
