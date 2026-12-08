// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { boardPins, checkIo, ioHeader, ioLibs, rowPins, validateIo, type IoItem } from '../src/io.js';
import { getProfile, listProfiles } from '../src/profiles.js';
import { applyProfilePins } from '../src/iotable.js';
import { validateDevice, type DeviceDef } from '../src/store.js';
import de from '../src/i18n/de.js';

const ctxOf = (id: string) => {
  const p = getProfile(id)!;
  return { board: boardPins(p.chip, p.fqbn.split(':')[2]), fixed: p.fixed, profileRows: p.io.flatMap((r) => rowPins(r).map((x) => ({ pin: x.gpio, type: r.type }))) };
};
const codes = (items: IoItem[], id: string) => checkIo(items, ctxOf(id)).map((i) => `${i.row}:${i.level}:${i.code}`);

test('Hardware-Profile: Heltec Tracker und WiFi LoRa 32 V3, Zeilen gültig, Board hat ein Bild', () => {
  assert.deepEqual(listProfiles().map((p) => p.id).sort(), ['esp01', 'heltec-lora32-v3', 'heltec-tracker']);
  for (const p of listProfiles()) {
    validateIo(p.io);
    const b = boardPins(p.chip, p.fqbn.split(':')[2], {}, p.layout)!;
    assert.equal(b.layouts.length, 1, `${p.id}: Board-Bild`);
    // vorbelegte Zeilen: keine Fehler, keine Hinweise (die Onboard-LED ist dort erwartet)
    assert.deepEqual(codes(p.io, p.id), [], p.id);
    // kein Pin ist zugleich Zeile und gesperrt (auch Zusatz-Pins wie Display-DC)
    for (const r of p.io) for (const x of rowPins(r)) assert.ok(!p.fixed[x.gpio], `${p.id}: ${r.name} auf gesperrtem Pin ${x.gpio}`);
    // gesperrte Pins gibt es am Chip
    for (const g of Object.keys(p.fixed)) assert.ok(b.pins.some((x) => x.gpio === Number(g)), `${p.id}: GPIO${g}`);
  }
  // Vext: Tracker HIGH = ein, V3 LOW = ein (invertiert)
  assert.equal(getProfile('heltec-tracker')!.io.find((r) => r.name === 'VEXT_EIN')!.active, 'high');
  assert.equal(getProfile('heltec-lora32-v3')!.io.find((r) => r.name === 'VEXT_EIN')!.active, 'low');
  // Pegel aus laufender Konfiguration echter Geräte bestätigt (Quelle nennt es); Bild bleibt „docs“
  const heltec = listProfiles().filter((p) => p.id.startsWith('heltec'));
  for (const p of heltec) {
    assert.equal(p.levels, 'config', p.id);
    assert.match(p.source, /running configuration on (a )?real/, p.id);
    assert.equal(boardPins(p.chip, p.fqbn.split(':')[2])!.layouts[0].checked, 'docs', p.id);
  }
  // Akku als Zeile: Tracker Messpin GPIO1, Teiler GPIO2 HIGH, × 4,9; V3 (am echten Board gemessen 2026-12-07) GPIO1, Teiler GPIO37 HIGH, × 4,9
  const tr = getProfile('heltec-tracker')!;
  assert.deepEqual(tr.io.filter((r) => r.type === 'battery').map((r) => `${r.pin}/${r.pin2}:${r.active}:${r.factor}`), ['1/2:high:4.9']);
  const v3 = getProfile('heltec-lora32-v3')!;
  assert.deepEqual(v3.io.filter((r) => r.type === 'battery').map((r) => `${r.pin}/${r.pin2}:${r.active}:${r.factor}`), ['1/37:high:4.9']);
  assert.ok(!v3.fixed[1] && !v3.fixed[37]);
  assert.match(v3.source, /GPIO37 \(ADC_Ctrl\) HIGH = divider on/);
  // Display und GPS hängen an der Versorgung, das Display blättert mit dem Taster
  for (const p of heltec) {
    const d = p.io.find((r) => r.type === 'st7735' || r.type === 'ssd1306')!;
    assert.equal(d.power, 'VEXT_EIN', p.id);
    assert.equal(d.button, 'TASTER', p.id);
  }
  assert.equal(tr.io.find((r) => r.type === 'gnss')!.power, 'VEXT_EIN');
});

