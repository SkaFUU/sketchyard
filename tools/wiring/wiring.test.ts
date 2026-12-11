// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Prüfregeln des Schaltplan-Werkzeugs:  npx tsx --test tools/wiring/wiring.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setBackgroundLang, withLang } from '../../server/src/i18n.js';
import { checkCatalog, checkCatalogEn, loadCatalog, render, resolve, type CatPart, type Round } from '../../server/src/wiring/wiring.js';

setBackgroundLang('de');
const here = path.dirname(fileURLToPath(import.meta.url));
const cat = loadCatalog();
const C3 = { board: 'esp32c3', variant: 'nologo_esp32c3_super_mini' };
const run = (r: Partial<Round>) => resolve({ id: 't', title: 't', ...C3, parts: [], wires: [], ...r } as Round, cat);
const lv = (res: ReturnType<typeof run>, level: string, re: RegExp) => res.issues.some((i) => i.level === level && re.test(i.text));
const errors = (res: ReturnType<typeof run>) => res.issues.filter((i) => i.level === 'error').map((i) => i.text);

test('alle Runden: keine Fehler, HTML wird erzeugt', () => {
  for (const f of fs.readdirSync(path.join(here, 'rounds')).filter((x) => x.endsWith('.json'))) {
    const round = JSON.parse(fs.readFileSync(path.join(here, 'rounds', f), 'utf8')) as Round;
    const res = resolve(round, cat);
    assert.deepEqual(errors(res), [], f);
    const html = render(res);
    assert.match(html, /<svg/);
    const rails = (html.match(/class="rail"/g) ?? []).length;
    assert.equal((html.match(/class="badge"/g) ?? []).length, round.wires.length + rails, `${f}: eine Nummer je Draht`);
    assert.match(html, /Board vom USB trennen beim Stecken/);
  }
});

const R1 = () => JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r1-c3-i2c.json'), 'utf8')) as Round;
test('R1 (echte Module: GY-68 mit 5 Pins, BME/BMP280 mit 4 Pins): nur Achtung „0x77 Scan prüfen“; Strapping nur Hinweis; 4 Schienen', () => {
  const res = resolve(R1(), cat);
  // 4-Pin-BME: Adresse fest auf der Platine (meist 0x76) – erst der Scan zeigt, ob es mit dem BMP180 kollidiert
  assert.deepEqual(res.issues.filter((i) => i.level === 'warn').map((i) => i.text), ['I2C: BARO und BME können beide 0x77 haben – Scan prüfen']);
  assert.ok(lv(res, 'info', /BME: geplant 0x76, möglich 0x76 oder 0x77/));
  assert.ok(lv(res, 'info', /GPIO8.*Pull-ups/));
  const html = render(res);
  for (const l of ['SDA (GPIO8)', 'SCL (GPIO9)', '+3V3', '>GND<']) assert.ok(html.includes(l), l);
  assert.match(html, /1\. Schienen \(Steckbrett\) \(4 Drähte\)/);
  assert.match(html, /2\. BARO · BMP180 \(GY-68, 5 Pins\)/);
  assert.ok(html.includes('Reglerausgang'), 'GY-68: Pin 3.3 frei lassen');
  assert.ok(html.includes('BME/BMP280 mit 6 Pins'), 'Hinweis zur 6-Pin-Version');
  assert.ok(!/bme\.(CSB|SDO)/.test(R1().wires.join(' ')), '4-Pin-Modul: kein CSB/SDO-Draht');
});

test('GY-68: Pin 3.3 (Reglerausgang) an 3V3 → Fehler', () => {
  const res = run({ parts: [{ id: 'baro', type: 'bmp180_gy68', label: 'BARO' }], wires: ['baro.VCC-3V3', 'baro.GND-GND', ...i2c('baro'), 'baro.3.3-3V3'] });
  assert.ok(errors(res).some((t) => /BARO\.3\.3 frei lassen/.test(t)), JSON.stringify(res.issues));
});

test('BMP180 + 6-Pin-BME mit SDO offen → Achtung 0x77', () => {
  const res = run({
    parts: [
      { id: 'baro', type: 'bmp180_gy68' },
      { id: 'bme', type: 'bmx280' },
    ],
    wires: ['baro.VCC-3V3', 'baro.GND-GND', ...i2c('baro'), 'bme.VCC-3V3', 'bme.GND-GND', ...i2c('bme'), 'bme.CSB-3V3'],
  });
  assert.ok(lv(res, 'warn', /0x77/));
});

