// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Assistent „Neues Modul“ (I2C): Eingaben prüfen und die Dateien eines eigenen Moduls (Manifest 1b)
 * erzeugen. Schreiben, Prüfen mit dem Loader und Einlesen: createOwnModule() in ownmodules.ts.
 *
 * Das erzeugte Modul baut sofort, misst aber nichts: readValues() gibt false zurück, bis der Nutzer
 * es füllt. Damit bleiben die Werte NAN und die HA-Entitäten „nicht verfügbar“ – nie eine erfundene 0.
 */
import { readmeDe } from './i18n/wizard-readme-de.js';
import { UserError } from './util.js';
import { tr } from './i18n.js';
import type { ModuleDef, Text } from './modules.js';

export const WIZARD_LICENSES = ['MIT', 'BSD-2-Clause', 'BSD-3-Clause'] as const;
export type WizardLicense = (typeof WIZARD_LICENSES)[number];
export const WIZARD_MAX_VALUES = 4;
export const WIZARD_MAX_ADDRESSES = 8;

export interface WizardValue {
  /** Kennung und Methodenname: t, h, lux … (a-z, 1–4 Zeichen) */
  key: string;
  name: Text;
  unit?: string;
  /** HA device_class (temperature, illuminance …), leer = keine */
  device_class?: string;
  /** Nachkommastellen in HA (0–4, Standard 1) */
  decimals?: number;
}
export interface WizardInput {
  id: string;
  title: Text;
  /** C++-Klasse, Standard Sy + id in Großschreibung (my_sensor → SyMySensor) */
  class?: string;
  /** I2C-Adressen, die erste ist der Standard ("0x23" oder Zahl) */
  addresses: (string | number)[];
  interval_ms?: number;
  values: WizardValue[];
  license?: WizardLicense;
  /** Pflicht, ohne Vorgabe: steht in LICENSE, library.properties und den SPDX-Zeilen */
  author: string;
}
/** Geprüfte Eingabe */
export interface Wizard {
  id: string;
  title: Text;
  class: string;
  addresses: string[];
  interval_ms: number;
  values: Required<WizardValue>[];
  license: WizardLicense;
  author: string;
}

const ID_RE = /^[a-z][a-z0-9_]{1,15}$/;
const KEY_RE = /^[a-z]{1,4}$/;
const CLASS_RE = /^[A-Za-z_][A-Za-z0-9_]{1,40}$/;
const DEVICE_CLASS_RE = /^[a-z_]{0,32}$/;
/** C++-Schlüsselwörter und Arduino-Makros, die kein Methodenname sein dürfen, und die festen Methoden der Klasse */
const RESERVED_KEYS = new Set(
  'and asm auto bool case char do else enum for goto if int long new not or this true try void xor min max abs sq bit cbi sbi ok good bad prep'.split(' '),
);
const hasCtl = (s: string) => /[\u0000-\u001f\u007f]/.test(s);

export const defaultClass = (id: string) => 'Sy' + id.split('_').filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join('');

/** Adresse "0x23", "35" oder 35 → "0x23"; null = ungültig */
function parseAddr(a: unknown): string | null {
  let n: number;
  if (typeof a === 'number') n = a;
  else if (typeof a === 'string' && /^0x[0-9a-f]{1,2}$/i.test(a.trim())) n = parseInt(a.trim().slice(2), 16);
  else if (typeof a === 'string' && /^\d{1,3}$/.test(a.trim())) n = Number(a.trim());
  else return null;
  if (!Number.isInteger(n) || n < 0x08 || n > 0x77) return null;
  return '0x' + n.toString(16).padStart(2, '0');
}

function text(v: unknown, what: string, max: number): Text {
  const ok = (s: unknown) => typeof s === 'string' && s.trim().length > 0 && s.trim().length <= max && !hasCtl(s);
  const t = v as Text;
  if (!t || typeof t !== 'object' || !ok(t.en) || !ok(t.de)) throw new UserError(tr('{what}: English and German, 1–{n} characters each', { what, n: max }));
  return { en: t.en.trim(), de: t.de.trim() };
}