test('Hardware-Profil Tracker: erzeugter Code für Versorgung, Akku, GPS, Display (mit HA)', () => {
  const p = getProfile('heltec-tracker')!;
  const def = { name: 'tracker', project: 'p', board: { core: 'esp32:esp32@3.3.12', fqbn: p.fqbn }, profile: p.id } as DeviceDef;
  const items = p.io.map((r) => ({ ...r, ha: r.type === 'battery' || r.type === 'gnss' }));
  const h = ioHeader(def, items, { withLib: true, ha: true, family: 'esp32s3' });
  for (const inc of ['SketchyardPower.h', 'SketchyardGnss.h', 'SketchyardST7735.h']) assert.match(h, new RegExp(`#include <${inc}>`));
  assert.match(h, /SyPower VEXT_EIN\{3, true, SyStart::On, 500\};/);
  assert.match(h, /SyBattery AKKU\{1, 2, true, 4\.9f, 60000\};/);
  assert.match(h, /SyUart sy_uart0\{SyUart::HW, 1, 33, 34\};/);
  assert.match(h, /SyGnss GPS\{sy_uart0, 115200, &VEXT_EIN, 35, true, 10000\};/);
  assert.match(h, /SyST7735 ANZEIGE\{38, 40, 39, 41, 42, 21, SyST7735::Mini160x80Plugin, 1, 2, &VEXT_EIN\};/);
  assert.match(h, /ANZEIGE\.attachButton\(TASTER\);/);
  // HA: Akku Spannung + Ladestand, GPS Ort + Höhe + Satelliten
  assert.match(h, /HaSensor akku_v\{"akku_v"\};/);
  assert.match(h, /HaSensor akku_pct\{"akku_pct"\};/);
  assert.match(h, /HaDeviceTracker gps\{"gps"\};/);
  assert.match(h, /GPS\.attachTracker\(ha\.gps\);/);
  assert.match(h, /HaSensor gps_sats\{"gps_sats"\};/);
  // Display-Bibliotheken (fest, geprüft)
  assert.deepEqual(ioLibs(items), ['Adafruit ST7735 and ST7789 Library@1.12.0', 'Adafruit GFX Library@2.0.0', 'Adafruit BusIO@1.17.4']);
  // V3: OLED am I2C (Wire) mit Reset 21
  const v3 = getProfile('heltec-lora32-v3')!;
  const h3 = ioHeader({ ...def, board: { core: def.board.core, fqbn: v3.fqbn }, profile: v3.id }, v3.io, { withLib: true, ha: false, family: 'esp32s3' });
  assert.match(h3, /SySSD1306 ANZEIGE\{Wire, 17, 18, 0x3c, 21, 128, 64, 1, &VEXT_EIN, 0\};/);
  assert.match(h3, /SyPower VEXT_EIN\{36, false, SyStart::On, 500\};/);
});

test('Neue Zeilen-Arten: Prüfung der Pins, Verweise, nur ESP32', () => {
  const ctx = ctxOf('heltec-tracker');
  // Display-DC auf einem LoRa-Pin: gesperrt
  const disp: IoItem = { name: 'TFT', pin: 4, type: 'st7735', pins: { dc: 12, sclk: 5, mosi: 6 } };
  assert.deepEqual(codes([disp], 'heltec-tracker'), ['0:error:fixed']);
  assert.match(checkIo([disp], ctx)[0].text, /^DC GPIO12/);
  // doppelt in derselben Zeile
  assert.ok(codes([{ ...disp, pins: { dc: 5, sclk: 5, mosi: 6 } }], 'heltec-tracker').includes('0:error:double'));
  // Display ohne DC/SCLK/MOSI
  assert.deepEqual(codes([{ name: 'TFT', pin: 4, type: 'st7735' }], 'heltec-tracker'), ['0:error:pinmissing']);
  // Akku: Messpin muss analog sein
  assert.deepEqual(codes([{ name: 'AKKU2', pin: 47, type: 'battery' }], 'heltec-tracker'), ['0:error:noadc']);
  // GPS auch auf RP2040 (A23c): HW-Paar GP1/GP0 = uart0, sonst PIO mit Hinweis
  const pico = { board: boardPins('rp2040', 'rpipico') };
  assert.deepEqual(checkIo([{ name: 'GPS', pin: 1, type: 'gnss', pin2: 0 }], pico).map((i) => i.code), []);
  assert.deepEqual(checkIo([{ name: 'GPS', pin: 1, type: 'gnss', pin2: 4 }], pico).map((i) => i.code), ['uartpio']);
  // Verweise auf Versorgung/Taster müssen passen
  assert.throws(() => validateIo([{ name: 'GPS', pin: 33, type: 'gnss', power: 'FEHLT' }]), /power/);
  assert.throws(() => validateIo([{ name: 'LED', pin: 18, type: 'output' }, { name: 'GPS', pin: 33, type: 'gnss', power: 'LED' }]), /power/);
  assert.throws(() => validateIo([{ name: 'T', pin: 0, type: 'input' }, { name: 'D', pin: 38, type: 'st7735', button: 'T' }]), /button/);
  assert.throws(() => validateIo([{ name: 'D', pin: 38, type: 'st7735', pins: { sda: 3 } as never }]), /pins\.sda/);
  assert.throws(() => validateIo([{ name: 'D', pin: 38, type: 'st7735', panel: 'xyz' as never }]), /panel/);
});