test('R2: nackter DHT22 mit Pull-up-Widerstand → keine Warnung zum DHT, Pull-up als Hinweis, Widerstand gezeichnet', () => {
  const r2 = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r2-c3-sr04-dht.json'), 'utf8')) as Round;
  const res = resolve(r2, cat);
  assert.deepEqual(errors(res), []);
  assert.ok(!res.issues.some((i) => i.level === 'warn' && /KLIMA|PULLUP|GPIO10/.test(i.text)), JSON.stringify(res.issues));
  assert.ok(lv(res, 'info', /PULLUP: Pull-up 10k von KLIMA\.DATA nach 3,30 V/), JSON.stringify(res.issues));
  const html = render(res);
  assert.match(html, /PULLUP · Widerstand · 10k/);
  assert.match(html, /KLIMA · DHT22\/AM2302 \(nackter Sensor, 4 Pins\)/);
});

const DHT4 = { id: 'k', type: 'dht22_4', label: 'K' };
test('nackter DHT22: ohne Pull-up → Achtung; Pin 3 (NC) belegt → Fehler; Pull-up an 5V → Achtung', () => {
  const base = ['k.VCC-3V3', 'k.DATA-10', 'k.GND-GND'];
  const none = run({ parts: [DHT4], wires: base });
  assert.ok(lv(none, 'warn', /K\.DATA braucht einen Pull-up 10 kΩ/), JSON.stringify(none.issues));
  const nc = run({ parts: [DHT4, { id: 'pu', type: 'resistor', r: '4.7k' }], wires: [...base, 'pu.1-10', 'pu.2-3V3', 'k.NC-GND'] });
  assert.ok(errors(nc).some((t) => /K\.NC frei lassen/.test(t)), JSON.stringify(nc.issues));
  assert.ok(!lv(nc, 'warn', /Pull-up/));
  const hi = run({ parts: [DHT4, { id: 'pu', type: 'resistor' }], wires: [...base, 'pu.1-10', 'pu.2-5V'] });
  assert.ok(lv(hi, 'warn', /Pull-up an 5,00 V zieht GPIO10 über 3,30 V/), JSON.stringify(hi.issues));
  // Widerstand am GPIO ist keine Doppelbelegung
  assert.ok(!errors(hi).some((t) => /doppelt/.test(t)), JSON.stringify(hi.issues));
});

test('GPIO-Strapping ohne I2C bleibt Achtung', () => {
  const res = run({ parts: [{ id: 'b', type: 'dht22' }], wires: ['b.+-3V3', 'b.--GND', 'b.OUT-9'] });
  assert.ok(lv(res, 'warn', /GPIO9/), JSON.stringify(res.issues));
});

const i2c = (id: string) => [`${id}.SDA-8`, `${id}.SCL-9`];
test('BME mit SDO → 3V3 neben BMP180 → Adresskollision (Fehler)', () => {
  const res = run({
    parts: [
      { id: 'baro', type: 'bmp180' },
      { id: 'bme', type: 'bmx280' },
    ],
    wires: ['baro.VIN-3V3', 'baro.GND-GND', ...i2c('baro'), 'bme.VCC-3V3', 'bme.GND-GND', ...i2c('bme'), 'bme.CSB-3V3', 'bme.SDO-3V3'],
  });
  assert.ok(lv(res, 'error', /0x77/), errors(res).join('\n'));
});

test('BME mit SDO → GND neben BMP180 → keine Kollision', () => {
  const res = run({
    parts: [
      { id: 'baro', type: 'bmp180' },
      { id: 'bme', type: 'bmx280' },
    ],
    wires: ['baro.VIN-3V3', 'baro.GND-GND', ...i2c('baro'), 'bme.VCC-3V3', 'bme.GND-GND', ...i2c('bme'), 'bme.CSB-3V3', 'bme.SDO-GND'],
  });
  assert.deepEqual(errors(res), []);
  assert.ok(!res.issues.some((i) => /0x77/.test(i.text) && i.level !== 'info'));
});

