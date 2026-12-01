import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectDir, readProjectFile } from './store.js';
import { ensureDir, exists, safeJoin, UserError, writeFileAtomic } from './util.js';

/*
 * Projektvorlage und „Neues Modul“. Grundsatz: Hilfen sind Angebote – die App ändert Code nur auf
 * Knopfdruck, vorher sieht man den Unterschied (moduleChange liefert vorher/nachher).
 */

export type ProjectTemplate = 'modules' | 'empty';

const ino = (name: string) => `// ${name} – Hauptprogramm
// Hier nur Module einbinden, in setup() starten und in loop() aufrufen.
// Die eigentliche Arbeit steckt in den Modulen unter src/ (je Funktionseinheit ein Modul,
// wie ein FB in der SPS). loop() darf nie warten – Zeiten über millis().
#include "src/config.h"
#include "src/net.h"
#include "src/blinker.h"

Net net;
Blinker blinker(LED_PIN, BLINK_MS);

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.print(F("${name} Version "));
  Serial.println(FW_VERSION);
  net.begin();
  blinker.begin();
}

void loop() {
  net.update();
  blinker.update();
}
`;

const CONFIG_H = `#pragma once
// Pins, Konstanten und Startwerte an einer Stelle (wie eine Symboltabelle).
// Werte je Gerät kommen aus der Gerätedefinition (Parameter → sketchyard_config.h, wird beim
// Bauen erzeugt). Was dort fehlt, bekommt hier einen Standardwert.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// Name im Netzwerk (mDNS) – Standard: Gerätename in Sketchyard
#ifndef HOSTNAME
#ifdef SKETCHYARD_DEVICE
#define HOSTNAME SKETCHYARD_DEVICE
#else
#define HOSTNAME "sketchyard-device"
#endif
#endif

// OTA-Passwort: Standard ist das Passwort aus der Gerätedefinition (ota: password)
#if !defined(OTA_PASSWORD) && defined(SKETCHYARD_OTA_PASSWORD)
#define OTA_PASSWORD SKETCHYARD_OTA_PASSWORD
#endif

// LED für das Beispielmodul
#ifndef LED_PIN
#ifdef LED_BUILTIN
#define LED_PIN LED_BUILTIN
#else
#define LED_PIN 2
#endif
#endif
#ifndef BLINK_MS
#define BLINK_MS 1000
#endif
`;

const NETWORK_H = `#pragma once
// Netzwerk und OTA (ArduinoOTA). Mit Meilenstein 4 übernimmt das ein Sketchyard-Baustein;
// bis dahin steht der Code hier offen und kann angepasst werden.
#include "config.h"

class Net {
public:
  void begin();   // verbinden (wartet beim Start), OTA starten
  void update();  // in jedem loop()-Durchlauf: OTA bedienen, Verbindung prüfen
  bool connected() const;
};
`;