/** Eingaben des Assistenten prüfen (Form, nicht die Belegung der id – das macht ownmodules.ts). */
export function checkWizard(raw: unknown): Wizard {
  const w = (raw ?? {}) as Partial<WizardInput>;
  if (typeof w.id !== 'string' || !ID_RE.test(w.id)) throw new UserError(tr('id: a-z, 0-9, _ (2–16 characters, starts with a letter)'));
  const title = text(w.title, tr('Title'), 32);
  const cls = w.class === undefined || w.class === '' ? defaultClass(w.id) : w.class;
  if (typeof cls !== 'string' || !CLASS_RE.test(cls)) throw new UserError(tr('Class: a C++ name (A-Z a-z 0-9 _, starts with a letter)'));
  if (/^sketchyard/i.test(cls)) throw new UserError(tr('Class: the name Sketchyard is reserved'));
  if (!Array.isArray(w.addresses) || !w.addresses.length) throw new UserError(tr('I2C address: at least one'));
  if (w.addresses.length > WIZARD_MAX_ADDRESSES) throw new UserError(tr('I2C address: at most {n}', { n: WIZARD_MAX_ADDRESSES }));
  const addresses: string[] = [];
  for (const a of w.addresses) {
    const p = parseAddr(a);
    if (!p) throw new UserError(tr('I2C address “{addr}”: 0x08–0x77 (7 bit)', { addr: String(a) }));
    if (addresses.includes(p)) throw new UserError(tr('I2C address {addr} twice', { addr: p }));
    addresses.push(p);
  }
  const interval = w.interval_ms === undefined ? 10000 : w.interval_ms;
  if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < 100 || interval > 3_600_000) throw new UserError(tr('Measure every ms: 100–3600000'));
  if (!Array.isArray(w.values) || !w.values.length) throw new UserError(tr('Values: at least one'));
  if (w.values.length > WIZARD_MAX_VALUES) throw new UserError(tr('Values: at most {n}', { n: WIZARD_MAX_VALUES }));
  const values: Required<WizardValue>[] = [];
  for (const v of w.values as Partial<WizardValue>[]) {
    if (!v || typeof v.key !== 'string' || !KEY_RE.test(v.key)) throw new UserError(tr('Value key: a-z, 1–4 characters (t, h, p, lux …)'));
    if (RESERVED_KEYS.has(v.key)) throw new UserError(tr('Value key “{key}” is reserved in C++/Arduino – choose another one', { key: v.key }));
    if (values.some((x) => x.key === v.key)) throw new UserError(tr('Value key “{key}” twice', { key: v.key }));
    const name = text(v.name, tr('Name of value {key}', { key: v.key }), 32);
    const unit = v.unit === undefined ? '' : v.unit;
    if (typeof unit !== 'string' || unit.trim().length > 16 || hasCtl(unit)) throw new UserError(tr('Unit of value {key}: at most 16 characters', { key: v.key }));
    const dc = v.device_class === undefined ? '' : v.device_class;
    if (typeof dc !== 'string' || !DEVICE_CLASS_RE.test(dc)) throw new UserError(tr('HA device class of value {key}: a-z and _ (e.g. temperature), or empty', { key: v.key }));
    const dec = v.decimals === undefined ? 1 : v.decimals;
    if (typeof dec !== 'number' || !Number.isInteger(dec) || dec < 0 || dec > 4) throw new UserError(tr('Decimals of value {key}: 0–4', { key: v.key }));
    values.push({ key: v.key, name, unit: unit.trim(), device_class: dc, decimals: dec });
  }
  const license = w.license === undefined ? 'MIT' : w.license;
  if (!WIZARD_LICENSES.includes(license as WizardLicense)) throw new UserError(tr('Licence: {list}', { list: WIZARD_LICENSES.join(', ') }));
  const author = typeof w.author === 'string' ? w.author.trim() : '';
  if (author.length < 2 || author.length > 80 || hasCtl(author)) throw new UserError(tr('Author: your name or nickname (2–80 characters) – it goes into LICENSE'));
  return { id: w.id, title, class: cls, addresses, interval_ms: interval, values, license: license as WizardLicense, author };
}

// ---------- Dateien ----------