test('HC-SR04 Echo direkt an GPIO → Teiler-Warnung', () => {
  const res = run({ parts: [{ id: 'abst', type: 'hc_sr04' }], wires: ['abst.VCC-5V', 'abst.Gnd-GND', 'abst.Trig-3', 'abst.Echo-4'] });
  assert.ok(lv(res, 'warn', /teiler/i), JSON.stringify(res.issues));
});

test('BMP280 an 5V → Fehler', () => {
  const res = run({ parts: [{ id: 'bme', type: 'bmx280' }], wires: ['bme.VCC-5V', 'bme.GND-GND', ...i2c('bme')] });
  assert.ok(errors(res).some((t) => /5/.test(t)), JSON.stringify(res.issues));
});

test('GPIO doppelt belegt → Fehler', () => {
  const res = run({
    parts: [
      { id: 'a', type: 'hc_sr04' },
      { id: 'b', type: 'dht22' },
    ],
    wires: ['a.VCC-5V', 'a.Gnd-GND', 'a.Trig-3', 'b.+-3V3', 'b.--GND', 'b.OUT-3'],
  });
  assert.ok(errors(res).length > 0, JSON.stringify(res.issues));
});

test('unbekannter Pin → Fehler', () => {
  const res = run({ parts: [{ id: 'b', type: 'dht22' }], wires: ['b.+-3V3', 'b.--GND', 'b.OUT-99'] });
  assert.ok(errors(res).some((t) => /99/.test(t)), JSON.stringify(res.issues));
});

test('ADS1115 als 0x49 geplant, ADDR aber an GND → Fehler', () => {
  const res = run({ parts: [{ id: 'adc', type: 'ads1115', addr: '0x49' }], wires: ['adc.VDD-3V3', 'adc.GND-GND', ...i2c('adc'), 'adc.ADDR-GND'] });
  assert.ok(errors(res).some((t) => /0x48|0x49/.test(t)), JSON.stringify(res.issues));
});

test('Teiler R2 "1k+1k": rechnet wie 2 kΩ, zeichnet zwei Widerstände; 1k/2,2k am C3 → Achtung', () => {
  const t = (r2: string) =>
    run({ parts: [{ id: 'abst', type: 'hc_sr04' }, { id: 't1', type: 'divider', label: 'T', r1: '1k', r2 }], wires: ['abst.VCC-5V', 'abst.Gnd-GND', 'abst.Trig-3', 'abst.Echo-t1.IN', 't1.OUT-4', 't1.GND-GND'] });
  const s = t('1k+1k');
  assert.ok(lv(s, 'info', /5,00 V → 3,33 V an/), JSON.stringify(s.issues));
  assert.ok(!s.issues.some((i) => i.level !== 'info' && /T:/.test(i.text)), JSON.stringify(s.issues));
  const html = render(s);
  assert.ok(html.includes('R2a 1k') && html.includes('R2b 1k') && html.includes('R1 1k'), 'R2a/R2b gezeichnet');
  assert.ok(html.includes('1k/1k+1k'), 'Titel');
  const hi = t('2.2k');
  assert.ok(lv(hi, 'warn', /3,44 V .* über 3,30 V/), JSON.stringify(hi.issues));
});

test('C3: ACS712 hinter dem Teiler gegen den ADC-Messbereich 2,5 V (1k/2k zu viel, 1k/1k passt)', () => {
  const r = (r2: string) =>
    run({ parts: [{ id: 's', type: 'acs712', label: 'S' }, { id: 't1', type: 'divider', label: 'T', r1: '1k', r2 }], wires: ['s.VCC-5V', 's.GND-GND', 's.OUT-t1.IN', 't1.OUT-2', 't1.GND-GND'] });
  const hi = r('1k+1k');
  assert.ok(lv(hi, 'warn', /bis 3,00 V an .* über dem Messbereich des ADC \(2,50 V\)/), JSON.stringify(hi.issues));
  const ok = r('1k');
  assert.ok(lv(ok, 'info', /höchstens 2,25 V an .* \(Messbereich 2,50 V\)/), JSON.stringify(ok.issues));
  assert.ok(!lv(ok, 'warn', /Messbereich/));
  // HC-SR04-Echo ist digital: kein Messbereich-Hinweis
  const e = run({ parts: [{ id: 'abst', type: 'hc_sr04' }, { id: 't1', type: 'divider', label: 'T', r1: '1k', r2: '1k+1k' }], wires: ['abst.VCC-5V', 'abst.Gnd-GND', 'abst.Trig-3', 'abst.Echo-t1.IN', 't1.OUT-4', 't1.GND-GND'] });
  assert.ok(!e.issues.some((i) => /Messbereich/.test(i.text)), JSON.stringify(e.issues));
});

