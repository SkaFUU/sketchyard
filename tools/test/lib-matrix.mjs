// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only

/*
 * Baumatrix der Geräte-Bibliothek: jeder Baustein/Schalter mindestens einmal je passender Chip-Familie.
 * Pflicht vor jedem Release (1.0.1: Tiefschlaf über WLAN baute seit 0.20 nicht, kein Test hatte es gemerkt).
 *   node tools/test/lib-matrix.mjs --config <arduino-cli.yaml> [--cli <arduino-cli>] [--lib <Ordner>]
 *        [--work <Ordner>] [--nur sleep,lora] [--parallel 3] [--liste]
 * Nur kompilieren, kein Flash. Zugangsdaten und Schlüssel sind erfunden (192.0.2.x = Doku-Netz).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const LIB = path.resolve(opt('--lib', fileURLToPath(new URL('../../device-lib/Sketchyard', import.meta.url))));
const WORK = path.resolve(opt('--work', path.join(os.tmpdir(), 'sy-matrix')));
const CLI = opt('--cli', process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Sketchyard', 'bin', 'arduino-cli.exe') : 'arduino-cli');
const NUR = opt('--nur')?.split(',');
const PAR = Number(opt('--parallel', 3));

const B = {
  esp32: ['esp32:esp32:esp32', 'esp32:esp32 (3.3.12)'],
  c3: ['esp32:esp32:esp32c3', 'esp32:esp32 (3.3.12)'],
  s2: ['esp32:esp32:esp32s2', 'esp32:esp32 (3.3.12)'],
  s3: ['esp32:esp32:esp32s3', 'esp32:esp32 (3.3.12)'],
  wt32: ['esp32:esp32:wt32-eth01', 'esp32:esp32 (3.3.12)'],
  tracker: ['esp32:esp32:heltec_wireless_tracker', 'esp32:esp32 (3.3.12)'],
  esp8266: ['esp8266:esp8266:nodemcuv2', 'esp8266:esp8266 (3.1.2)'],
  picow: ['rp2040:rp2040:rpipicow', 'rp2040:rp2040 (5.6.1)'],
  evb: ['rp2040:rp2040:wiznet_5500_evb_pico2', 'rp2040:rp2040 (5.6.1)'],
  mega: ['arduino:avr:mega', 'arduino:avr (1.8.6)'],
};
const q = (s) => `"${s}"`;
const MQTT = { SY_MQTT_HOST: q('192.0.2.10'), SY_MQTT_USER: q('u'), SY_MQTT_PASSWORD: q('testtest') };
const WIFI = { SY_NETWORK: 1, SY_WIFI_SSID: q('TestNet'), SY_WIFI_PASSWORD: q('testtest') };
const REPORT = { ...MQTT, SY_STATUS: 1, SY_LOGS: 1, SY_HA: 1 };
const TIME = { SY_TIME: 1, SY_TIME_TZ: q('CET-1CEST,M3.5.0,M10.5.0/3'), SY_LAT: '48.0f', SY_LON: '14.0f' };
const WLANPLUS = { SY_AP_AFTER_S: 300, SY_AP_PASSWORD: q('testtest'), SY_IMPROV: 1, SY_WIFI_TX_QDBM: 34 };
const ALLES = { ...WIFI, ...REPORT, ...TIME, ...WLANPLUS, SY_HA_VALUES: 2, SY_LANG_DE: 1, SY_LOG_LEVEL: 0 };
const SLEEP = { SY_SLEEP: 1, SY_SLEEP_S: 300, SY_SLEEP_AWAKE_S: 30 };
const PIN = { SY_SLEEP_WAKE_PIN: 4, SY_SLEEP_WAKE_LEVEL: 1 };
const RADIO = { SY_LORA_FREQ_HZ: 869525000, SY_LORA_BW_HZ: 125000, SY_LORA_SF: 7, SY_LORA_CR: 5, SY_LORA_SYNC: '0x12', SY_LORA_TCXO_MV: 1800, SY_LORA_DBM: 14 };
const K = (c) => q(c.repeat(32));
const NODE = { SY_NETWORK: 0, SY_LORA: 1, SY_HA: 1, SY_LORA_KEY: K('1'), SY_LORA_NET_ID: 77, SY_LORA_CMD_RESERVE_PCT: 20, SY_LORA_POLL_S: 10, SY_HA_ASSUME_STATE: 1, ...RADIO };
const KDF = { SY_LORA_KDF: 1, SY_LORA_LABEL: q('Test') };
const GW = { ...WIFI, ...REPORT, SY_LORA_GW: 1, SY_LORA_GW_CMD_TTL_S: 1800, ...RADIO };
const GWDEV = { SY_LORA_GW_N: 1, SY_LORA_GW_NAME_0: q('node1'), SY_LORA_GW_KEY_0: K('2'), SY_LORA_GW_HA_0: q('node1'), SY_LORA_GW_LABEL_0: q('Node 1') };

const EASY = `#include <Sketchyard.h>\nSketchyard node;\nvoid setup() { node.begin(); }\nvoid loop() { node.loop(); }\n`;
const HA = `#include <Sketchyard.h>
Sketchyard node;
HaSensor t("t");
HaSwitch sw("sw");
uint32_t n = 0;
void setup() { node.begin(); t.setUnit("%"); sw.setRestore(true); }
void loop() { node.loop(); t.setValue((unsigned long)++n); }
`;
const SCHLAF = HA.replace('void loop() { node.loop();', 'void loop() { node.loop(); node.sleepWhenDone();');
const WATCH = `\nint soll = 5;\nSY_WATCH(n, "n");\nSY_WATCH_RW(soll, "soll", 0, 10);\nHaValue v1("a"), v2("b");\nPersist<uint32_t> cnt("cnt", 0);\n`;
const ALL = HA + WATCH;
const DUAL = HA + `\nSyShared<int> s;\nvoid loop1() { node.loop1(); s.set(1); }\n`;
const NUR_LIB = ['PLC', 'Power', 'Gnss', 'LCD', 'PCF8574', 'HX711', 'DFPlayer', 'LD2410', 'ModbusRtu', 'Ext'];
const MIT_LIB = ['BME280', 'BMP280', 'DHT', 'DS18B20', 'SHT3x', 'SSD1306', 'ST7735'];
const HEAD = [...NUR_LIB, ...MIT_LIB].map((h) => `#include <Sketchyard${h}.h>\n`).join('') + HA;
const HEADLIBS = ['Adafruit_BME280_Library', 'Adafruit_BMP280_Library', 'Adafruit_BusIO', 'Adafruit_GFX_Library', 'Adafruit_SHT31_Library', 'Adafruit_SSD1306', 'Adafruit_ST7735_and_ST7789_Library', 'Adafruit_Unified_Sensor', 'DallasTemperature', 'DHT_sensor_library', 'OneWire'];
const AVR = `#include <SPI.h>\n#include <Ethernet.h>\n#include <SketchyardHA.h>\nEthernetClient c;\nSketchyardHA ha(c, "m", "m");\nHaSensor t("t");\nHaSwitch sw("sw");\nvoid setup() { ha.begin("192.0.2.10", 1883, "u", "testtest"); }\nvoid loop() { ha.loop(); t.setValue(1UL); }\n`;
const RL = ['RadioLib'];

/** Name → [Board, Schalter, Sketch, Bibliotheken] */
const FAELLE = {
  'alles-esp32': ['esp32', ALLES, ALL],
  'alles-c3': ['c3', ALLES, ALL],
  'alles-s3': ['s3', ALLES, ALL],
  'alles-esp8266': ['esp8266', ALLES, ALL],
  'alles-picow': ['picow', { ...ALLES, SY_IMPROV: 0, SY_WIFI_TX_QDBM: undefined }, ALL],
  'nurnetz-c3': ['c3', { ...WIFI }, EASY],
  'nurnetz-ohneota-esp8266': ['esp8266', { ...WIFI, SY_OTA: 0 }, EASY],
  'ohnenetz-esp32': ['esp32', { SY_NETWORK: 0 }, EASY],
  'nurlog-esp32': ['esp32', { ...WIFI, ...MQTT, SY_LOGS: 1, SY_OTA: 0 }, EASY],
  'sleep-esp32': ['esp32', { ...ALLES, ...SLEEP, ...PIN, SY_SLEEP_DIAG: 1 }, SCHLAF + WATCH],
  'sleep-c3': ['c3', { ...WIFI, ...REPORT, ...SLEEP }, SCHLAF],
  'sleep-s3-nurpin': ['s3', { ...WIFI, ...REPORT, ...SLEEP, ...PIN, SY_SLEEP_S: 0 }, SCHLAF],
  'sleep-esp8266': ['esp8266', { ...ALLES, ...SLEEP }, SCHLAF + WATCH],
  'sleep-nurnetz-c3': ['c3', { ...WIFI, ...SLEEP }, EASY],
  'sleep-nurlog-c3': ['c3', { ...WIFI, ...MQTT, SY_LOGS: 1, ...SLEEP }, EASY],
  'lan-esp32': ['wt32', { ...REPORT, ...TIME, SY_NETWORK: 2, SY_ETH_CHIP: 8720 }, HA],
  'lan-rueckfall-esp32': ['wt32', { ...REPORT, SY_NETWORK: 2, SY_ETH_CHIP: 8720, SY_ETH_WIFI_SSID: q('TestNet'), SY_ETH_WIFI_PASSWORD: q('testtest') }, HA],
  'lan-w5500': ['evb', { ...REPORT, ...TIME, SY_NETWORK: 2, SY_ETH_CHIP: 5500, SY_ETH_RST: 20 }, HA],
  'lan-w5100s': ['evb', { ...REPORT, SY_NETWORK: 2, SY_ETH_CHIP: 5100 }, HA],
  'lan-enc28j60': ['evb', { ...REPORT, SY_NETWORK: 2, SY_ETH_CHIP: 28 }, HA],
  'zweikern-esp32': ['esp32', { ...WIFI, ...REPORT }, DUAL],
  'zweikern-pico': ['picow', { ...WIFI, ...REPORT }, DUAL],
  'lora-knoten': ['tracker', NODE, HA, RL],
  'lora-knoten-kdf-c3': ['c3', { ...NODE, ...KDF }, HA, RL],
  'lora-knoten-sleep': ['tracker', { ...NODE, ...KDF, ...SLEEP }, SCHLAF, RL],
  'lora-gateway-netkey': ['tracker', { ...GW, ...GWDEV, SY_LORA_GW_NETKEY: K('3') }, HA, RL],
  'lora-gateway-s2': ['s2', { ...GW, ...GWDEV, SY_LORA_GW_NETKEY: K('3') }, HA, RL],
  'lora-gateway-voll-c3': ['c3', { ...GW, ...GWDEV, SY_LORA_GW_NETKEY: K('3'), SY_LORA_GW_DYN: 17 }, HA, RL],
  'lora-gateway-liste-esp32': ['esp32', { ...GW, ...GWDEV, SY_LORA_GW_NET_ID: 77, SY_LORA_GW_CLEAR_BLOCKS: 1 }, HA, RL],
  'module-esp32': ['esp32', { ...WIFI, ...REPORT }, HEAD, HEADLIBS],
  'module-esp8266': ['esp8266', { ...WIFI, ...REPORT }, HEAD, HEADLIBS],
  'module-picow': ['picow', { ...WIFI, ...REPORT }, HEAD, HEADLIBS],
  'schlank-mega': ['mega', {}, AVR, ['Ethernet']],
};
const namen = Object.keys(FAELLE).filter((n) => !NUR || NUR.some((x) => n.includes(x)));
if (args.includes('--liste')) {
  console.log(namen.join('\n'));
  process.exit(0);
}
const CONFIG = opt('--config');
if (!CONFIG || !namen.length) {
  console.error(CONFIG ? 'kein Fall passt zu --nur' : '--config <arduino-cli.yaml> fehlt');
  process.exit(2);
}
const YAML = fs.readFileSync(CONFIG, 'utf8');
const DATA = /^\s*data:\s*["']?(.+?)["']?\s*$/m.exec(YAML)?.[1] ?? '';
const intern = path.join(DATA, 'internal');
function libDir(name) {
  const d = fs.readdirSync(intern).find((x) => x.replace(/_\d+\.\d+\.\d+_[0-9a-f]+$/, '') === name);
  if (!d) throw new Error(`Bibliothek ${name} fehlt in ${intern}`);
  const sub = path.join(intern, d);
  return path.join(sub, fs.readdirSync(sub)[0]).replace(/\\/g, '/');
}

// Im Profil-Bau gelten die additional_urls der Konfiguration nicht: den passenden Index ins Profil schreiben.
const URLS = [...YAML.matchAll(/^\s*-\s*["']?(https?:\/\/\S+?)["']?\s*$/gm)].map((m) => m[1]);
function indexUrl(core) {
  const u = URLS.find((x) => path.posix.basename(x).includes(core.split(':')[0]));
  return u ? `        platform_index_url: ${u}\n` : '';
}

function baue(name) {
  const [board, defs, sketch, libs = []] = FAELLE[name];
  // Ein Sketch- und Build-Ordner je Board: Core und Netz-Bibliotheken werden nur beim ersten Fall gebaut.
  const dir = path.join(WORK, 'k', board);
  fs.mkdirSync(dir, { recursive: true });
  const alle = { SKETCHYARD: 1, SKETCHYARD_DEVICE: q('matrix'), FW_VERSION: q('1'), ...defs };
  fs.writeFileSync(path.join(dir, 'sketchyard_config.h'), '#pragma once\n' + Object.entries(alle).filter(([, v]) => v !== undefined).map(([k, v]) => `#define ${k} ${v}\n`).join(''));
  fs.writeFileSync(path.join(dir, `${board}.ino`), `#include "sketchyard_config.h"\n${sketch}`);
  const [fqbn, core] = B[board];
  const l = [LIB.replace(/\\/g, '/'), ...libs.map(libDir)].map((d) => `      - dir: ${d}\n`).join('');
  fs.writeFileSync(path.join(dir, 'sketch.yaml'), `profiles:\n  x:\n    fqbn: ${fqbn}\n    platforms:\n      - platform: ${core}\n${indexUrl(core)}    libraries:\n${l}default_profile: x\n`);
  const t0 = Date.now();
  return new Promise((res) => {
    const p = spawn(CLI, ['--config-file', CONFIG, 'compile', '--jobs', '4', '--build-path', path.join(WORK, 'b', board), dir], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('error', (e) => (out += `error: ${e.message}`));
    p.on('close', (code) => {
      const s = Math.round((Date.now() - t0) / 1000);
      const zahl = [...out.matchAll(/ (\d+) [Bb]ytes? \((\d+)%\)/g)].map((m) => `${m[2]} %`);
      console.log(`${code === 0 ? 'OK    ' : 'FEHLER'} ${name.padEnd(26)} ${String(s).padStart(4)} s  ${zahl.length ? `Flash ${zahl[0]}, RAM ${zahl[1] ?? '-'}` : ''}`);
      if (code !== 0) console.log((out.match(/^.*(error|Error|Fehler|undefined reference|overflow).*$/gm) ?? out.trim().split('\n').slice(-6)).slice(0, 6).map((x) => `       ${x.trim()}`).join('\n'));
      res(code === 0);
    });
  });
}

// Je Board nacheinander (gemeinsamer Ordner), mehrere Boards gleichzeitig; die längste Reihe zuerst.
const reihen = Object.keys(B).map((b) => namen.filter((n) => FAELLE[n][0] === b)).filter((r) => r.length).sort((a, b) => b.length - a.length);
const fehler = [];
await Promise.all(
  Array.from({ length: PAR }, async () => {
    for (let r = reihen.shift(); r; r = reihen.shift()) for (const n of r) if (!(await baue(n))) fehler.push(n);
  }),
);
console.log(`\n${namen.length - fehler.length}/${namen.length} gebaut${fehler.length ? ` – FEHLER: ${fehler.join(', ')}` : ''}`);
process.exit(fehler.length ? 1 : 0);