/** C++-Zeichenkette; Nicht-ASCII als UTF-8-Bytes \xNN (getrennt, damit eine folgende Hex-Ziffer nicht mitgelesen wird) */
export function cString(s: string): string {
  let out = '"';
  let afterHex = false;
  for (const b of Buffer.from(s, 'utf8')) {
    const c = String.fromCharCode(b);
    if (b >= 0x80) {
      out += '\\x' + b.toString(16).toUpperCase().padStart(2, '0');
      afterHex = true;
      continue;
    }
    if (afterHex && /[0-9A-Fa-f]/.test(c)) out += '" "';
    afterHex = false;
    if (c === '"' || c === '\\') out += '\\' + c;
    else out += c;
  }
  return out + '"';
}
/** Text für eine C++-Kommentarzeile (kein Zeilenende, kein Kommentarende) */
const cmt = (s: string) => s.replace(/\*\//g, '* /');
const cap = (k: string) => k[0].toUpperCase() + k.slice(1);
const valueDesc = (v: Required<WizardValue>) => `${v.name.en}${v.unit ? `, ${v.unit}` : ''}`;

export function wizardManifest(w: Wizard): ModuleDef {
  return {
    id: w.id,
    format: 1,
    version: '0.1.0',
    license: w.license,
    text: w.title.de,
    title: w.title,
    group: 'sensor',
    class: w.class,
    include: `${w.class}.h`,
    check: 'kind',
    pins: [
      { key: 'pin', role: 'SDA', need: 'i2c', share: 'i2c' },
      { key: 'pin2', role: 'SCL', need: 'i2c', share: 'i2c' },
    ],
    i2c: { addresses: w.addresses },
    ctor: ['{@wire}', '{pin}', '{pin2}', '{@addr}', `{interval_ms=${w.interval_ms}}`],
    ha: { entities: w.values.map((v) => ({ v: v.key, suffix: `_${v.key}`, name: v.name, attach: `attach${cap(v.key)}` })) },
    calls: [
      ...w.values.map((v) => ({ code: `.${v.key}()`, text: { en: `${valueDesc(v)} (NAN without a valid value)`, de: `${v.name.de}${v.unit ? `, ${v.unit}` : ''} (NAN ohne gültigen Wert)` } })), // i18n-ok: Modultext en/de
      { code: '.ok()', text: { en: 'last measurement valid', de: 'letzte Messung gültig' } }, // i18n-ok
    ],
  };
}

function header(w: Wizard, year: number): string {
  const C = w.class;
  const n = w.values.length;
  const getters = w.values.map((v, i) => `  /** ${cmt(valueDesc(v))} – NAN without a valid value */\n  float ${v.key}() const { return v_[${i}]; }`).join('\n');
  const attaches = w.values
    .map((v, i) => `  void attach${cap(v.key)}(HaSensor& s) { prep(${i}, s, ${cString(v.device_class)}, ${cString(v.unit)}, ${v.decimals}); }`)
    .join('\n');
  const slots = w.values.map((v, i) => `v[${i}] = ${v.key} (${cmt(valueDesc(v))})`).join(', ');
  return `// SPDX-FileCopyrightText: ${year} ${cmt(w.author)}
// SPDX-License-Identifier: ${w.license}
#pragma once
// ${cmt(w.title.en)} – own module for the Sketchyard pin table (type ${w.id}, I2C).
// Made with the assistant "New module". Values: ${w.values.map((v) => `${v.key}() ${cmt(valueDesc(v))}`).join('; ')}.
//
// TODO: fill readValues() below (and setup() if the sensor needs it). Until then readValues()
//       returns false: all values stay NAN and Home Assistant shows "unavailable" – never a made-up 0.
//
//   ${C} sensor{Wire, SDA, SCL, ${w.addresses[0]}};   // in the pin table Sketchyard writes this line for you
//   float x = sensor.${w.values[0].key}();               // NAN without a valid value
#include <SketchyardIO.h>
#include <Wire.h>
#include <math.h>
#include <sy/i2c.h>

class ${C} : public sy::IoItem {
public:
  static constexpr uint8_t VALUES = ${n};
  static constexpr uint32_t MIN_INTERVAL_MS = 100;

  ${C}(TwoWire& w, uint8_t sda, uint8_t scl, uint8_t addr = ${w.addresses[0]}, uint32_t intervalMs = ${w.interval_ms})
      : IoItem(sda), w_(w), sda_(sda), scl_(scl), addr_(addr), every_(intervalMs < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : intervalMs) {
    for (float& x : v_) x = NAN;
  }

${getters}
  /** Last measurement valid? false until the first one and after 3 errors in a row */
  bool ok() const { return ok_; }
  /** Errors in a row */
  uint8_t errors() const { return fails_; }
  uint8_t address() const { return addr_; }
  void setInterval(uint32_t ms) { every_ = ms < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : ms; }

#if SY_HA
${attaches}
#endif

  void begin() override {}  // the bus starts at the first measurement, like the built-in I2C sensors

  void update(uint32_t now) override {
    uint32_t wait = fails_ && every_ > RETRY_MS ? RETRY_MS : every_;
    if (started_ && now - at_ < wait) return;
    started_ = true;
    at_ = now;
    sy::i2cBegin(w_, sda_, scl_);
    if (!sy::i2cPing(w_, addr_)) {
      up_ = false;  // not connected (or gone): set up again when it answers
      return bad();
    }
    if (!up_) up_ = setup();
    float v[VALUES];
    for (float& x : v) x = NAN;
    if (up_ && readValues(v) && allFinite(v)) return good(v);
    up_ = false;
    bad();
  }

private:
  // ===================================================================================
  //  Your part. Keep both functions short: no delay() over 10 ms, no waiting loop
  //  without a time limit – the device must keep running (WiFi, MQTT, buttons).
  // ===================================================================================

  /** Set the sensor up once it answers (again after it was gone). false = try again next time. */
  bool setup() {
    // Example: return writeReg8(0x01, 0x80);   // register and value from the datasheet
    return true;
  }

  /**
   * One measurement: ${slots}.
   * Return true only when all values are valid. false (or a NAN value) = failed measurement;
   * after 3 in a row ok() is false, the values are NAN and Home Assistant shows "unavailable".
   */
  bool readValues(float v[VALUES]) {
    // TODO: read your sensor here (registers and conversion from the datasheet). Example:
    //   uint16_t raw;
    //   if (!readReg16(0x00, raw)) return false;
    //   v[0] = raw * 0.01f;
    (void)v;
    return false;  // TODO: return true once v[] is filled – until then HA shows "unavailable"
  }

  // ---------- I2C helpers (16 bit: high byte first; see the datasheet) ----------
  bool writeReg8(uint8_t reg, uint8_t val) {
    w_.beginTransmission(addr_);
    w_.write(reg);
    w_.write(val);
    return w_.endTransmission() == 0;
  }
  bool readRegs(uint8_t reg, uint8_t* buf, uint8_t len) {
    w_.beginTransmission(addr_);
    w_.write(reg);
    if (w_.endTransmission(false) != 0) return false;
    if (w_.requestFrom(addr_, len) != len) return false;
    for (uint8_t i = 0; i < len; i++) buf[i] = (uint8_t)w_.read();
    return true;
  }
  bool readReg8(uint8_t reg, uint8_t& out) { return readRegs(reg, &out, 1); }
  bool readReg16(uint8_t reg, uint16_t& out) {
    uint8_t b[2];
    if (!readRegs(reg, b, 2)) return false;
    out = (uint16_t)(b[0] << 8 | b[1]);
    return true;
  }

  // ---------- Bookkeeping (no change needed) ----------
  static constexpr uint8_t FAIL_LIMIT = 3;
  static constexpr uint32_t RETRY_MS = 2500;

  static bool allFinite(const float* v) {
    for (uint8_t i = 0; i < VALUES; i++)
      if (!isfinite(v[i])) return false;
    return true;
  }
  void good(const float* v) {
    fails_ = 0;
    ok_ = true;
    for (uint8_t i = 0; i < VALUES; i++) {
      v_[i] = v[i];
#if SY_HA
      if (ha_[i]) {
        if (!ha_[i]->isAvailable()) ha_[i]->setAvailability(true);
        ha_[i]->setValue(v[i]);
      }
#endif
    }
  }
  void bad() {
    if (fails_ < 255) fails_++;
    if (fails_ != FAIL_LIMIT) return;
    ok_ = false;
    for (uint8_t i = 0; i < VALUES; i++) {
      v_[i] = NAN;
#if SY_HA
      if (ha_[i]) ha_[i]->setAvailability(false);
#endif
    }
  }

  TwoWire& w_;
  uint8_t sda_, scl_, addr_;
  uint32_t every_, at_ = 0;
  float v_[VALUES];
  uint8_t fails_ = 0;
  bool ok_ = false, up_ = false, started_ = false;
#if SY_HA
  HaSensor* ha_[VALUES] = {};
  void prep(uint8_t i, HaSensor& s, const char* cls, const char* unit, int8_t decimals) {
    ha_[i] = &s;
    if (*cls) s.setDeviceClass(cls);
    if (*unit) s.setUnit(unit);
    s.setStateClass("measurement");
    s.setPrecision(decimals);
    s.setAvailability(false);  // "unavailable" until the first valid measurement
  }
#endif
};
`;
}

function licenseText(w: Wizard, year: number): string {
  const c = `Copyright (c) ${year} ${w.author}`;
  if (w.license === 'MIT')
    return `MIT License

${c}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
  const three = w.license === 'BSD-3-Clause';
  return `${three ? 'BSD 3-Clause' : 'BSD 2-Clause'} License

${c}

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
${
  three
    ? `
3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.
`
    : ''
}
THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
`;
}

function readme(w: Wizard, lang: 'en' | 'de'): string {
  const vals = w.values.map((v) => `| \`${v.key}()\` | ${lang === 'de' ? v.name.de : v.name.en} | ${v.unit || '–'} | ${v.device_class || '–'} |`).join('\n');
  if (lang === 'de') return readmeDe(w, vals);
  return `# ${w.title.en}

Own module for Sketchyard (type \`${w.id}\` in the pin table, I2C, address ${w.addresses.join(' / ')}).
Made with the assistant "New module".

| Call | Value | Unit | HA device class |
|---|---|---|---|
${vals}

## Still to do

**\`readValues()\` in \`src/${w.class}.h\` is still empty** (TODO). Until it is filled it returns \`false\`:
all values stay \`NAN\` and Home Assistant shows the entities as **unavailable** – never a 0.

1. Put the registers and the conversion from the datasheet into \`readValues()\` (there is an example in
   the code), and into \`setup()\` if needed.
2. In Sketchyard, create a device with this type and build it.
3. Raise \`version\` in \`module.json\` and \`library.properties\` with every change.

## Checklist before sharing

- [ ] Datasheet link: …
- [ ] Tested on board: …
- [ ] Invalid measurement → \`false\` or \`NAN\`, **never 0**
- [ ] No \`delay()\` over 10 ms, no waiting loop without a time limit
- [ ] I2C addresses in \`module.json\` compared with the datasheet
- [ ] \`LICENSE\` and author are right; code from others only with a matching licence
- [ ] Test build in Sketchyard (or a host test) succeeded
- [ ] id \`${w.id}\` is free (not a built-in or bundled type)

Licence: ${w.license} – see \`LICENSE\`.
`;
}

/** Alle Dateien des neuen Moduls (relativer Pfad → Inhalt) */
export function wizardFiles(w: Wizard, lang: 'en' | 'de', year = new Date().getFullYear()): Record<string, string> {
  const props = [
    `name=${w.class}`,
    'version=0.1.0',
    `author=${w.author}`,
    `maintainer=${w.author}`,
    `sentence=${w.title.en} (own module for the Sketchyard pin table, type ${w.id}).`,
    'paragraph=Needs the Sketchyard device library.',
    'category=Sensors',
    'architectures=*',
    `includes=${w.class}.h`,
    '',
  ].join('\n');
  return {
    'module.json': JSON.stringify(wizardManifest(w), null, 2) + '\n',
    'library.properties': props,
    LICENSE: licenseText(w, year),
    'README.md': readme(w, lang),
    [`src/${w.class}.h`]: header(w, year),
  };
}