const nodemcu = (parts: Round['parts'], wires: string[]) => resolve({ id: 't', title: 't', board: 'esp8266', variant: 'nodemcuv2', parts, wires } as Round, cat);
test('R3: ACS712 an VU mit Teiler 10k / 2 × 10k → Last ok, keine Fehler; VIN nicht benutzt', () => {
  const r3 = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r3-nodemcu-acs712.json'), 'utf8')) as Round;
  const res = resolve(r3, cat);
  assert.deepEqual(errors(res), []);
  assert.ok(!r3.wires.some((w) => /-VIN$/.test(w)), 'keine Versorgung aus VIN');
  assert.ok(lv(res, 'info', /STROM\.OUT: Last 28,8 kΩ \(mindestens 4,7 kΩ\)/), JSON.stringify(res.issues));
  assert.ok(lv(res, 'info', /höchstens 2,9\d V an A0/), JSON.stringify(res.issues));
  assert.match(render(res), /\+VU/);
});

test('ACS712: Teiler 1k / 2 × 1k ist zu niederohmig (< 4,7 kΩ) → Fehler; HC-SR04-Echo mit 1k/2k bleibt ok', () => {
  const s = nodemcu(
    [{ id: 's', type: 'acs712', label: 'S' }, { id: 't1', type: 'divider', label: 'T', r1: '1k', r2: '1k+1k' }],
    ['s.VCC-VU', 's.GND-GND', 's.OUT-t1.IN', 't1.OUT-A0', 't1.GND-GND'],
  );
  assert.ok(errors(s).some((t) => /S\.OUT: Last 3,0 kΩ – braucht mindestens 4,7 kΩ/.test(t)), JSON.stringify(s.issues));
  const e = nodemcu(
    [{ id: 'a', type: 'hc_sr04' }, { id: 't2', type: 'divider', r1: '1k', r2: '1k+1k' }],
    ['a.VCC-VU', 'a.Gnd-GND', 'a.Trig-12', 'a.Echo-t2.IN', 't2.OUT-14', 't2.GND-GND'],
  );
  assert.deepEqual(errors(e), []);
  assert.ok(!e.issues.some((i) => /Last/.test(i.text)));
});

test('NodeMCU: VIN ist nur Eingang → Versorgung daraus ist ein Fehler, VU liefert 5 V', () => {
  const res = nodemcu([{ id: 'a', type: 'hc_sr04', label: 'A' }], ['a.VCC-VIN', 'a.Gnd-GND', 'a.Trig-12', 'a.Echo-13']);
  assert.ok(errors(res).some((t) => /A\.VCC an VIN: VIN ist nur Eingang.*bei Boards ohne VU: 5 V extern/.test(t)), JSON.stringify(res.issues));
  const vu = nodemcu([{ id: 'a', type: 'hc_sr04', label: 'A' }], ['a.VCC-VU', 'a.Gnd-GND', 'a.Trig-12', 'a.Echo-13']);
  assert.ok(!errors(vu).some((t) => /VIN|VU/.test(t)), JSON.stringify(vu.issues));
  assert.ok(lv(vu, 'warn', /A\.Echo gibt 5,00 V/), 'VU zählt als 5 V');
});