const NETWORK_CPP = `#include "net.h"

// ---------- Netzwerk je Board ----------
#if defined(ARDUINO_ARCH_RP2040) && (defined(ARDUINO_RASPBERRY_PI_PICO_W) || defined(ARDUINO_RASPBERRY_PI_PICO_2W))
#define NET_WIFI
#include <WiFi.h>
#elif defined(ARDUINO_ARCH_RP2040)
// WIZnet W5500-EVB-Pico / -Pico2: Ethernet über lwIP (CS = GPIO17, SPI0)
#define NET_W5500
#include <W5500lwIP.h>
#include <pico/unique_id.h>
static Wiznet5500lwIP eth(17);
#elif defined(ESP8266)
#define NET_WIFI
#include <ESP8266WiFi.h>
#elif defined(ESP32)
#define NET_WIFI
#include <WiFi.h>
#else
#define NET_NONE  // z. B. AVR: Netzwerk hier selbst ergänzen
#endif

#ifdef NET_WIFI
#ifndef WIFI_SSID
#error "WIFI_SSID fehlt: in der Gerätedefinition unter Parameter eintragen (z. B. !secret wifi_ssid)"
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD ""
#endif
#endif

#ifndef NET_NONE
#include <ArduinoOTA.h>
#endif

static void restart() {
#if defined(ARDUINO_ARCH_RP2040)
  rp2040.reboot();
#elif defined(ESP8266) || defined(ESP32)
  ESP.restart();
#endif
}

void Net::begin() {
#if defined(NET_WIFI)
  WiFi.mode(WIFI_STA);
#if defined(ESP8266) || defined(ESP32)
  WiFi.setHostname(HOSTNAME);
#endif
#if defined(ESP8266)
  // Mehrere Access-Points mit gleichem Namen: den stärksten fest wählen (ESP8266 wird
  // sonst manchmal abgelehnt)
  int best = -1, n = WiFi.scanNetworks();
  for (int i = 0; i < n; i++)
    if (WiFi.SSID(i) == WIFI_SSID && (best < 0 || WiFi.RSSI(i) > WiFi.RSSI(best))) best = i;
  if (best >= 0) WiFi.begin(WIFI_SSID, WIFI_PASSWORD, WiFi.channel(best), WiFi.BSSID(best));
  else WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  WiFi.scanDelete();
#else
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
#endif
  Serial.print(F("WLAN verbinden"));
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print('.');
    if (millis() - t0 > 30000UL) {
      Serial.println(F(" kein WLAN -> Neustart"));
      restart();
    }
  }
  Serial.print(F(" IP "));
  Serial.println(WiFi.localIP());
#elif defined(NET_W5500)
  // MAC aus der Chip-ID (lokal verwaltet), damit mehrere Boards nicht kollidieren
  pico_unique_board_id_t id;
  pico_get_unique_board_id(&id);
  uint8_t mac[6] = {0x02, id.id[3], id.id[4], id.id[5], id.id[6], id.id[7]};
  eth.setHostname(HOSTNAME);
  if (!eth.begin(mac)) {
    Serial.println(F("W5500 nicht gefunden -> Neustart in 10 s"));
    delay(10000);
    restart();
  }
  Serial.print(F("Ethernet verbinden"));
  unsigned long t0 = millis();
  while (!eth.connected()) {
    delay(250);
    Serial.print('.');
    if (millis() - t0 > 60000UL) {
      Serial.println(F(" kein Link -> Neustart"));
      restart();
    }
  }
  Serial.print(F(" IP "));
  Serial.println(eth.localIP());
#else
  Serial.println(F("Kein Netzwerk für dieses Board in der Vorlage – src/net.cpp ergänzen"));
#endif

#ifndef NET_NONE
  ArduinoOTA.setHostname(HOSTNAME);
#ifdef SKETCHYARD_OTA_PORT
  ArduinoOTA.setPort(SKETCHYARD_OTA_PORT);
#endif
#ifdef OTA_PASSWORD
  ArduinoOTA.setPassword(OTA_PASSWORD);
#endif
  ArduinoOTA.onStart([]() { Serial.println(F("OTA startet")); });
  ArduinoOTA.onEnd([]() { Serial.println(F("OTA fertig, Neustart")); });
  ArduinoOTA.begin();
#endif
}

void Net::update() {
#ifndef NET_NONE
  ArduinoOTA.handle();
#endif
}

bool Net::connected() const {
#if defined(NET_WIFI)
  return WiFi.status() == WL_CONNECTED;
#elif defined(NET_W5500)
  return eth.connected();
#else
  return false;
#endif
}
`;

const moduleH = (cls: string, withPin: boolean) => `#pragma once
// ${cls}: eine Funktionseinheit mit eigener Schnittstelle (wie ein FB).
// Daten gehören zum Modul (Member statt globaler Variablen).
#include "config.h"

class ${cls} {
public:
${withPin ? `  ${cls}(uint8_t pin, unsigned long intervalMs);\n` : ''}  void begin();   // einmal in setup()
  void update();  // in jedem loop()-Durchlauf, blockiert nie

private:
${withPin ? '  uint8_t pin_;\n  unsigned long interval_;\n  bool state_ = false;\n' : ''}  unsigned long last_ = 0;
};
`;