test('Hardware-Profil: fest verbauter Pin gesperrt (Fehler mit Grund), je Zeile übersteuerbar (Hinweis)', () => {
  const rel: IoItem = { name: 'RELAIS', pin: 12, type: 'relay' };
  const iss = checkIo([rel], ctxOf('heltec-tracker'));
  assert.deepEqual(iss.map((i) => `${i.level}:${i.code}`), ['error:fixed']);
  assert.match(iss[0].text, /fest verbaut: LoRa-Reset/);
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

test('Hardware-Profil ESP-01: 1 MB DOUT, nur GPIO0–3 an der Leiste, Rest gesperrt und übersteuerbar', () => {
  const p = getProfile('esp01')!;
  assert.equal(p.fqbn, 'esp8266:esp8266:generic');
  assert.deepEqual(p.options, { eesz: '1M64', FlashMode: 'dout' });
  assert.equal(p.layout, 'esp01');
  assert.equal(p.levels, 'docs');
  assert.match(p.flash!, /GPIO0 beim Einschalten oder Reset an GND/);
  assert.match(p.flash!, /Ohne Umschalter am Adapter: GPIO0 beim Einstecken mit GND verbinden \(Drahtbrücke\)/);
  assert.match(p.flash!, /Erster Flash per USB, danach OTA/);
  assert.deepEqual(Object.keys(p.absent).map(Number), [4, 5, 12, 13, 14, 15, 16, 17]);
  const board = boardPins(p.chip, 'generic', {}, p.layout)!;
  applyProfilePins(board, p);
  const ctx = { board, absent: p.absent };
  const c = (items: IoItem[]) => checkIo(items, ctx).map((i) => `${i.row}:${i.level}:${i.code}`);
  // GPIO2: Strapping-Hinweis; GPIO1/3: Serial-Hinweis; als GPIO nutzbar
  assert.deepEqual(c([{ name: 'LED', pin: 2, type: 'output' }]), ['0:warn:strap']);
  // Pin-Hinweise des Profils: GPIO0 ohne FLASH-Taster, GPIO2 mit LED je nach Version
  assert.doesNotMatch(board.pins.find((x) => x.gpio === 0)!.strap!, /FLASH/);
  assert.match(checkIo([{ name: 'LED', pin: 2, type: 'output' }], ctx)[0].text, /LED je nach Version an TX \(ESP-01\) oder GPIO2 \(ESP-01S\)/);
  assert.equal(p.absent[17], 'nicht an der ESP-01-Leiste (A0)');
  assert.deepEqual(c([{ name: 'RELAIS', pin: 1, type: 'relay' }]), ['0:warn:pinwarn']);
  assert.deepEqual(c([{ name: 'EIN', pin: 3, type: 'input' }]), ['0:warn:pinwarn']);
  // nicht herausgeführt: Fehler mit Grund, übersteuert nur Hinweis
  const iss = checkIo([{ name: 'RELAIS', pin: 4, type: 'relay' }], ctx);
  assert.deepEqual(iss.map((i) => `${i.level}:${i.code}`), ['error:absent']);
  assert.match(iss[0].text, /nicht herausgeführt: nicht an der ESP-01-Leiste/);
  assert.deepEqual(c([{ name: 'RELAIS', pin: 4, type: 'relay', override: true }]), ['0:warn:absent']);
  // ohne Profil (generisches Modul): keine Sperre
  assert.deepEqual(checkIo([{ name: 'RELAIS', pin: 4, type: 'relay' }], { board: boardPins('esp8266', 'generic') }), []);
});

test('Hardware-Profile: jeder Text hat eine deutsche Übersetzung', async () => {
  const raw = JSON.parse(await readFile(new URL('../src/profiles.json', import.meta.url), 'utf8')) as Record<string, { hardware: string[]; io: IoItem[]; fixed: Record<string, string>; absent?: Record<string, string>; notes?: Record<string, string>; flash?: string }>;
  const texts = Object.values(raw).flatMap((p) => [...p.hardware, ...p.io.flatMap((r) => (r.label ? [r.label] : [])), ...Object.values(p.fixed), ...Object.values(p.absent ?? {}), ...Object.values(p.notes ?? {}), ...(p.flash ? [p.flash] : [])]);
  assert.deepEqual([...new Set(texts.filter((t) => !de[t]))], []);
});