test('NodeMCU-A0: ACS712 hinter dem Teiler gegen den Vollausschlag 3,2 V', () => {
  const r = (r1: string, r2: string) =>
    resolve({ id: 't', title: 't', board: 'esp8266', variant: 'nodemcuv2', parts: [{ id: 's', type: 'acs712', label: 'S' }, { id: 't1', type: 'divider', label: 'T', r1, r2 }], wires: ['s.VCC-VU', 's.GND-GND', 's.OUT-t1.IN', 't1.OUT-A0', 't1.GND-GND'] } as Round, cat);
  // 1k/2k: 4,5 V · 0,665 ≈ 2,99 V – passt
  const ok = r('1k', '2k');
  assert.equal(ok.a0Max, 3.2);
  assert.ok(lv(ok, 'info', /höchstens 2,99 V an A0 \(Vollausschlag 3,20 V\)/), JSON.stringify(ok.issues));
  assert.ok(!lv(ok, 'warn', /Vollausschlag/));
  // 2,2k/5,6k: am Pin noch erlaubt (≤ 3,6 V), aber über 3,2 V → oberes Ende fehlt
  const hi = r('2.2k', '5.6k');
  assert.ok(lv(hi, 'warn', /über dem Vollausschlag \(3,20 V\)/), JSON.stringify(hi.issues));
  assert.deepEqual(errors(hi), []);
});

test('R7 PCF8574 (HW-171): LED/Taster an Kanälen, VCC an 5 V → Achtung SDA/SCL', () => {
  const r7 = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r7-nodemcu-pcf8574.json'), 'utf8')) as Round;
  const res = resolve(r7, cat);
  assert.deepEqual(res.issues.filter((i) => i.level !== 'info').map((i) => i.text), []);
  const html = render(res);
  for (const l of ['LED · LED', 'TASTER · Taster', 'RV · Widerstand · 330']) assert.ok(html.includes(l), l);
  // Modul an VU (5 V): SDA/SCL/INT führen 5 V an 3,3-V-GPIOs
  const at5 = resolve({ ...r7, wires: r7.wires.map((w) => (w === 'exp.VCC-3V3' ? 'exp.VCC-VU' : w)) }, cat);
  assert.ok(lv(at5, 'warn', /EXP\.SDA gibt 5,00 V/));
  assert.ok(lv(at5, 'warn', /EXP\.INT gibt 5,00 V/));
});