const moduleCpp = (file: string, cls: string, blink: boolean) =>
  blink
    ? `#include "${file}.h"

${cls}::${cls}(uint8_t pin, unsigned long intervalMs) : pin_(pin), interval_(intervalMs) {}

void ${cls}::begin() {
  pinMode(pin_, OUTPUT);
}

void ${cls}::update() {
  // Zeit über millis() statt delay() – wie ein TON-Baustein, der Zyklus läuft weiter
  if (millis() - last_ < interval_) return;
  last_ = millis();
  state_ = !state_;
  digitalWrite(pin_, state_ ? HIGH : LOW);
}
`
    : `#include "${file}.h"

void ${cls}::begin() {
  // Pins und Startwerte setzen
}

void ${cls}::update() {
  // Nie warten: Zeiten über millis(), z. B. alle 1000 ms
  if (millis() - last_ < 1000) return;
  last_ = millis();
  // ...
}
`;

export async function createProjectFrom(name: string, template: ProjectTemplate) {
  const dir = projectDir(name);
  if (await exists(dir)) throw new UserError(`Projekt „${name}“ gibt es schon`);
  await ensureDir(dir);
  if (template === 'empty') {
    await fsp.writeFile(path.join(dir, `${name}.ino`), `void setup() {\n}\n\nvoid loop() {\n}\n`);
    return;
  }
  await ensureDir(path.join(dir, 'src'));
  await fsp.writeFile(path.join(dir, `${name}.ino`), ino(name));
  await fsp.writeFile(path.join(dir, 'src', 'config.h'), CONFIG_H);
  await fsp.writeFile(path.join(dir, 'src', 'net.h'), NETWORK_H);
  await fsp.writeFile(path.join(dir, 'src', 'net.cpp'), NETWORK_CPP);
  await fsp.writeFile(path.join(dir, 'src', 'blinker.h'), moduleH('Blinker', true));
  await fsp.writeFile(path.join(dir, 'src', 'blinker.cpp'), moduleCpp('blinker', 'Blinker', true));
}

// ---------- Neues Modul ----------

export interface ModuleChange {
  files: { path: string; content: string }[];
  ino: { path: string; before: string; after: string; changed: boolean; notes: string[] };
}

const pascal = (s: string) => s.replace(/(^|[_-])([a-z0-9])/gi, (_m, _p, c: string) => c.toUpperCase());