test('R9 HX711 mit Wägezelle: sauber; VCC an 5 V → Achtung DT; Kanal B frei lassen; Zellenader am GPIO', () => {
  const r9 = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r9-c3-hx711.json'), 'utf8')) as Round;
  const res = resolve(r9, cat);
  assert.deepEqual(res.issues.filter((i) => i.level !== 'info').map((i) => i.text), []);
  assert.equal(res.wires.length, 8);
  const html = render(res);
  for (const l of ['SCALE · HX711-Modul', 'Zelle · Wägezelle']) assert.ok(html.includes(l), l);
  const at5 = resolve({ ...r9, wires: r9.wires.map((w) => (w === 'hx.VCC-3V3' ? 'hx.VCC-5V' : w)) }, cat);
  assert.ok(lv(at5, 'warn', /SCALE\.DT gibt 5,00 V/), JSON.stringify(at5.issues));
  const b = resolve({ ...r9, wires: [...r9.wires, 'hx.B+-6'] }, cat);
  assert.ok(lv(b, 'error', /SCALE\.B\+ frei lassen/));
  const miss = resolve({ ...r9, wires: r9.wires.filter((w) => w !== 'hx.A+-zelle.grün') }, cat);
  assert.ok(lv(miss, 'error', /SCALE\.A\+ nicht angeschlossen/));
});
test('R8 LCD (HW-061) über Pegelwandler: sauber, I2C durch den Wandler; ohne Wandler → Achtung Pegelwandler; Seiten vertauscht / HV an 3V3 → Fehler', () => {
  const r8 = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r8-esp32-lcd.json'), 'utf8')) as Round;
  const res = resolve(r8, cat);
  assert.deepEqual(res.issues.filter((i) => i.level !== 'info').map((i) => i.text), []);
  assert.ok(lv(res, 'info', /LCD\.SDA 5,00 V über PW HV1→LV1 an GPIO21/), JSON.stringify(res.issues));
  assert.ok(lv(res, 'info', /LCD: geplant 0x27/));
  const html = render(res);
  for (const l of ['LCD · Text-LCD', 'PW · Pegelwandler']) assert.ok(html.includes(l), l);
  // ohne Wandler direkt an GPIO21/22 mit 5 V
  const direct = resolve({ ...r8, parts: r8.parts.filter((p) => p.id !== 'pw'), wires: ['lcd.VCC-VIN', 'lcd.GND-GND', 'lcd.SDA-21', 'lcd.SCL-22'] }, cat);
  assert.ok(lv(direct, 'warn', /LCD\.SDA gibt 5,00 V direkt an GPIO21 .* Pegelwandler nötig/), JSON.stringify(direct.issues));
  assert.deepEqual(errors(direct), []);
  // an 3V3 ohne Wandler: zu wenig Spannung
  const at3 = resolve({ ...r8, parts: r8.parts.filter((p) => p.id !== 'pw'), wires: ['lcd.VCC-3V3', 'lcd.GND-GND', 'lcd.SDA-21', 'lcd.SCL-22'] }, cat);
  assert.ok(lv(at3, 'warn', /LCD: braucht mindestens 4,50 V/), JSON.stringify(at3.issues));
  // Seiten vertauscht
  const swap = { 'pw.LV1-21': 'pw.HV1-21', 'pw.LV2-22': 'pw.HV2-22', 'lcd.SDA-pw.HV1': 'lcd.SDA-pw.LV1', 'lcd.SCL-pw.HV2': 'lcd.SCL-pw.LV2' } as Record<string, string>;
  const sw = resolve({ ...r8, wires: r8.wires.map((w) => swap[w] ?? w) }, cat);
  assert.ok(lv(sw, 'error', /PW\.HV1 \(5,00 V-Seite\) an GPIO21 – Seiten vertauscht/), JSON.stringify(sw.issues));
  // HV und LV vertauscht
  const pv = resolve({ ...r8, wires: r8.wires.map((w) => (w === 'pw.LV-3V3' ? 'pw.LV-VIN' : w === 'pw.HV-VIN' ? 'pw.HV-3V3' : w)) }, cat);
  assert.ok(lv(pv, 'error', /PW: HV \(3,30 V\) muss an die höhere Spannung/), JSON.stringify(pv.issues));
  // Kanal nicht angeschlossen → I2C nicht am Board
  const open = resolve({ ...r8, wires: r8.wires.filter((w) => w !== 'pw.LV1-21') }, cat);
  assert.ok(lv(open, 'error', /LCD: SDA und SCL müssen an GPIOs des Boards/), JSON.stringify(open.issues));
});
test('R10 DFPlayer: sauber (TX 3,3 V direkt, 1 kΩ vor RX); RX direkt → Achtung; 10 kΩ → Achtung Wert; Lautsprecher am GPIO / ADKEY belegt → Fehler', () => {
  const r10 = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r10-c3-dfplayer.json'), 'utf8')) as Round;
  const res = resolve(r10, cat);
  assert.deepEqual(res.issues.filter((i) => i.level !== 'info').map((i) => i.text), []);
  assert.ok(lv(res, 'info', /MP3\.TX gibt 3,30 V \(auch bei 5,00 V Versorgung\) – direkt an GPIO6/), JSON.stringify(res.issues));
  assert.ok(lv(res, 'info', /R1: 1,0 kΩ in Reihe von GPIO7 zu MP3\.RX/));
  const html = render(res);
  for (const l of ['MP3 · DFPlayer Mini', 'LSP · Lautsprecher', 'R1 · Widerstand · 1k']) assert.ok(html.includes(l), l);
  // ohne Widerstand: RX direkt am GPIO
  const direct = resolve({ ...r10, parts: r10.parts.filter((p) => p.id !== 'r1'), wires: [...r10.wires.filter((w) => !w.startsWith('r1.')), 'mp3.RX-7'] }, cat);
  assert.ok(lv(direct, 'warn', /MP3\.RX direkt an GPIO7 – 1,0 kΩ in Reihe nötig/), JSON.stringify(direct.issues));
  assert.deepEqual(errors(direct), []);
  // falscher Wert
  const big = resolve({ ...r10, parts: r10.parts.map((p) => (p.id === 'r1' ? { ...p, r: '10k' } : p)) }, cat);
  assert.ok(lv(big, 'warn', /R1: 10,0 kΩ in Reihe vor MP3\.RX – vorgesehen 1,0 kΩ/), JSON.stringify(big.issues));
  // 3,3 V-Versorgung: kein 3,3-V-Hinweis nötig, Versorgung im erlaubten Bereich
  const at3 = resolve({ ...r10, wires: r10.wires.map((w) => (w === 'mp3.VCC-5V' ? 'mp3.VCC-3V3' : w)) }, cat);
  assert.ok(!lv(at3, 'info', /gibt 3,30 V/));
  assert.deepEqual(at3.issues.filter((i) => i.level !== 'info').map((i) => i.text), []);
  // Lautsprecher-Ausgang am GPIO, ADKEY belegt
  const bad = resolve({ ...r10, wires: [...r10.wires.filter((w) => w !== 'mp3.SPK_2-lsp.-'), 'mp3.SPK_2-4', 'mp3.ADKEY_1-GND'] }, cat);
  assert.ok(lv(bad, 'error', /MP3\.SPK_2 ist Lastkreis – nie ans Board/), JSON.stringify(bad.issues));
  assert.ok(lv(bad, 'error', /MP3\.ADKEY_1 frei lassen/));
  assert.ok(lv(bad, 'error', /LSP\.- nicht angeschlossen/));
});

test('R11 Modbus RTU (MAX485): sauber mit Teiler an RO, RE+DE an einem GPIO; RO direkt → Achtung; RE getrennt → Achtung; A am GPIO → Fehler; 3V3 → Achtung', () => {
  const r11 = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r11-esp32-modbus-rtu.json'), 'utf8')) as Round;
  const res = resolve(r11, cat);
  assert.deepEqual(res.issues.filter((i) => i.level !== 'info').map((i) => i.text), []);
  assert.ok(lv(res, 'info', /TEILER: RS485\.RO 5,00 V → 3,33 V an GPIO26/), JSON.stringify(res.issues));
  assert.ok(render(res).includes('RS485 · RS485-Modul MAX485'));
  // RO ohne Teiler direkt an GPIO26: 5 V am 3,3-V-Pin
  const direct = resolve({ ...r11, parts: r11.parts.filter((p) => p.id !== 'teiler'), wires: [...r11.wires.filter((w) => !w.includes('teiler')), 'rs.RO-26'] }, cat);
  assert.ok(lv(direct, 'warn', /RS485\.RO gibt 5,00 V direkt an GPIO26/), JSON.stringify(direct.issues));
  assert.deepEqual(errors(direct), []);
  // RE an einem anderen GPIO als DE
  const split = resolve({ ...r11, wires: r11.wires.map((w) => (w === 'rs.RE-27' ? 'rs.RE-14' : w)) }, cat);
  assert.ok(lv(split, 'warn', /RS485\.RE und RS485\.DE gehören zusammen an denselben GPIO/), JSON.stringify(split.issues));
  // RE+DE zusammen zählt nicht als doppelt belegt, DI am selben GPIO schon
  const dbl = resolve({ ...r11, wires: r11.wires.map((w) => (w === 'rs.DI-25' ? 'rs.DI-27' : w)) }, cat);
  assert.ok(lv(dbl, 'error', /GPIO27 doppelt belegt: RS485\.DE, RS485\.DI|GPIO27 doppelt belegt: RS485\.DI, RS485\.DE/), JSON.stringify(dbl.issues));
  // Bus-Leitung am GPIO, Versorgung 3,3 V
  const bad = resolve({ ...r11, wires: [...r11.wires.map((w) => (w === 'rs.VCC-VIN' ? 'rs.VCC-3V3' : w)), 'rs.A-4'] }, cat);
  assert.ok(lv(bad, 'error', /RS485\.A ist Lastkreis – nie ans Board/), JSON.stringify(bad.issues));
  assert.ok(lv(bad, 'warn', /RS485: braucht mindestens 4,50 V an VCC/));
});