/** Unterschied berechnen, ohne etwas zu schreiben. */
export async function moduleChange(project: string, rawName: string): Promise<ModuleChange> {
  const name = rawName.trim();
  if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(name)) throw new UserError('Modulname: Buchstaben, Ziffern und _, beginnt mit Buchstaben (z. B. pumpe)');
  const file = name.toLowerCase();
  const cls = pascal(name);
  const obj = cls.charAt(0).toLowerCase() + cls.slice(1);
  if (cls === obj) throw new UserError('Modulname ungültig');
  const root = projectDir(project);
  for (const f of [`src/${file}.h`, `src/${file}.cpp`]) if (await exists(safeJoin(root, f))) throw new UserError(`${f} gibt es schon`);
  const hasConfig = await exists(path.join(root, 'src', 'config.h'));
  const h = moduleH(cls, false).replace('#include "config.h"', hasConfig ? '#include "config.h"' : '#include <Arduino.h>');
  const files = [
    { path: `src/${file}.h`, content: h },
    { path: `src/${file}.cpp`, content: moduleCpp(file, cls, false) },
  ];
  const inoPath = `${project}.ino`;
  const before = await readProjectFile(project, inoPath);
  const notes: string[] = [];
  let after = before;
  // 1. #include nach dem letzten #include
  const incs = [...after.matchAll(/^[ \t]*#include[^\n]*\n?/gm)];
  const incLine = `#include "src/${file}.h"\n`;
  let declAt: number;
  if (incs.length) {
    const last = incs[incs.length - 1];
    const at = last.index! + last[0].length;
    after = after.slice(0, at) + (last[0].endsWith('\n') ? '' : '\n') + incLine + after.slice(at);
    declAt = at + incLine.length + (last[0].endsWith('\n') ? 0 : 1);
  } else {
    after = incLine + after;
    declAt = incLine.length;
  }
  // 2. Objekt nach den Includes (nach vorhandenen Objekt-Zeilen direkt darunter)
  const rest = after.slice(declAt);
  const objs = /^(?:\n?(?:[A-Z]\w*(?:<[^>]*>)?\s+\w+(?:\([^;]*\))?;[^\n]*\n))*/.exec(rest.replace(/^\n/, ''));
  const skip = (rest.startsWith('\n') ? 1 : 0) + (objs?.[0].length ?? 0);
  const declLine = `${cls} ${obj};\n`;
  const hadObjs = (objs?.[0].length ?? 0) > 0;
  after = after.slice(0, declAt + skip) + (hadObjs ? declLine : `\n${declLine}`) + after.slice(declAt + skip);
  // 3. Aufrufe am Ende von setup() und loop()
  for (const [fn, call] of [
    ['setup', `${obj}.begin();`],
    ['loop', `${obj}.update();`],
  ] as const) {
    const m = new RegExp(`void\\s+${fn}\\s*\\(\\s*(?:void)?\\s*\\)\\s*\\{`).exec(after);
    if (!m) {
      notes.push(`${fn}() nicht gefunden – „${call}“ bitte selbst eintragen`);
      continue;
    }
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < after.length; i++) {
      if (after[i] === '{') depth++;
      else if (after[i] === '}' && --depth === 0) break;
    }
    if (depth !== 0) {
      notes.push(`Ende von ${fn}() nicht gefunden – „${call}“ bitte selbst eintragen`);
      continue;
    }
    // vor der schließenden Klammer, eigene Zeile
    let j = i;
    while (j > 0 && (after[j - 1] === ' ' || after[j - 1] === '\t')) j--;
    const pre = after.slice(0, j).replace(/\n?$/, '\n');
    after = `${pre}  ${call}\n${after.slice(j)}`;
  }
  return { files, ino: { path: inoPath, before, after, changed: after !== before, notes } };
}

export async function applyModule(project: string, name: string, expectBefore: string) {
  const c = await moduleChange(project, name);
  if (c.ino.before !== expectBefore) throw new UserError(`${c.ino.path} wurde inzwischen geändert – bitte Vorschau neu öffnen`);
  const root = projectDir(project);
  await ensureDir(path.join(root, 'src'));
  for (const f of c.files) await writeFileAtomic(safeJoin(root, f.path), f.content);
  if (c.ino.changed) await writeFileAtomic(safeJoin(root, c.ino.path), c.ino.after);
  return { files: c.files.map((f) => f.path), notes: c.ino.notes };
}

// ---------- Dateien/Ordner ----------

export async function renamePath(project: string, from: string, to: string) {
  const root = projectDir(project);
  if (from === `${project}.ino`) throw new UserError('Die Hauptdatei heißt immer wie das Projekt');
  const a = safeJoin(root, from);
  const b = safeJoin(root, to);
  if (!to || to.endsWith('/')) throw new UserError('Neuer Name fehlt');
  if (!(await exists(a))) throw new UserError(`„${from}“ gibt es nicht`);
  if (await exists(b)) throw new UserError(`„${to}“ gibt es schon`);
  await ensureDir(path.dirname(b));
  await fsp.rename(a, b);
}

export async function makeDir(project: string, rel: string) {
  if (!rel.trim()) throw new UserError('Ordnername fehlt');
  await ensureDir(safeJoin(projectDir(project), rel));
}