test('Katalog-Regeln: parts.json sauber; falsches level/series/with wird gemeldet; GPS-TX 3,3 V an 5 V → Hinweis, kein Teiler', () => {
  assert.deepEqual(checkCatalog(cat), []);
  const bad: Record<string, CatPart> = {
    x: {
      title: 'x', look: 'breakout',
      pins: [
        { n: 'A', role: 'out', level: '5v' as never },
        { n: 'B', role: 'in', level: '3v3' },
        { n: 'C', role: 'in', series: '1k' as never },
        { n: 'D', role: 'out', series: 1000 },
        { n: 'E', role: 'in', with: 'Z' },
        { n: 'F', role: 'in', with: 'A' },
        { n: 'F', role: 'gnd' },
      ],
    },
  };
  const msg = checkCatalog(bad).join('\n');
  for (const re of [/x\.A: level "5v"/, /x\.B: level only on outputs/, /x\.C: series "1k"/, /x\.D: series only on inputs/, /x\.E: with "Z" – no such pin/, /x\.F: with "A" has role out/, /x\.F: duplicate pin/]) assert.match(msg, re);
  const gps = run({ parts: [{ id: 'g', type: 'gy_gps6mv2', label: 'GPS' }], wires: ['g.VCC-5V', 'g.GND-GND', 'g.TX-4'] });
  assert.deepEqual(gps.issues.filter((i) => i.level !== 'info').map((i) => i.text), []);
  assert.ok(lv(gps, 'info', /GPS\.TX gibt 3,30 V \(auch bei 5,00 V Versorgung\) – direkt an GPIO4/), JSON.stringify(gps.issues));
});

test('R13 LD2410C (D1 Mini ESP32): sauber (TX/OUT 3,3 V direkt); an 3V3 → Versorgung zu niedrig', () => {
  const r13 = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r13-d1mini32-ld2410.json'), 'utf8')) as Round;
  const res = resolve(r13, cat);
  assert.deepEqual(res.issues.filter((i) => i.level !== 'info').map((i) => i.text), []);
  assert.ok(lv(res, 'info', /RADAR\.TX gibt 3,30 V \(auch bei 5,00 V Versorgung\) – direkt an D4 \(GPIO16\)/), JSON.stringify(res.issues));
  assert.ok(render(res).includes('RADAR · HLK-LD2410C'));
  // 3,3 V reicht dem Radar nicht (4,5–5,5 V)
  const at3 = resolve({ ...r13, wires: r13.wires.map((w) => (w === 'radar.VCC-5V' ? 'radar.VCC-3V3' : w)) }, cat);
  assert.ok(at3.issues.some((i) => i.level !== 'info' && /RADAR/.test(i.text)), JSON.stringify(at3.issues));
});
test('Englisch: Katalog vollständig übersetzt; Plan auf Englisch ohne deutsche Reste; nicht HW-geprüfte Bauteile markiert', () => {
  assert.deepEqual(checkCatalogEn(), []);
  // Titel, Tabelle und Notizen der Runde sind deutscher Autorentext – für die Sprachprüfung weg
  const r14: Round = { ...(JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r14-c3-assistent.json'), 'utf8')) as Round), title: 'R14', table: undefined, notes: undefined };
  // deutsch: Warnung oben + gestrichelter Rahmen an DS18B20 und OLED
  const de = render(resolve(r14, cat));
  assert.match(de, /Noch nicht an echter Hardware geprüft: [^<]*DS18B20/);
  assert.match(de, /nicht HW-geprüft/);
  // R1 hat nur geprüfte Teile → keine Warnung
  assert.doesNotMatch(render(resolve(R1(), cat)), /class="unchk"/);
  const en = withLang('en', () => {
    const c = loadCatalog();
    return render(resolve(r14, c));
  });
  assert.match(en, /<html lang="en"/);
  assert.match(en, /Unplug the board from USB while wiring/);
  assert.match(en, /Not checked on real hardware yet: [^<]*DS18B20 \(TO-92, 3 legs\)/);
  assert.match(en, /Flat side towards you/);
  for (const w of ['Fehler', 'Achtung', 'Hinweis', 'Drähte', 'Versorgung', 'Taster', 'Widerstand', ' nicht ', ' frei ']) assert.ok(!en.includes(w), `deutscher Rest „${w}“`);
  // Aufschrift am Bauteil: kein deutsches Wort im englischen Katalog
  const cEn = withLang('en', () => loadCatalog());
  for (const [k, c] of Object.entries(cEn)) assert.ok(!/^(Relais|DMS)$/.test(c.chip ?? ''), `${k}: chip „${c.chip}“ deutsch`);
  assert.equal(cEn.relay_module.chip, 'Relay');
  assert.equal(cat.relay_module.chip, 'Relais');
});
