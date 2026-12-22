// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Komponenten der Pin-Tabelle für die Doku: je Art ein Beispiel (Zeile + Sketch), Verdrahtung und die
 * Optionen mit Standardwerten. Alles andere auf den Seiten kommt aus den Quellen:
 *   - Titel, Zweck, Feldnamen, Aufrufe: web/src/lib/texts.ts (+ Übersetzung web/src/lib/i18n/de.ts)
 *   - erzeugter Code und HA-Entitäten: server/src/io.ts ioHeader() – derselbe Generator wie beim Bauen
 *   - Bibliotheken: server/src/io.ts SENSOR_LIBS
 * tools/test/docs-check.ts prüft: jede Art hat einen Eintrag, die Standardwerte stimmen mit dem
 * Generator überein, und (--bauen) jeder Beispiel-Sketch baut.
 */
import type { IoItem, IoType } from '../../server/src/io.js';

export type L = { en: string; de: string };
type PinByFamily = Record<'esp32' | 'esp32c3' | 'esp8266' | 'rp2040', number>;
export type DocRow = Omit<IoItem, 'pin' | 'pin2'> & { pin: PinByFamily; pin2?: PinByFamily };

/** Feld der Pin-Tabelle: Schlüssel in der Gerätedatei, Beschriftung (Getter-Name in ioText.f), Standard. */
export interface DocOption {
  key: keyof IoItem;
  /** Name in ioText.f (Beschriftung in der App) */
  label: string;
  def: string;
  /** Wirkt auf den Konstruktor – docs-check vergleicht den erzeugten Code mit/ohne ausdrücklichem Standardwert */
  ctor?: IoItem[keyof IoItem];
}

export interface DocComponent {
  type: IoType;
  /** Nur ESP32-Familie (docs-check --voll baut den Sketch nicht für ESP8266/Pico) */
  esp32Only?: boolean;
  /** Nicht auf ESP8266 (docs-check --voll baut den Sketch dort nicht) */
  noEsp8266?: boolean;
  row: DocRow;
  /** Zeilen davor (z. B. das Erweiterungsboard für Typen, die es nur dort gibt) */
  pre?: DocRow[];
  wiring?: L;
  /** Zusätzlicher Hinweis unter den Optionen */
  note?: L;
  /** Eigener Abschnitt nach den Optionen (z. B. Vorlagen der Analog-Zeile) */
  extra?: { id: string; title: L; paras: L[]; table?: { head: L[]; rows: (string | L)[][] }; after?: L[] };
  options: DocOption[];
  /** Vollständiger Sketch (Code immer Englisch, wie die Beispiele der Bibliothek) */
  sketch: string;
}

const head = (what: string) => `// ${what}
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();  // network, OTA, Home Assistant – and the pin table (idle levels first)
}

void loop() {
  node.loop();  // reads all inputs of the pin table for this pass
`;

/** Gleicher Pin auf allen Familien (Pins des Erweiterungsboards) */
const at = (n: number): PinByFamily => ({ esp32: n, esp32c3: n, esp8266: n, rp2040: n });
/** Erweiterungsboard, Vorzeile der Typen, die es nur dort gibt */
const EXT_ROW: DocRow = { name: 'EXT1', type: 'sy_ext', pin: { esp32: 16, esp32c3: 20, esp8266: 14, rp2040: 1 }, pin2: { esp32: 17, esp32c3: 21, esp8266: 12, rp2040: 0 }, board: 'nano', label: 'Extension', ha: true } as DocRow;

const I2C_PINS ={ sda: { esp32: 21, esp32c3: 6, esp8266: 4, rp2040: 4 }, scl: { esp32: 22, esp32c3: 7, esp8266: 5, rp2040: 5 } };

const SENSOR_OPTS = (i2c: boolean, first?: number): DocOption[] => [
  ...(i2c ? [{ key: 'address' as const, label: 'address', def: `0x${first!.toString(16)}`, ctor: first }] : []),
  { key: 'offset', label: 'offset', def: '0' },
  { key: 'interval_ms', label: 'interval', def: '10000', ctor: 10000 },
  { key: 'precision', label: 'precision', def: '1' },
];
const HA_OPTS = (dc = true): DocOption[] => [...(dc ? [{ key: 'device_class' as const, label: 'deviceClass', def: '–' }] : []), { key: 'icon', label: 'icon', def: '–' }];
const OUT_OPTS: DocOption[] = [
  { key: 'active', label: 'active', def: 'low', ctor: 'low' },
  { key: 'start', label: 'start', def: 'off', ctor: 'off' },
  { key: 'interlock', label: 'interlock', def: '–' },
  { key: 'pause_ms', label: 'pause', def: '500' },
  { key: 'max_on_s', label: 'maxOn', def: '0' },
];
const IN_OPTS: DocOption[] = [
  { key: 'pull', label: 'pull', def: 'up', ctor: 'up' },
  { key: 'invert', label: 'invert', def: 'true (false with pull-down)' },
  { key: 'debounce_ms', label: 'debounce', def: '30', ctor: 30 },
];

export const COMPONENTS: DocComponent[] = [
  {
    type: 'input',
    row: { name: 'MOTION', type: 'input', pin: { esp32: 27, esp32c3: 5, esp8266: 16, rp2040: 7 }, pull: 'down', invert: false, label: 'Motion', ha: true, device_class: 'motion' },
    wiring: {
      en: 'A contact (reed switch, float switch, push button) goes between the pin and GND – the internal pull-up keeps the pin HIGH while it is open, and with the default *“on” at LOW* a closed contact reads as **on**. A sensor with a 3.3 V output (here a PIR motion sensor such as HC-SR501 or AM312) drives the pin itself: choose *Pull-down* and untick *“on” at LOW*. ESP8266: pull-down only exists on D0 (GPIO16) – on other pins use an external resistor and *Pull resistor: none*. Never put 5 V on a pin of an ESP or Pico.',
      de: 'Ein Kontakt (Reedkontakt, Schwimmerschalter, Taster) kommt zwischen Pin und GND – der interne Pull-up hält den Pin offen auf HIGH, und mit dem Standard *„ein“ bei LOW* gilt ein geschlossener Kontakt als **ein**. Ein Sensor mit 3,3-V-Ausgang (hier ein PIR-Bewegungsmelder wie HC-SR501 oder AM312) treibt den Pin selbst: *Pull-down* wählen und *„ein“ bei LOW* abwählen. ESP8266: Pull-down gibt es nur an D0 (GPIO16) – an anderen Pins einen externen Widerstand und *Pull-Widerstand: keiner*. Nie 5 V an einen Pin eines ESP oder Pico legen.',
    },
    options: [...IN_OPTS, ...HA_OPTS()],
    sketch: `${head('Input MOTION from the pin table: a PIR motion sensor, a binary sensor in Home Assistant.')}
  // rose() is true for exactly one loop pass after the input switched on – like R_TRIG in a PLC
  static uint16_t count = 0;
  if (io.MOTION.rose()) node.log(SyLevel::Info, "Motion #%u", ++count);
}
`,
  },
  {
    type: 'button',
    row: { name: 'BUTTON', type: 'button', pin: { esp32: 27, esp32c3: 5, esp8266: 12, rp2040: 7 }, label: 'Button', ha: true },
    wiring: {
      en: 'Push button between the pin and GND. The internal pull-up is on by default; no resistor needed. Long cables (more than a few metres) pick up interference – then add an external 4.7 kΩ pull-up to 3.3 V and a 100 nF capacitor to GND.',
      de: 'Taster zwischen Pin und GND. Der interne Pull-up ist standardmäßig an, kein Widerstand nötig. Lange Leitungen (mehr als ein paar Meter) fangen Störungen ein – dann einen externen Pull-up 4,7 kΩ nach 3,3 V und 100 nF nach GND ergänzen.',
    },
    note: {
      en: 'In Home Assistant the button is an **event** entity: automations trigger on *pressed*, *double press*, *held* and *released after hold* – without any code.',
      de: 'In Home Assistant ist der Taster eine **Ereignis**-Entität: Automationen lösen auf *gedrückt*, *doppelt*, *gehalten* und *losgelassen nach Halten* aus – ganz ohne Code.',
    },
    options: [...IN_OPTS, { key: 'long_ms', label: 'longMs', def: '500', ctor: 500 }, { key: 'multi_ms', label: 'multiMs', def: '400', ctor: 400 }, ...HA_OPTS(false)],
    sketch: `${head('Button BUTTON from the pin table: short, double and long press – also as events in Home Assistant.')}
  if (io.BUTTON.clicked()) node.log(SyLevel::Info, "Short press");
  if (io.BUTTON.doubleClicked()) node.log(SyLevel::Info, "Double press");
  if (io.BUTTON.longPressed()) node.log(SyLevel::Info, "Long press");
}
`,
  },
  {
    type: 'output',
    row: { name: 'LED', type: 'output', pin: { esp32: 26, esp32c3: 4, esp8266: 13, rp2040: 6 }, active: 'high', label: 'Status LED', ha: true },
    wiring: {
      en: 'An LED with a series resistor (220–470 Ω) from the pin to GND – that is *active HIGH*. A pin delivers only a few milliamps: anything bigger (valve, contactor, motor) needs a transistor, MOSFET or relay module in between.',
      de: 'Eine LED mit Vorwiderstand (220–470 Ω) vom Pin nach GND – das ist *aktiv HIGH*. Ein Pin liefert nur wenige Milliampere: alles Größere (Ventil, Schütz, Motor) braucht einen Transistor, MOSFET oder ein Relaismodul dazwischen.',
    },
    options: [...OUT_OPTS, ...HA_OPTS()],
    sketch: `${head('Output LED from the pin table: a switch in Home Assistant, blinks while the broker is not reachable.')}
  static uint32_t last = 0;
  if (!node.mqttConnected() && millis() - last >= 500) {
    last = millis();  // never delay() – the loop keeps running
    io.LED.toggle();
  }
}
`,
  },
  {
    type: 'relay',
    row: { name: 'PUMP', type: 'relay', pin: { esp32: 26, esp32c3: 4, esp8266: 13, rp2040: 6 }, active: 'low', start: 'off', max_on_s: 600, label: 'Pump', icon: 'mdi:pump', ha: true },
    wiring: {
      en: 'Relay module: IN to the pin, GND to GND, VCC as the module requires (many need 5 V for the coil; the IN input of opto-isolated modules works with 3.3 V). Most modules switch on at LOW – the default. Mains voltage belongs in the hands of a qualified electrician.',
      de: 'Relaismodul: IN an den Pin, GND an GND, VCC wie das Modul es braucht (viele brauchen 5 V für die Spule; der IN-Eingang von Modulen mit Optokoppler geht mit 3,3 V). Die meisten Module schalten bei LOW ein – der Standard. Netzspannung gehört in die Hände einer Elektrofachkraft.',
    },
    note: {
      en: '*Interlocked with* keeps two relays from ever being on together (e.g. shutter up/down) with a pause in between. *On at most* switches the output off by itself after the given time – a safety net for pumps and valves.',
      de: '*Verriegelt mit* verhindert, dass zwei Relais je gleichzeitig an sind (z. B. Rollladen auf/ab), mit Pause dazwischen. *Höchstens an* schaltet den Ausgang nach der Zeit selbst ab – ein Sicherheitsnetz für Pumpen und Ventile.',
    },
    options: [...OUT_OPTS, ...HA_OPTS()],
    sketch: `${head('Relay PUMP from the pin table: a switch in Home Assistant, off by itself after 10 minutes at most.')}
  // timedOut() stays true until the next switch-on – report the change only once
  static bool was = false;
  if (io.PUMP.timedOut() && !was) node.log(SyLevel::Warn, "Pump switched off: run time limit");
  was = io.PUMP.timedOut();
}
`,
  },
  {
    type: 'pwm',
    row: { name: 'LIGHT', type: 'pwm', pin: { esp32: 25, esp32c3: 4, esp8266: 13, rp2040: 6 }, active: 'high', start: 'restore', ha: true, ha_as: 'light', label: 'Light' },
    wiring: {
      en: 'LED strip or fan through a logic-level MOSFET (or a ready MOSFET module): gate via about 100 Ω to the pin, 10 kΩ from gate to GND so it stays off during boot. Common GND between board and load supply.',
      de: 'LED-Streifen oder Lüfter über einen Logic-Level-MOSFET (oder ein fertiges MOSFET-Modul): Gate über etwa 100 Ω an den Pin, 10 kΩ vom Gate nach GND, damit er beim Start aus bleibt. Gemeinsame Masse von Board und Lastnetzteil.',
    },
    options: [
      { key: 'active', label: 'active', def: 'low', ctor: 'low' },
      { key: 'start', label: 'start', def: 'off', ctor: 'off' },
      { key: 'freq', label: 'freq', def: '1000', ctor: 1000 },
      { key: 'ha_as', label: 'haAs', def: 'number' },
      ...HA_OPTS(false),
    ],
    sketch: `${head('PWM LIGHT from the pin table: a dimmable light in Home Assistant.')}
  static float last = -1;
  if (io.LIGHT.value() != last) {
    last = io.LIGHT.value();  // 0–100 %
    node.log(SyLevel::Info, "Light %.0f %%", last);
  }
}
`,
  },
  {
    type: 'analog',
    row: { name: 'LEVEL', type: 'analog', pin: { esp32: 32, esp32c3: 1, esp8266: 17, rp2040: 26 }, scale: [0, 4095, 0, 100], filter: 0.8, interval_ms: 500, unit: '%', precision: 0, label: 'Tank level', icon: 'mdi:car-coolant-level', ha: true },
    wiring: {
      en: 'At most 3.3 V on the pin. Raw values: ESP32 and Pico 0–4095, ESP8266 0–1023 (NodeMCU and D1 mini have a divider on the board for 0–3.2 V on A0; the bare chip takes only 1 V). Sensors with 0–10 V need a voltage divider (the *Template* button calculates it), 4–20 mA a shunt resistor (e.g. 150 Ω → 0.6–3 V). On the classic ESP32, use ADC1 pins – ADC2 does not work while WiFi is on.',
      de: 'Höchstens 3,3 V am Pin. Rohwerte: ESP32 und Pico 0–4095, ESP8266 0–1023 (NodeMCU und D1 mini haben an A0 einen Teiler auf dem Board für 0–3,2 V; der nackte Chip verträgt nur 1 V). Sensoren mit 0–10 V brauchen einen Spannungsteiler (der Knopf *Vorlage* rechnet ihn aus), 4–20 mA einen Messwiderstand (z. B. 150 Ω → 0,6–3 V). Am klassischen ESP32 ADC1-Pins nehmen – ADC2 geht nicht, solange WLAN an ist.',
    },
    note: {
      en: 'The example scales 0–4095 to 0–100 %; on an ESP8266 the raw range is 0–1023. *Filter* smooths the value (0 = off, 0.9 = strong).',
      de: 'Das Beispiel rechnet 0–4095 in 0–100 % um; am ESP8266 ist der Rohbereich 0–1023. *Filter* glättet den Wert (0 = aus, 0,9 = stark).',
    },
    extra: {
      id: 'templates',
      title: { en: 'Templates: ACS712 and voltage divider', de: 'Vorlagen: ACS712 und Spannungsteiler' },
      paras: [
        {
          en: 'In the analog row, the button *Template …* fills in scaling, unit and class. **Current sensor ACS712:** OUT gives 2.5 V at 0 A (VCC 5 V) and changes by the sensitivity S per ampere: I = (U<sub>pin</sub> / k − 2.5 V) / S, with k = R2 / (R1 + R2) of the divider between OUT and the pin. OUT reaches up to 4.5 V – on a 3.3 V board always use a divider. The template suggests one per board: 10 kΩ (OUT → pin) and 20 kΩ (pin → GND) on ESP32-S3 and NodeMCU, 10 kΩ / 10 kΩ on ESP32 and ESP32-C3. 20 kΩ = two 10 kΩ in series. OUT needs a load of at least 4.7 kΩ (data sheet) – with smaller resistors OUT sags and the value is wrong; the template warns (on NodeMCU/D1 mini it counts in the 320 kΩ on the board). Without a divider never put OUT directly on the pin once current flows. Optional: 100 nF from the ADC pin to GND for long leads.',
          de: 'In der Analog-Zeile füllt der Knopf *Vorlage …* Skalierung, Einheit und Klasse aus. **Stromsensor ACS712:** OUT gibt bei 0 A 2,5 V aus (VCC 5 V) und ändert sich je Ampere um die Empfindlichkeit S: I = (U<sub>Pin</sub> / k − 2,5 V) / S, mit k = R2 / (R1 + R2) des Teilers zwischen OUT und Pin. OUT geht bis 4,5 V – an einem 3,3-V-Board immer einen Teiler nehmen. Die Vorlage schlägt ihn je Board vor: 10 kΩ (OUT → Pin) und 20 kΩ (Pin → GND) an ESP32-S3 und NodeMCU, 10 kΩ / 10 kΩ an ESP32 und ESP32-C3. 20 kΩ = zwei 10 kΩ in Reihe. OUT braucht mindestens 4,7 kΩ Last (Datenblatt) – mit kleineren Widerständen sackt OUT ab und der Wert stimmt nicht; die Vorlage warnt (bei NodeMCU/D1 mini rechnet sie die 320 kΩ auf dem Board mit). Ohne Teiler OUT nie direkt an den Pin, sobald Strom fließt. Optional: 100 nF vom ADC-Pin nach GND bei langen Leitungen.',
        },
        {
          en: 'Scaling with the 10 kΩ / 20 kΩ divider on an ESP32-S3 reading in mV (raw 0–3300):',
          de: 'Skalierung mit dem Teiler 10 kΩ / 20 kΩ an einem ESP32-S3, der in mV liest (Rohwert 0–3300):',
        },
      ],
      table: {
        head: [
          { en: 'Type', de: 'Typ' },
          { en: 'S', de: 'S' },
          { en: 'Value at 0 mV', de: 'Wert bei 0 mV' },
          { en: 'Value at 3300 mV', de: 'Wert bei 3300 mV' },
        ],
        rows: [
          ['ACS712 ±5 A', '185 mV/A', { en: '−13.51 A', de: '−13,51 A' }, { en: '13.24 A', de: '13,24 A' }],
          ['ACS712 ±20 A', '100 mV/A', { en: '−25.00 A', de: '−25,00 A' }, { en: '24.50 A', de: '24,50 A' }],
          ['ACS712 ±30 A', '66 mV/A', { en: '−37.88 A', de: '−37,88 A' }, { en: '37.12 A', de: '37,12 A' }],
        ],
      },
      after: [
        {
          en: 'The zero point drifts a little (supply, temperature): read the value at 0 A in Home Assistant and subtract it from *value from* and *value to*. The template sets *Filter* 0.8 against noise.',
          de: 'Der Nullpunkt wandert etwas (Versorgung, Temperatur): Wert bei 0 A in Home Assistant ablesen und als Korrektur von *Wert von* und *Wert bis* abziehen. Die Vorlage setzt *Filter* 0,8 gegen Rauschen.',
        },
        {
          en: '**Voltage divider:** the template picks R1 (input → pin) and R2 (pin → GND) from the E12 series so that the highest input voltage stays within the measuring range of the pin, e.g. 0–10 V on an ESP32-C3: 82 kΩ / 27 kΩ. Measuring range per family (Espressif): ESP32 up to 2.45 V, ESP32-S2 and -C3 2.5 V, ESP32-S3 3.1 V; above it the reading is cut off or inexact. The classic ESP32 only measures from about 0.15 V – below that it reads 0. On NodeMCU and D1 mini it counts in the divider on the board (220 kΩ + 100 kΩ parallel to R2). Own resistors can be checked as well.',
          de: '**Spannungsteiler:** die Vorlage wählt R1 (Eingang → Pin) und R2 (Pin → GND) aus der Reihe E12 so, dass die höchste Eingangsspannung im Messbereich des Pins bleibt, z. B. 0–10 V am ESP32-C3: 82 kΩ / 27 kΩ. Messbereich je Familie (Espressif): ESP32 bis 2,45 V, ESP32-S2 und -C3 2,5 V, ESP32-S3 3,1 V; darüber wird der Wert abgeschnitten oder ungenau. Der klassische ESP32 misst erst ab etwa 0,15 V – darunter liest er 0. Bei NodeMCU und D1 mini rechnet sie den Teiler auf dem Board mit (220 kΩ + 100 kΩ parallel zu R2). Eigene Widerstände lassen sich ebenso nachrechnen.',
        },
        {
          en: '*Read in mV* (ESP32, device library {v} or newer): the row reads factory-calibrated millivolts (0–3300) instead of the raw value – more exact. With an older library the template uses the raw value.',
          de: '*In mV lesen* (ESP32, Geräte-Bibliothek ab {v}): die Zeile liest werkskalibrierte Millivolt (0–3300) statt des Rohwerts – genauer. Mit einer älteren Bibliothek nimmt die Vorlage den Rohwert.',
        },
      ],
    },
    options: [
      { key: 'scale', label: 'scale', def: 'raw = value' },
      { key: 'filter', label: 'filter', def: '0', ctor: 0 },
      { key: 'interval_ms', label: 'interval', def: '200', ctor: 200 },
      { key: 'unit', label: 'unit', def: '–' },
      { key: 'precision', label: 'precision', def: '2' },
      ...HA_OPTS(),
    ],
    sketch: `${head('Analog LEVEL from the pin table: tank level in %, a sensor in Home Assistant.')}
  static bool low = false;  // with hysteresis, so the warning does not flicker
  if (!low && io.LEVEL.value() < 10) {
    low = true;
    node.log(SyLevel::Warn, "Tank almost empty: %.0f %%", io.LEVEL.value());
  }
  if (low && io.LEVEL.value() > 15) low = false;
}
`,
  },
  {
    type: 'pulse',
    row: { name: 'METER', type: 'pulse', pin: { esp32: 25, esp32c3: 3, esp8266: 14, rp2040: 3 }, per_unit: 1000, lockout_ms: 50, unit: 'kWh', precision: 3, label: 'Electricity', device_class: 'energy', ha: true },
    wiring: {
      en: 'Meter with S0 output: S0+ to the pin, S0− to GND (the internal pull-up does the rest). Water and gas meters with a reed contact are wired the same way. *Pulses per unit* is printed on the meter, e.g. 1000 imp/kWh.',
      de: 'Zähler mit S0-Ausgang: S0+ an den Pin, S0− an GND (den Rest macht der interne Pull-up). Wasser- und Gaszähler mit Reedkontakt genauso. *Impulse je Einheit* steht auf dem Zähler, z. B. 1000 imp/kWh.',
    },
    note: {
      en: 'The reading survives restart, OTA update and power loss (flash every *save_min* minutes and before every update). With device class `energy` and unit `kWh` the sensor can be used in the Home Assistant energy dashboard directly.',
      de: 'Der Zählerstand übersteht Neustart, OTA-Update und Stromausfall (Flash alle *save_min* Minuten und vor jedem Update). Mit Geräteklasse `energy` und Einheit `kWh` ist der Sensor direkt im Energie-Dashboard von Home Assistant nutzbar.',
    },
    options: [
      { key: 'pull', label: 'pull', def: 'up', ctor: 'up' },
      { key: 'invert', label: 'invert', def: 'true (false with pull-down)' },
      { key: 'per_unit', label: 'perUnit', def: '1', ctor: 1 },
      { key: 'lockout_ms', label: 'lockout', def: '30', ctor: 30 },
      { key: 'keep', label: 'keep', def: 'true' },
      { key: 'save_min', label: 'saveMin', def: '10', ctor: 10 },
      { key: 'unit', label: 'unit', def: '–' },
      { key: 'precision', label: 'precision', def: '–' },
      ...HA_OPTS(),
    ],
    sketch: `${head('Pulse counter METER from the pin table: S0 electricity meter, kWh in Home Assistant.')}
  static uint32_t last = 0;
  if (millis() - last >= 60000) {
    last = millis();
    // perHour(): rate from the time between the last pulses – kWh per hour = kW
    node.log(SyLevel::Info, "%.3f kWh, %.0f W", io.METER.total(), io.METER.perHour() * 1000);
  }
}
`,
  },
  {
    type: 'ds18b20',
    row: { name: 'TEMP', type: 'ds18b20', pin: { esp32: 4, esp32c3: 3, esp8266: 14, rp2040: 2 }, label: 'Temperature', ha: true },
    note: {
      en: 'Several sensors on one pin: one row per sensor with the same pin and its own *sensor number* (0, 1, …). The numbers follow the bus search order, which can change when a sensor is added. A fixed *ROM address* (16 hex digits) keeps the assignment – read it once with `char a[17]; io.TEMP.romText(a, sizeof a); node.log(SyLevel::Info, "%s", a);`.',
      de: 'Mehrere Fühler an einem Pin: je Fühler eine Zeile mit demselben Pin und eigener *Fühler-Nummer* (0, 1, …). Die Nummern folgen der Suchreihenfolge am Bus, die sich ändern kann, wenn ein Fühler dazukommt. Eine feste *ROM-Adresse* (16 Hex-Zeichen) hält die Zuordnung – einmal auslesen mit `char a[17]; io.TEMP.romText(a, sizeof a); node.log(SyLevel::Info, "%s", a);`.',
    },
    options: [{ key: 'index', label: 'index', def: '0', ctor: 0 }, { key: 'rom', label: 'rom', def: '–' }, ...SENSOR_OPTS(false), ...HA_OPTS(false)],
    sketch: `${head('DS18B20 TEMP from the pin table: temperature in Home Assistant.')}
  // ok() is false while the sensor is missing – then the value is NAN and HA shows "unavailable"
  static bool hot = false;
  if (io.TEMP.ok() && io.TEMP.temperature() > 60 && !hot) node.log(SyLevel::Warn, "Hot: %.1f °C", io.TEMP.temperature());
  hot = io.TEMP.ok() && io.TEMP.temperature() > 58;
}
`,
  },
  {
    type: 'dht22',
    row: { name: 'ROOM', type: 'dht22', pin: { esp32: 27, esp32c3: 10, esp8266: 12, rp2040: 3 }, label: 'Room', ha: true },
    options: [...SENSOR_OPTS(false), ...HA_OPTS(false)],
    sketch: `${head('DHT22 ROOM from the pin table: temperature and humidity in Home Assistant.')}
  static uint32_t last = 0;
  if (io.ROOM.ok() && millis() - last >= 60000) {
    last = millis();
    node.log(SyLevel::Info, "Room %.1f °C, %.0f %%", io.ROOM.temperature(), io.ROOM.humidity());
  }
}
`,
  },
  {
    type: 'bme280',
    row: { name: 'WEATHER', type: 'bme280', pin: I2C_PINS.sda, pin2: I2C_PINS.scl, address: 0x76, label: 'Weather', ha: true },
    note: {
      en: 'Several I2C sensors share the same SDA/SCL pins – one row each, different addresses. The app checks for address conflicts.',
      de: 'Mehrere I2C-Sensoren teilen sich dieselben SDA/SCL-Pins – je eine Zeile, verschiedene Adressen. Die App prüft auf Adresskonflikte.',
    },
    options: [...SENSOR_OPTS(true, 0x76), ...HA_OPTS(false)],
    sketch: `${head('BME280 WEATHER from the pin table: temperature, humidity and air pressure in Home Assistant.')}
  static bool falling = false;
  static float ref = NAN;
  static uint32_t last = 0;
  if (io.WEATHER.ok() && millis() - last >= 3600000UL) {  // once an hour
    last = millis();
    falling = !isnan(ref) && io.WEATHER.pressure() < ref - 1.5;
    ref = io.WEATHER.pressure();
    if (falling) node.log(SyLevel::Info, "Pressure falling: %.1f hPa", ref);
  }
}
`,
  },
  {
    type: 'bmp280',
    row: { name: 'AIR', type: 'bmp280', pin: I2C_PINS.sda, pin2: I2C_PINS.scl, address: 0x76, label: 'Air', ha: true },
    options: [...SENSOR_OPTS(true, 0x76), ...HA_OPTS(false)],
    sketch: `${head('BMP280 AIR from the pin table: temperature and air pressure in Home Assistant.')}
  static uint32_t last = 0;
  if (io.AIR.ok() && millis() - last >= 600000UL) {
    last = millis();
    node.log(SyLevel::Info, "%.1f °C, %.1f hPa", io.AIR.temperature(), io.AIR.pressure());
  }
}
`,
  },
  {
    type: 'sht3x',
    row: { name: 'CELLAR', type: 'sht3x', pin: I2C_PINS.sda, pin2: I2C_PINS.scl, address: 0x44, label: 'Cellar', ha: true },
    options: [...SENSOR_OPTS(true, 0x44), ...HA_OPTS(false)],
    sketch: `${head('SHT3x CELLAR from the pin table: temperature and humidity in Home Assistant.')}
  static bool damp = false;
  if (io.CELLAR.ok() && io.CELLAR.humidity() > 70 && !damp) node.log(SyLevel::Warn, "Cellar damp: %.0f %%", io.CELLAR.humidity());
  damp = io.CELLAR.ok() && io.CELLAR.humidity() > 65;
}
`,
  },
  {
    type: 'power',
    row: { name: 'VEXT', type: 'power', pin: { esp32: 26, esp32c3: 4, esp8266: 13, rp2040: 6 }, active: 'high', label: 'Supply' },
    wiring: {
      en: 'A switched supply for modules (GPS, display, sensors): on boards like the Heltec Tracker or WiFi LoRa 32 it is built in as *Vext* – the hardware profile sets the row up, with the right level (Tracker: on at HIGH, LoRa 32 V3: on at LOW). On your own board: the pin drives a P-MOSFET or a load switch; never power a module directly from a pin.',
      de: 'Eine geschaltete Versorgung für Module (GPS, Display, Sensoren): Auf Boards wie dem Heltec Tracker oder WiFi LoRa 32 ist sie als *Vext* fest verbaut – das Hardware-Profil legt die Zeile an, mit dem richtigen Pegel (Tracker: ein bei HIGH, LoRa 32 V3: ein bei LOW). Auf eigenen Boards steuert der Pin einen P-MOSFET oder Lastschalter; ein Modul nie direkt aus einem Pin versorgen.',
    },
    note: {
      en: 'GPS and display rows name the supply under *Supply* – they switch it on when they need it and wait *Settling time* until the voltage is stable. With *Start: off* the supply stays off until a row or your code calls `use()`; it switches off again when nobody needs it. **Safe mode and OTA switch the supply off** (with all outputs) – a dark display can mean safe mode.',
      de: 'GPS- und Display-Zeilen nennen die Versorgung unter *Versorgung* – sie schalten sie ein, wenn sie sie brauchen, und warten die *Einschwingzeit*, bis die Spannung stabil ist. Mit *Start: aus* bleibt die Versorgung aus, bis eine Zeile oder dein Code `use()` ruft; sie geht wieder aus, wenn sie keiner mehr braucht. **Safe-Mode und OTA schalten die Versorgung ab** (mit allen Ausgängen) – ein dunkles Display kann Safe-Mode bedeuten.',
    },
    options: [
      { key: 'active', label: 'active', def: 'high', ctor: 'high' },
      { key: 'start', label: 'powerOn', def: 'on', ctor: 'on' },
      { key: 'settle_ms', label: 'settle', def: '500', ctor: 500 },
    ],
    sketch: `${head('Supply VEXT from the pin table: switched power for a module, logged when it is ready.')}
  static bool was = false;
  if (io.VEXT.ready() != was) {
    was = io.VEXT.ready();
    node.log(SyLevel::Info, "Supply %s", was ? "ready" : "off");
  }
}
`,
  },
  {
    type: 'battery',
    row: { name: 'BATTERY', type: 'battery', pin: { esp32: 35, esp32c3: 1, esp8266: 17, rp2040: 26 }, factor: 2, label: 'Battery', ha: true },
    wiring: {
      en: 'The battery voltage reaches the analog pin through a voltage divider (e.g. 100 kΩ + 100 kΩ → *Divider factor* 2). Many boards have it built in – the hardware profile knows the factor (Heltec Tracker: 4.9, with the divider switched by GPIO2). *Divider switch* names a pin that turns the divider on only while measuring, so it does not drain the battery.',
      de: 'Die Akkuspannung kommt über einen Spannungsteiler an den Analog-Pin (z. B. 100 kΩ + 100 kΩ → *Teiler-Faktor* 2). Viele Boards haben ihn eingebaut – das Hardware-Profil kennt den Faktor (Heltec Tracker: 4,9, Teiler über GPIO2 geschaltet). *Teiler schalten* nennt einen Pin, der den Teiler nur während der Messung einschaltet, damit er den Akku nicht leert.',
    },
    note: {
      en: 'The charge in % follows a typical Li-Ion curve (3.30 V = 0 %, 4.20 V = 100 %) – a guide value, not a precise gauge. Measure with the charger unplugged for meaningful values. In Home Assistant: voltage and charge as two sensors.',
      de: 'Die Ladung in % folgt einer typischen Li-Ion-Kurve (3,30 V = 0 %, 4,20 V = 100 %) – ein Richtwert, keine genaue Anzeige. Ohne angestecktes Ladegerät messen, sonst stimmt der Wert nicht. In Home Assistant: Spannung und Ladung als zwei Sensoren.',
    },
    options: [
      { key: 'pin2', label: 'dividerOn', def: '–' },
      { key: 'active', label: 'active', def: 'high', ctor: 'high' },
      { key: 'factor', label: 'factor', def: '2', ctor: 2 },
      { key: 'interval_ms', label: 'reportEvery', def: '60000', ctor: 60000 },
    ],
    sketch: `${head('Battery BATTERY from the pin table: voltage and charge in Home Assistant, warning when low.')}
  static bool low = false;  // with hysteresis
  if (!low && io.BATTERY.percent() < 15) {
    low = true;
    node.log(SyLevel::Warn, "Battery low: %.2f V", io.BATTERY.volts());
  }
  if (low && io.BATTERY.percent() > 25) low = false;
}
`,
  },
  {
    type: 'gnss',
    row: { name: 'GPS', type: 'gnss', pin: { esp32: 16, esp32c3: 20, esp8266: 14, rp2040: 1 }, pin2: { esp32: 17, esp32c3: 21, esp8266: 12, rp2040: 0 }, label: 'Position', ha: true },
    wiring: {
      en: 'GPS module (NMEA over serial, e.g. u-blox NEO-6M on the GY-GPS6MV2 board, ATGM336H, UC6580): module TX to the *RX* pin, module RX to *TX* (optional – only needed to configure the module), GND, supply 3.3 V (the GY-GPS6MV2 has a regulator: 3.3–5 V; its TX sends 3.3 V and goes straight to the pin). *Baud rate* as the module sends (most: 9600; Heltec Tracker: 115200). The module needs a view of the sky – the first fix can take a few minutes. The app picks the serial port itself: ESP32 Serial1/Serial2 (C3: Serial1 – on GPIO20/21 only with the board option *USB CDC On Boot* enabled; otherwise Serial is UART0 on these pins and the log is lost), ESP8266 SoftwareSerial (any pin except GPIO16 for RX, up to 19200 baud), Raspberry Pi Pico a hardware UART when the pins fit (e.g. GP1/GP0, GP5/GP4, GP9/GP8), otherwise a PIO UART.',
      de: 'GPS-Modul (NMEA über Seriell, z. B. u-blox NEO-6M auf der Platine GY-GPS6MV2, ATGM336H, UC6580): TX des Moduls an den *RX*-Pin, RX des Moduls an *TX* (optional – nur zum Einstellen des Moduls nötig), GND, Versorgung 3,3 V (die GY-GPS6MV2 hat einen Spannungsregler: 3,3–5 V; ihr TX sendet mit 3,3 V und geht direkt an den Pin). *Baudrate* wie das Modul sendet (meist 9600; Heltec Tracker: 115200). Das Modul braucht freie Sicht zum Himmel – der erste Fix kann ein paar Minuten dauern. Den seriellen Anschluss wählt die App selbst: ESP32 Serial1/Serial2 (C3: Serial1 – auf GPIO20/21 nur mit der Board-Option *USB CDC On Boot* = an; sonst ist Serial der UART0 auf diesen Pins und das Log geht verloren), ESP8266 SoftwareSerial (jeder Pin außer GPIO16 für RX, bis 19200 Baud), Raspberry Pi Pico ein Hardware-UART, wenn die Pins passen (z. B. GP1/GP0, GP5/GP4, GP9/GP8), sonst ein PIO-UART.',
    },
    note: {
      en: 'Sketchyard reads the NMEA sentences RMC, GGA and GSA itself (own parser, no extra library). In Home Assistant the position is a **device tracker** (shown on the map); altitude, satellites and **HDOP** (quality of the satellite geometry: below 2 good, above 5 inaccurate) are sensors, **Fix** is on while the position is valid. Without a fix, HDOP (like altitude) keeps its last value – what counts is **Fix**. The position is sent every *Report every* while there is a fix. With a *Supply* row the module is switched on only when needed.',
      de: 'Sketchyard liest die NMEA-Sätze RMC, GGA und GSA selbst (eigener Parser, keine zusätzliche Bibliothek). In Home Assistant ist die Position ein **Device Tracker** (auf der Karte); Höhe, Satelliten und **HDOP** (Güte der Satellitengeometrie: unter 2 gut, über 5 ungenau) sind Sensoren, **Fix** ist an, solange die Position gültig ist. Ohne Fix behält HDOP (wie die Höhe) den letzten Wert – maßgeblich ist **Fix**. Die Position geht alle *Melden alle* raus, solange es einen Fix gibt. Mit einer *Versorgung*-Zeile ist das Modul nur eingeschaltet, wenn es gebraucht wird.',
    },
    options: [
      { key: 'pin2', label: 'tx', def: '–' },
      { key: 'baud', label: 'baud', def: '9600', ctor: 9600 },
      { key: 'power', label: 'powerRow', def: '–' },
      { key: 'interval_ms', label: 'reportEvery', def: '10000', ctor: 10000 },
    ],
    sketch: `${head('GPS from the pin table: position on the Home Assistant map, logged once a minute.')}
  static uint32_t last = 0;
  if (millis() - last >= 60000) {
    last = millis();
    if (io.GPS.valid()) node.log(SyLevel::Info, "%.6f, %.6f, %.0f m, %u satellites, HDOP %.1f", io.GPS.lat(), io.GPS.lon(), io.GPS.altitude(), io.GPS.satellites(), io.GPS.hdop());
    else node.log(SyLevel::Info, "GPS: %s", io.GPS.alive() ? "searching" : "no data – wiring, baud rate?");
  }
}
`,
  },
  {
    type: 'dfplayer',
    row: { name: 'MP3', type: 'dfplayer', pin: { esp32: 26, esp32c3: 6, esp8266: 14, rp2040: 1 }, pin2: { esp32: 25, esp32c3: 7, esp8266: 12, rp2040: 0 }, label: 'MP3', ha: true },
    wiring: {
      en: 'DFPlayer Mini (or a clone such as MP3-TF-16P): VCC to **5 V** (from USB/VIN, not from the 3.3 V pin – the amplifier draws up to 0.5 A), GND, module TX to the *RX* pin, module RX through a **1 kΩ resistor** to the *TX* pin (less hum, protects the pin), speaker 4–8 Ω (max. 3 W) to SPK1/SPK2. A **100–470 µF capacitor** between VCC and GND close to the module stops resets when the volume jumps. BUSY (optional) to a free GPIO: LOW while playing. micro SD card FAT32, files in `/mp3/0001.mp3`, `0002.mp3` … or in folders `/01/001.mp3` … The app picks the serial port itself (9600 baud): ESP32 Serial1/Serial2, C3 Serial1, ESP8266 SoftwareSerial, Raspberry Pi Pico a hardware UART when the pins fit, otherwise a PIO UART.',
      de: 'DFPlayer Mini (oder Nachbau wie MP3-TF-16P): VCC an **5 V** (von USB/VIN, nicht vom 3,3-V-Pin – der Verstärker zieht bis 0,5 A), GND, TX des Moduls an den *RX*-Pin, RX des Moduls über einen **Widerstand 1 kΩ** an den *TX*-Pin (weniger Brummen, schützt den Pin), Lautsprecher 4–8 Ω (max. 3 W) an SPK1/SPK2. Ein **Kondensator 100–470 µF** zwischen VCC und GND nahe am Modul verhindert Neustarts bei Lautstärkesprüngen. BUSY (optional) an einen freien GPIO: LOW während der Wiedergabe. microSD-Karte FAT32, Dateien in `/mp3/0001.mp3`, `0002.mp3` … oder in Ordnern `/01/001.mp3` … Den seriellen Anschluss wählt die App selbst (9600 Baud): ESP32 Serial1/Serial2, C3 Serial1, ESP8266 SoftwareSerial, Raspberry Pi Pico ein Hardware-UART, wenn die Pins passen, sonst ein PIO-UART.',
    },
    note: {
      en: 'Sketchyard speaks the DFPlayer protocol itself (no extra library) and sends at most one command every 100 ms (option *gap_ms*, raise it for clones such as MH2024K/GD3200B), so fast clicks never get lost. In Home Assistant: **Track** and **Folder** (folder 0 = `/mp3`), buttons **Play**, **Stop**, **Pause** (toggles) and **Next**, **Volume** 0–30, **EQ** and **Playing**. Volume and EQ are kept across restarts. Without a BUSY row, *Playing* follows the player\'s messages; with BUSY it is exact. After a board restart without power loss the player sends no start message, so the device asks it once. If the player does not answer at all within 3 s after start, the log says so once; without an SD card it says *no SD card*.',
      de: 'Sketchyard spricht das DFPlayer-Protokoll selbst (keine zusätzliche Bibliothek) und schickt höchstens einen Befehl alle 100 ms (Option *gap_ms*, bei Nachbauten wie MH2024K/GD3200B höher stellen) – schnelle Klicks gehen nicht verloren. In Home Assistant: **Track** und **Ordner** (Ordner 0 = `/mp3`), Tasten **Play**, **Stop**, **Pause** (wechselt) und **Weiter**, **Lautstärke** 0–30, **Klang** und **Spielt**. Lautstärke und Klang bleiben über Neustarts erhalten. Ohne BUSY folgt *Spielt* den Meldungen des Players; mit BUSY ist es genau. Nach einem Board-Neustart ohne Stromverlust schickt der Player keine Startmeldung, darum fragt das Gerät einmal nach. Antwortet der Player 3 s nach dem Start gar nicht, steht das einmal im Log; ohne SD-Karte steht dort *no SD card*.',
    },
    options: [
      { key: 'pin2', label: 'tx', def: '–' },
      { key: 'busy' as never, label: 'BUSY', def: '–' },
      { key: 'volume' as never, label: 'volume', def: '20', ctor: 20 },
      { key: 'eq' as never, label: 'eq', def: 'normal', ctor: 'normal' },
      { key: 'gap_ms' as never, label: 'gap_ms', def: '100', ctor: 100 },
    ],
    sketch: `${head('MP3 player from the pin table: plays track 1 once after start, logs when a track ends.')}
  static bool started = false;
  static uint16_t done = 0;
  if (!started && io.MP3.ok()) { started = true; io.MP3.play(1); }
  if (io.MP3.doneCount() != done) {
    done = io.MP3.doneCount();
    node.log(SyLevel::Info, "Track %u finished", io.MP3.lastDone());
  }
}
`,
  },
  {
    type: 'ld2410',
    noEsp8266: true,
    row: { name: 'RADAR', type: 'ld2410', pin: { esp32: 16, esp32c3: 6, esp8266: 14, rp2040: 1 }, pin2: { esp32: 17, esp32c3: 7, esp8266: 12, rp2040: 0 }, pins: { out: 5 }, label: 'Presence', ha: true },
    wiring: {
      en: 'HLK-LD2410C presence radar: VCC to **5 V** (from USB/VIN; the module needs 4.5–5.5 V and draws up to about 80 mA), GND, module **TX** to the *RX* pin, module **RX** to the *TX* pin. TX and OUT of the module are 3.3 V signals, they go straight to the board. OUT (optional) to a free GPIO: HIGH while someone is there – faster and independent of the serial data. Point the module flat side forward into the room, nothing metal in front of it. Not for ESP8266: the module talks at 256000 baud, SoftwareSerial is too slow. The app picks the serial port itself: ESP32 Serial1/Serial2, C3 Serial1, Raspberry Pi Pico a hardware UART when the pins fit, otherwise a PIO UART.',
      de: 'Präsenzradar HLK-LD2410C: VCC an **5 V** (von USB/VIN; das Modul braucht 4,5–5,5 V und zieht bis etwa 80 mA), GND, **TX** des Moduls an den *RX*-Pin, **RX** des Moduls an den *TX*-Pin. TX und OUT des Moduls sind 3,3-V-Signale und gehen direkt ans Board. OUT (optional) an einen freien GPIO: HIGH, solange jemand da ist – schneller und unabhängig von den seriellen Daten. Das Modul mit der flachen Seite nach vorne in den Raum richten, kein Metall davor. Nicht für ESP8266: Das Modul spricht mit 256000 Baud, SoftwareSerial ist zu langsam. Den seriellen Anschluss wählt die App selbst: ESP32 Serial1/Serial2, C3 Serial1, Raspberry Pi Pico ein Hardware-UART, wenn die Pins passen, sonst ein PIO-UART.',
    },
    note: {
      en: 'Sketchyard speaks the LD2410 protocol itself (no extra library). In Home Assistant: the presence sensor (occupancy), **Moving** and **Still** (on change), **Moving distance** and **Still distance** in cm (every *interval*), and two settings of the module: **Hold time** 0–3600 s (how long presence stays on after the last detection) and **Max. gate** 2–8 (range, one gate = 0.75 m). The settings live in the module itself; the device reads them about 1.5 s after start and shows them in Home Assistant. With an OUT pin, *Presence* follows that pin. Command 0060 sets moving gate = still gate: different values set in the HLK app are aligned. If no data arrive for 3 s, the log says so once (usually TX/RX crossed the wrong way or no 5 V); if data stop later, the device sends *config mode off* again (5 times every 3 s, then every 60 s until data return) and logs it. Without data, Home Assistant shows the radar values as *unavailable* (presence via the OUT pin stays available). A setting the module does not confirm or rejects is logged as well.',
      de: 'Sketchyard spricht das LD2410-Protokoll selbst (keine zusätzliche Bibliothek). In Home Assistant: der Anwesenheits-Sensor (occupancy), **Bewegt** und **Ruhend** (bei Änderung), **Entfernung bewegt** und **Entfernung ruhend** in cm (alle *Intervall*) und zwei Einstellungen des Moduls: **Haltezeit** 0–3600 s (wie lange Anwesend nach der letzten Erkennung an bleibt) und **Max. Tor** 2–8 (Reichweite, ein Tor = 0,75 m). Die Einstellungen liegen im Modul selbst; das Gerät liest sie etwa 1,5 s nach dem Start und zeigt sie in Home Assistant. Mit OUT-Pin folgt *Anwesend* diesem Pin. Der Befehl 0060 setzt Tor bewegt = ruhend: abweichende Werte aus der HLK-App werden dabei angeglichen. Kommen 3 s lang keine Daten, steht das einmal im Log (meist TX/RX falsch gekreuzt oder keine 5 V); bleiben die Daten später aus, schickt das Gerät erneut *Konfig aus* (5-mal alle 3 s, dann alle 60 s, bis wieder Daten kommen) und schreibt das ins Log. Ohne Daten zeigt Home Assistant die Radar-Werte als *nicht verfügbar* (Anwesenheit über den OUT-Pin bleibt verfügbar). Eine Einstellung, die das Modul nicht bestätigt oder ablehnt, ebenfalls.',
    },
    options: [
      { key: 'pin2', label: 'tx', def: '–' },
      { key: 'out' as never, label: 'OUT', def: '–' },
      { key: 'interval_ms', label: 'interval', def: '1000', ctor: 1000 },
    ],
    sketch: `${head('Presence radar from the pin table: logs when someone comes or goes, with the distance.')}
  static bool was = false;
  if (io.RADAR.present() != was) {
    was = io.RADAR.present();
    if (was) node.log(SyLevel::Info, "Someone there, %u cm", io.RADAR.detectCm());
    else node.log(SyLevel::Info, "Room empty");
  }
}
`,
  },
  {
    type: 'modbus_rtu',
    row: { name: 'ZAEHLER', type: 'modbus_rtu', pin: { esp32: 26, esp32c3: 6, esp8266: 14, rp2040: 1 }, pin2: { esp32: 25, esp32c3: 7, esp8266: 12, rp2040: 0 }, pins: { de: 4 }, label: 'Meter', ha: true },
    wiring: {
      en: 'RS485 converter (e.g. MAX485 module): *RO* to the *RX* pin, *DI* to the *TX* pin, *DE* and *RE* bridged to the *DE* pin (converters with automatic direction need no DE pin). Blue MAX485 modules run on 5 V: then *RO* through a voltage divider (1 kΩ from RO, 2 kΩ to GND) to the 3.3 V board; DI and DE take 3.3 V directly. *A* to A and *B* to B of the device (twisted pair), GND along if the devices have no common ground. Long lines: 120 Ω between A and B at both ends of the bus. Several rows on the same RX/TX pins share the bus (one converter, up to 32 devices): same baud rate, frame and DE pin.',
      de: 'RS485-Wandler (z. B. MAX485-Modul): *RO* an den *RX*-Pin, *DI* an den *TX*-Pin, *DE* und *RE* gebrückt an den *DE*-Pin (Wandler mit automatischer Richtung brauchen keinen DE-Pin). Blaue MAX485-Module laufen mit 5 V: dann *RO* über einen Spannungsteiler (1 kΩ von RO, 2 kΩ nach GND) ans 3,3-V-Board; DI und DE vertragen 3,3 V direkt. *A* an A und *B* an B des Geräts (verdrillte Leitung), GND mitführen, wenn die Geräte keine gemeinsame Masse haben. Lange Leitungen: 120 Ω zwischen A und B an beiden Enden des Busses. Mehrere Zeilen an denselben RX/TX-Pins teilen sich den Bus (ein Wandler, bis 32 Geräte): gleiche Baudrate, gleicher Rahmen und DE-Pin.',
    },
    note: {
      en: 'One value per row, read only (FC1–4); *Table*, *Register*, *Data type*, *Word order* and *Factor* work like Modbus TCP. The rows of a bus ask one after the other, never two at once, and `loop()` never waits. At 9600 baud one query takes up to about 8 ms plus the device\'s answer time – with many rows choose a larger interval. A single lost frame is normal on RS485: the value only becomes *unavailable* after 3 failed queries in a row (no answer, CRC error or Modbus exception); the log says why once. ESP8266: SoftwareSerial, keep 9600 baud.',
      de: 'Ein Wert je Zeile, nur lesen (FC1–4); *Tabelle*, *Register*, *Datentyp*, *Wortfolge* und *Faktor* wie bei Modbus TCP. Die Zeilen eines Busses fragen nacheinander, nie zwei gleichzeitig, und `loop()` wartet nie. Bei 9600 Baud dauert eine Abfrage bis etwa 8 ms plus Antwortzeit des Geräts – bei vielen Zeilen den Abstand größer wählen. Ein einzelner verlorener Rahmen ist auf RS485 normal: Der Wert wird erst nach 3 Fehlern hintereinander *nicht verfügbar* (keine Antwort, CRC-Fehler oder Modbus-Ausnahme); das Log sagt einmal, warum. ESP8266: SoftwareSerial, bei 9600 Baud bleiben.',
    },
    options: [
      { key: 'pin2', label: 'tx', def: '–' },
      { key: 'de' as never, label: 'DE', def: '–' },
      { key: 'baud', label: 'baud', def: '9600', ctor: 9600 },
      { key: 'frame' as never, label: 'frame', def: '8N1', ctor: '8N1' },
      { key: 'unit_id' as never, label: 'unit_id', def: '1', ctor: 1 },
      { key: 'table' as never, label: 'table', def: 'holding', ctor: 'holding' },
      { key: 'reg' as never, label: 'reg', def: '0', ctor: 0 },
      { key: 'datatype' as never, label: 'datatype', def: 'u16', ctor: 'u16' },
      { key: 'timeout_ms' as never, label: 'timeout_ms', def: '200', ctor: 200 },
    ],
    sketch: `${head('Modbus RTU meter from the pin table: logs the value every 10 s, or why it is missing.')}
  static uint32_t last = 0;
  if (millis() - last < 10000) return;
  last = millis();
  if (io.ZAEHLER.ok()) node.log(SyLevel::Info, "Meter %.1f", io.ZAEHLER.value());
  else node.log(SyLevel::Warn, "Meter: no value (exception %u)", io.ZAEHLER.exception());
}
`,
  },
  {
    type: 'st7735',
    esp32Only: true,
    row: { name: 'TFT', type: 'st7735', pin: { esp32: 5, esp32c3: 7, esp8266: 0, rp2040: 0 }, pins: { dc: 2, rst: 3, sclk: 4, mosi: 6 }, panel: 'greentab', rotation: 1, label: 'Display' },
    wiring: {
      en: 'Colour TFT with ST7735 over SPI: *CS* is the row pin, plus *DC*, *SCLK* and *MOSI* (and *Reset* and *Backlight* if wired). Supply 3.3 V. *Panel* picks the variant (the coloured tab on the protective film, or the 0.96″ 160×80 of the Heltec Tracker). Only ESP32 boards.',
      de: 'Farb-TFT mit ST7735 über SPI: *CS* ist der Pin der Zeile, dazu *DC*, *SCLK* und *MOSI* (und *Reset* und *Hintergrundlicht*, wenn verdrahtet). Versorgung 3,3 V. *Panel* wählt die Variante (der farbige Reiter an der Schutzfolie, oder das 0,96″ 160×80 des Heltec Tracker). Nur ESP32-Boards.',
    },
    note: {
      en: 'No graphics code needed: the display shows text lines – `line()` like printf, `value()` with label, value and unit. *Pages*: `setPages(2)` once in `setup()`, then `page()` tells which one is shown; with a *Button* row the button turns the pages. Lines are only redrawn when their text changes. The full Adafruit GFX library is there too: `io.TFT.gfx()`.',
      de: 'Kein Grafik-Code nötig: Das Display zeigt Textzeilen – `line()` wie printf, `value()` mit Text, Wert und Einheit. *Seiten*: einmal `setPages(2)` in `setup()`, dann sagt `page()`, welche gerade zu sehen ist; mit einer *Taster*-Zeile blättert der Taster. Zeilen werden nur neu gezeichnet, wenn sich ihr Text ändert. Die volle Adafruit-GFX-Bibliothek gibt es auch: `io.TFT.gfx()`.',
    },
    options: [
      { key: 'panel', label: 'panel', def: 'mini160x80_plugin' },
      { key: 'rotation', label: 'rotation', def: '1', ctor: 1 },
      { key: 'text_size', label: 'textSize', def: '2', ctor: 2 },
      { key: 'power', label: 'powerRow', def: '–' },
      { key: 'button', label: 'buttonRow', def: '–' },
    ],
    sketch: `${head('Display TFT from the pin table: uptime and free memory as text lines.')}
  io.TFT.line(0, "Sketchyard");
  io.TFT.value(1, "Up", millis() / 1000, 0, "s");
  io.TFT.line(2, "%s", node.mqttConnected() ? "MQTT ok" : "no MQTT");
}
`,
  },
  {
    type: 'ssd1306',
    row: { name: 'OLED', type: 'ssd1306', pin: I2C_PINS.sda, pin2: I2C_PINS.scl, address: 0x3c, label: 'Display' },
    wiring: {
      en: 'Monochrome OLED 128×64 or 128×32 with SSD1306 on the I2C bus: SDA, SCL, 3.3 V, GND. Address 0x3C (most modules) or 0x3D. On the Heltec WiFi LoRa 32 it is built in (with *Reset* on GPIO21 and power from Vext) – the hardware profile sets it up.',
      de: 'Monochromes OLED 128×64 oder 128×32 mit SSD1306 am I2C-Bus: SDA, SCL, 3,3 V, GND. Adresse 0x3C (die meisten Module) oder 0x3D. Am Heltec WiFi LoRa 32 ist es fest verbaut (mit *Reset* an GPIO21 und Versorgung aus Vext) – das Hardware-Profil legt es an.',
    },
    note: {
      en: 'Same text API as the TFT: `line()`, `value()`, pages with `setPages()`/`page()` and a *Button* row. Text size 1 gives 8 lines of 21 characters on 128×64. If the display is missing, the row reports nothing and the rest keeps running.',
      de: 'Dieselbe Text-Schnittstelle wie beim TFT: `line()`, `value()`, Seiten mit `setPages()`/`page()` und einer *Taster*-Zeile. Textgröße 1 ergibt auf 128×64 acht Zeilen mit 21 Zeichen. Fehlt das Display, meldet die Zeile nichts und der Rest läuft weiter.',
    },
    options: [
      { key: 'address', label: 'address', def: '0x3c', ctor: 0x3c },
      { key: 'width', label: 'width', def: '128', ctor: 128 },
      { key: 'height', label: 'height', def: '64', ctor: 64 },
      { key: 'text_size', label: 'textSize', def: '1', ctor: 1 },
      { key: 'rotation', label: 'rotation', def: '0', ctor: 0 },
      { key: 'power', label: 'powerRow', def: '–' },
      { key: 'button', label: 'buttonRow', def: '–' },
    ],
    sketch: `// Display OLED from the pin table: two pages, turned every 5 seconds.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();  // network, OTA, Home Assistant – and the pin table (idle levels first)
  io.OLED.setPages(2);
}

void loop() {
  node.loop();  // reads all inputs of the pin table for this pass
  static uint32_t last = 0;
  if (millis() - last >= 5000) {
    last = millis();
    io.OLED.nextPage();  // a Button row in the pin table can do this instead
  }
  if (io.OLED.page() == 0) {
    io.OLED.line(0, "Sketchyard");
    io.OLED.value(1, "Up", millis() / 1000, 0, "s");
  } else {
    io.OLED.line(0, "Page 2");
    io.OLED.line(1, "%s", node.mqttConnected() ? "MQTT ok" : "no MQTT");
  }
}
`,
  },
  {
    type: 'pcf8574',
    row: { name: 'EXP', type: 'pcf8574', pin: I2C_PINS.sda, pin2: I2C_PINS.scl, label: 'Port expander' },
    wiring: {
      en: 'PCF8574 module (e.g. HW-171) on the I2C bus: SDA, SCL, GND and **VCC to 3.3 V** on ESP and Pico – at 5 V the module pull-ups would put 5 V on SDA/SCL. Address with the jumpers A0–A2: 0x20–0x27 (PCF8574) or 0x38–0x3F (PCF8574A). INT is optional: connected to a free GPIO with pull-up, inputs are read only after a change instead of every 20 ms.',
      de: 'PCF8574-Modul (z. B. HW-171) am I2C-Bus: SDA, SCL, GND und **VCC an 3,3 V** bei ESP und Pico – bei 5 V lägen SDA/SCL über die Pull-ups des Moduls auf 5 V. Adresse mit den Brücken A0–A2: 0x20–0x27 (PCF8574) oder 0x38–0x3F (PCF8574A). INT ist optional: an einem freien GPIO mit Pull-up werden die Eingänge nur nach einer Änderung gelesen statt alle 20 ms.',
    },
    note: {
      en: 'The expander gives 8 extra pins: in the rows *Input*, *Button*, *Output* and *Relay* choose `EXP.0`–`EXP.7` as the pin. A pin is either an input (weak pull-up, a contact to GND switches it) or an output that pulls **low** with up to 25 mA – high only gives about 0.1 mA. So connect LEDs and relay modules against VCC and leave the output *active LOW* (the default). No pull-down, no PWM, no counter on expander pins. If the chip does not answer, the log says so once, inputs keep their last state, and outputs are written again as soon as it is back.',
      de: 'Der Expander bringt 8 zusätzliche Pins: In den Zeilen *Eingang*, *Taster*, *Ausgang* und *Relais* als Pin `EXP.0`–`EXP.7` wählen. Ein Pin ist entweder Eingang (schwacher Pull-up, ein Kontakt nach GND schaltet ihn) oder Ausgang, der mit bis zu 25 mA nach **Low** zieht – High liefert nur etwa 0,1 mA. LEDs und Relaismodule darum gegen VCC anschließen und den Ausgang *aktiv LOW* lassen (Standard). Kein Pull-down, kein PWM, kein Zähler an Expander-Pins. Antwortet der Chip nicht, steht das einmal im Log, Eingänge behalten ihren letzten Stand, und die Ausgänge werden neu geschrieben, sobald er wieder da ist.',
    },
    options: [{ key: 'address', label: 'address', def: '0x20', ctor: 0x20 }],
    sketch: `${head('Port expander EXP from the pin table: report when the chip stops or starts answering.')}
  // Rows with pin EXP.0 … EXP.7 (input, button, output, relay) work like any other row: io.NAME.on() …
  static bool was = true;
  if (io.EXP.online() != was) {
    was = io.EXP.online();
    node.log(was ? SyLevel::Info : SyLevel::Warn, "PCF8574 %s, port 0x%02X", was ? "online" : "offline", io.EXP.port());
  }
}
`,
  },
  {
    type: 'hx711',
    row: { name: 'SCALE', type: 'hx711', pin: { esp32: 32, esp32c3: 4, esp8266: 12, rp2040: 2 }, pin2: { esp32: 33, esp32c3: 5, esp8266: 14, rp2040: 3 }, cal_weight: 500, label: 'Scale', ha: true } as DocRow,
    wiring: {
      en: 'HX711 module: **VCC (and VDD, if the board has both) to 3.3 V** on ESP and Pico, GND, DT/DOUT and SCK to two free GPIOs. Load cell: red E+, black E−, white A−, green A+ (colours vary by maker). If the weight goes negative when loaded, swap A+ and A− – or keep it, a negative factor works too. Short wires to the load cell; keep the module away from Wi-Fi antennas and switching supplies. DOUT uses the internal pull-up – ESP32 GPIO34–39 and ESP8266 GPIO16 have none: there put 10 kΩ from DOUT to 3.3 V (the app warns).',
      de: 'HX711-Modul: **VCC (und VDD, falls die Platine beide hat) an 3,3 V** bei ESP und Pico, GND, DT/DOUT und SCK an zwei freie GPIOs. Wägezelle: rot E+, schwarz E−, weiß A−, grün A+ (Farben je nach Hersteller). Wird das Gewicht beim Belasten negativ, A+ und A− tauschen – oder lassen, ein negativer Faktor geht auch. Kurze Leitungen zur Wägezelle; Modul nicht direkt neben WLAN-Antenne oder Schaltnetzteil. DOUT nutzt den internen Pull-up – ESP32 GPIO34–39 und ESP8266 GPIO16 haben keinen: dort 10 kΩ von DOUT nach 3,3 V setzen (die App warnt).',
    },
    note: {
      en: 'Calibrating: empty scale → button *Tare* in Home Assistant, then put the *calibration weight* on it → *Calibrate*. Tare and factor survive restart and update. The factor (raw counts per unit) can also be typed in HA or set in code with `setFactor()`. The device does not wait for the chip: `node.loop()` only checks whether a value is ready (10 per second) and clocks it out in a few microseconds. If the HX711 stops sending, or the value sits at the limit (load cell wrongly wired or overloaded), the log says so once and `ok()` is false. After start, wake-up and a gap of more than 0.5 s the first 4 values are dropped (settling) – the first value reaches Home Assistant after about half a second. Deep sleep: ESP32 holds SCK high, the HX711 is off. ESP8266 cannot hold a pin in deep sleep – an **external 10 kΩ pull-up from SCK to 3.3 V** keeps the HX711 off while sleeping (do not use GPIO15/D8 for SCK, it must be low at boot).',
      de: 'Kalibrieren: leere Waage → Taster *Tara* in Home Assistant, dann das *Kalibriergewicht* auflegen → *Kalibrieren*. Tara und Faktor überleben Neustart und Update. Den Faktor (Rohwert je Einheit) kann man auch in HA eintippen oder im Code mit `setFactor()` setzen. Das Gerät wartet nicht auf den Chip: `node.loop()` schaut nur, ob ein Wert fertig ist (10 pro Sekunde), und taktet ihn in wenigen Mikrosekunden heraus. Sendet der HX711 nicht mehr oder steht der Wert am Anschlag (Wägezelle falsch angeschlossen oder überlastet), steht das einmal im Log und `ok()` ist false. Nach dem Start, dem Aufwachen und einer Lücke über 0,5 s werden die ersten 4 Werte verworfen (Einschwingen) – der erste Wert kommt nach etwa einer halben Sekunde in Home Assistant an. Tiefschlaf: ESP32 hält SCK high, der HX711 ist aus. ESP8266 kann im Tiefschlaf keinen Pin halten – ein **externer Pull-up 10 kΩ von SCK nach 3,3 V** hält den HX711 im Schlaf aus (SCK nicht an GPIO15/D8, der muss beim Booten low sein).',
    },
    options: [
      { key: 'gain' as never, label: 'gain', def: '128', ctor: '128' },
      { key: 'samples' as never, label: 'samples', def: '10', ctor: 10 },
      { key: 'cal_weight' as never, label: 'cal_weight', def: '0', ctor: 0 },
      { key: 'unit', label: 'unit', def: 'g', ctor: 'g' },
      { key: 'precision', label: 'precision', def: '1', ctor: 1 },
      { key: 'interval_ms', label: 'reportEvery', def: '1000', ctor: 1000 },
      { key: 'icon', label: 'icon', def: '–' },
    ],
    sketch: `${head('Scale SCALE from the pin table: weight into the log every 10 seconds.')}
  static uint32_t last = 0;
  if (millis() - last >= 10000) {
    last = millis();
    if (io.SCALE.ok()) node.log(SyLevel::Info, "weight %.1f g", io.SCALE.weight());
  }
}
`,
  },
  {
    type: 'lcd',
    row: { name: 'LCD', type: 'lcd', pin: I2C_PINS.sda, pin2: I2C_PINS.scl, label: 'Display', ha: true } as DocRow,
    wiring: {
      en: 'Text LCD 1602 or 2004 with I2C backpack (PCF8574, e.g. HW-061/FC-113): **VCC to 5 V** – at 3.3 V there is hardly any contrast. The backpack then expects at least 3.5 V as high, more than ESP and Pico give. **Recommended:** SDA and SCL through a 4-channel level shifter with BSS138 (LV to 3.3 V, HV to 5 V, GND common). Arduino Uno/Nano/Mega need no shifter. *Without shifter* (outside the specification, usually works): remove the two 4.7 kΩ pull-ups on the backpack and put pull-ups to 3.3 V on SDA/SCL. Contrast: turn the blue potentiometer on the backpack – with a new display often nothing is visible at first. Address 0x27 (PCF8574T) or 0x3F (PCF8574AT).',
      de: 'Text-LCD 1602 oder 2004 mit I2C-Rucksack (PCF8574, z. B. HW-061/FC-113): **VCC an 5 V** – bei 3,3 V kaum Kontrast. Der Rucksack erwartet dann mindestens 3,5 V als High, mehr als ESP und Pico liefern. **Empfohlen:** SDA und SCL über einen 4-Kanal-Pegelwandler mit BSS138 (LV an 3,3 V, HV an 5 V, GND gemeinsam). Arduino Uno/Nano/Mega brauchen keinen Wandler. *Ohne Wandler* (außerhalb der Spezifikation, funktioniert meist): die zwei 4,7-kΩ-Pull-ups auf dem Rucksack entfernen und Pull-ups nach 3,3 V an SDA/SCL setzen. Kontrast: das blaue Poti auf dem Rucksack drehen – bei einem neuen Display ist anfangs oft nichts zu sehen. Adresse 0x27 (PCF8574T) oder 0x3F (PCF8574AT).',
    },
    note: {
      en: '`print(row, "Temp %d", t)` writes a whole line (cut to the width, rest blank), `print(row, col, …)` only the given characters. Nothing waits for the display: `print()` fills a buffer, `node.loop()` sends only changed characters (one I2C transfer per character, about 0.4 ms at 100 kHz; up to 8 per pass, none started after 2 ms – so a pass takes at most about 2.9 ms) – printing every pass does not flicker. Umlauts, ß, ° and µ are converted; *Character ROM* a00 fits almost all displays, a02 is the European ROM. Home Assistant shows the line as the display has it: on a00 capital umlauts come back small (Ä → ä), characters missing in the ROM as `?`; a00 also has `¥` in place of `\` and `→` in place of `~` (the text in HA keeps `\` and `~`). Text stays empty although the display answers: *Backpack wiring* = alt (older mjkdz backpacks). If the display does not answer, the log says so once; plugged in again it is set up anew and shows the current text – also when it was swapped quickly without anything being written (the port is read back once a second). In Home Assistant every line is a text (typing writes the line) and the backlight a switch. Switching *Size* from 20x4 to 16x2 does not remove the entities *Line 3*/*Line 4* from Home Assistant (they stay, without a value): delete them there by hand. On Uno/Nano `printf` knows no `%f` – use `dtostrf()`.',
      de: '`print(zeile, "Temp %d", t)` schreibt eine ganze Zeile (auf die Breite gekürzt, Rest leer), `print(zeile, spalte, …)` nur die angegebenen Zeichen. Nichts wartet auf das Display: `print()` füllt einen Puffer, `node.loop()` schickt nur geänderte Zeichen (je Zeichen eine I2C-Übertragung, bei 100 kHz etwa 0,4 ms; bis 8 je Durchlauf, nach 2 ms kein neues mehr – ein Durchlauf dauert also bis ca. 2,9 ms) – jede Runde drucken flackert nicht. Umlaute, ß, ° und µ werden umgesetzt; *Zeichensatz (ROM)* a00 passt für fast alle Displays, a02 ist das europäische ROM. Home Assistant zeigt die Zeile so, wie das Display sie hat: bei a00 kommen große Umlaute klein zurück (Ä → ä), Zeichen, die im ROM fehlen, als `?`; a00 hat außerdem `¥` statt `\` und `→` statt `~` (der Text in HA behält `\` und `~`). Bleibt der Text leer, obwohl das Display antwortet: *Rucksack-Belegung* = alt (ältere mjkdz-Rucksäcke). Antwortet das Display nicht, steht das einmal im Log; wieder angesteckt wird es neu eingerichtet und zeigt den aktuellen Text – auch wenn es schnell getauscht wurde, ohne dass etwas geschrieben wurde (der Port wird jede Sekunde zurückgelesen). In Home Assistant ist jede Zeile ein Text (Eintippen schreibt die Zeile) und die Beleuchtung ein Schalter. Wird *Größe* von 20x4 auf 16x2 umgestellt, verschwinden die Entitäten *Zeile 3*/*Zeile 4* nicht aus Home Assistant (sie bleiben, ohne Wert): dort von Hand löschen. Auf Uno/Nano kennt `printf` kein `%f` – dafür `dtostrf()` nehmen.',
    },
    options: [
      { key: 'address', label: 'address', def: '0x27', ctor: 0x27 },
      { key: 'size' as never, label: 'size', def: '16x2', ctor: '16x2' },
      { key: 'pinmap' as never, label: 'pinmap', def: 'standard', ctor: 'standard' },
      { key: 'backlight' as never, label: 'backlight', def: 'high', ctor: 'high' },
      { key: 'charset' as never, label: 'charset', def: 'a00', ctor: 'a00' },
    ],
    sketch: `${head('Text LCD from the pin table: uptime in line 0, Wi-Fi state in line 1.')}
  uint32_t s = millis() / 1000;
  io.LCD.print(0, "Up %lu:%02lu", (unsigned long)(s / 60), (unsigned long)(s % 60));  // only changes are sent
  io.LCD.print(1, "%s", node.mqttConnected() ? "MQTT ok" : "no MQTT");
}
`,
  },
  {
    type: 'sy_ext',
    row: EXT_ROW,
    wiring: {
      en: 'Arduino Nano, Uno, Pro Mini or Mega with the firmware *sy-ext* (tab *Flash* → *USB* → *Extension board (sy-ext)*, needs the Optiboot bootloader). Extension D1 (TX) → voltage divider 1 kΩ / 2 kΩ (2 kΩ = two 1 kΩ in series, or a level shifter) → *RX* pin of the ESP/Pico; *TX* pin → 220 Ω → extension D0 (RX); GND common. Unplug D0 while flashing the extension over USB. Never put 5 V straight on an ESP or Pico pin.',
      de: 'Arduino Nano, Uno, Pro Mini oder Mega mit der Firmware *sy-ext* (Reiter *Flashen* → *USB* → *Erweiterungsboard (sy-ext)*, braucht den Optiboot-Bootloader). D1 (TX) der Erweiterung → Spannungsteiler 1 kΩ / 2 kΩ (2 kΩ = zwei 1 kΩ in Reihe, oder ein Pegelwandler) → *RX*-Pin des ESP/Pico; *TX*-Pin → 220 Ω → D0 (RX) der Erweiterung; GND gemeinsam. Beim Flashen der Erweiterung über USB D0 abziehen. Nie 5 V direkt an einen Pin eines ESP oder Pico legen.',
    },
    note: {
      en: 'The extension board gives the pins of the Arduino as extra pins: in the rows *Input*, *Button*, *Output*, *Relay*, *PWM* and *Analog* choose `EXT1.D2` … as the pin; *Servo*, *DS18B20 (extension)*, *Stepper* and *LED strip* exist only there. If the link breaks, the extension puts every output into its safe state (idle level, PWM 0, steppers stop with EN off, strips dark, servos limp). In Home Assistant *online* and the *firmware* version are diagnostics. Not a safety component – an emergency stop belongs in hardware.',
      de: 'Das Erweiterungsboard bringt die Pins des Arduino als zusätzliche Pins: In den Zeilen *Eingang*, *Taster*, *Ausgang*, *Relais*, *PWM* und *Analog* als Pin `EXT1.D2` … wählen; *Servo*, *DS18B20 (Erweiterung)*, *Schrittmotor* und *LED-Streifen* gibt es nur dort. Reißt die Verbindung ab, setzt die Erweiterung alle Ausgänge in den sicheren Zustand (Ruhepegel, PWM 0, Schrittmotoren stoppen mit EN aus, Streifen dunkel, Servos kraftlos). In Home Assistant sind *online* und die *Firmware*-Version Diagnosen. Kein Sicherheitsbauteil – ein Not-Halt gehört in die Hardware.',
    },
    options: [{ key: 'board' as never, label: 'board', def: 'nano', ctor: 'nano' }],
    sketch: `${head('Extension board EXT1 from the pin table: report when the link breaks or comes back.')}
  static bool was = false;
  if (io.EXT1.online() != was) {
    was = io.EXT1.online();
    node.log(was ? SyLevel::Info : SyLevel::Warn, "Extension %s", was ? "online" : "offline");
  }
}
`,
  },
  {
    type: 'servo',
    pre: [EXT_ROW],
    row: { name: 'FLAP', type: 'servo', exp: 'EXT1', pin: at(9), label: 'Flap', ha: true } as DocRow,
    wiring: {
      en: 'Servo signal (orange/yellow) to a pin of the extension board, brown/black to GND. **Own 5 V supply** for the servo (1–2 A per servo), its GND joined with the extension – never from the 5 V pin of the Arduino. On Nano/Uno a servo blocks PWM on D9/D10, on the Mega on D44–D46 (the app warns).',
      de: 'Signal des Servos (orange/gelb) an einen Pin des Erweiterungsboards, braun/schwarz an GND. **Eigene 5-V-Versorgung** für den Servo (1–2 A je Servo), GND mit der Erweiterung verbunden – nie aus dem 5-V-Pin des Arduino. Am Nano/Uno sperrt ein Servo PWM auf D9/D10, am Mega auf D44–D46 (die App warnt).',
    },
    note: {
      en: 'Only on an extension board (Nano/Uno up to 4 servos, Mega up to 8). In Home Assistant the angle is a number 0–180. When the link breaks the servo goes limp – a flap under load needs a mechanical brake or a self-locking gear.',
      de: 'Nur am Erweiterungsboard (Nano/Uno bis 4 Servos, Mega bis 8). In Home Assistant ist der Winkel eine Zahl 0–180. Reißt die Verbindung ab, wird der Servo kraftlos – eine Klappe unter Last braucht eine mechanische Bremse oder ein selbsthemmendes Getriebe.',
    },
    options: [{ key: 'start_deg' as never, label: 'start_deg', def: '90', ctor: 90 }, ...HA_OPTS(false)],
    sketch: `${head('Servo FLAP on the extension board: open and close it once a minute.')}
  static uint32_t last = 0;
  if (millis() - last >= 60000) {
    last = millis();
    io.FLAP.write(io.FLAP.value() < 90 ? 180 : 0);
  }
}
`,
  },
  {
    type: 'ext_ds18b20',
    pre: [EXT_ROW],
    row: { name: 'WATER', type: 'ext_ds18b20', exp: 'EXT1', pin: at(4), label: 'Water', ha: true } as DocRow,
    wiring: {
      en: 'DS18B20 to a pin of the extension board: data to the pin, **4.7 kΩ from data to 5 V** (the Arduino supply), VDD to 5 V, GND to GND. One sensor per pin (Nano/Uno up to 4, Mega up to 8) – the extension measures and sends only the value.',
      de: 'DS18B20 an einen Pin des Erweiterungsboards: Daten an den Pin, **4,7 kΩ von Daten nach 5 V** (Versorgung des Arduino), VDD an 5 V, GND an GND. Ein Fühler je Pin (Nano/Uno bis 4, Mega bis 8) – die Erweiterung misst und schickt nur den Wert.',
    },
    options: [{ key: 'interval_ms', label: 'interval', def: '10000', ctor: 10000 }, { key: 'offset', label: 'offset', def: '0' }, { key: 'precision', label: 'precision', def: '1' }, ...HA_OPTS(false)],
    sketch: `${head('DS18B20 WATER on the extension board: warning below 4 °C.')}
  static bool cold = false;
  if (io.WATER.ok() && (io.WATER.temperature() < 4) != cold) {
    cold = !cold;
    node.log(cold ? SyLevel::Warn : SyLevel::Info, "Water %.1f °C", io.WATER.temperature());
  }
}
`,
  },
  {
    type: 'stepper',
    pre: [EXT_ROW],
    row: { name: 'DOOR', type: 'stepper', exp: 'EXT1', pin: at(2), pin2: at(3), pins: { en: 8 }, label: 'Door', ha: true } as DocRow,
    wiring: {
      en: 'Driver with STEP/DIR input (A4988, DRV8825, TMC2208, TB6600): STEP and DIR to two pins of the extension board, EN optional to a third (low = on). **Own motor supply** at the driver (e.g. 12–24 V with 100 µF at the driver), GND joined with the extension. Set the current limit at the driver before the first run.',
      de: 'Treiber mit STEP/DIR-Eingang (A4988, DRV8825, TMC2208, TB6600): STEP und DIR an zwei Pins des Erweiterungsboards, EN optional an einen dritten (low = ein). **Eigene Motorversorgung** am Treiber (z. B. 12–24 V mit 100 µF am Treiber), GND mit der Erweiterung verbunden. Den Strom am Treiber vor dem ersten Lauf einstellen.',
    },
    note: {
      en: 'Only on an extension board, up to 2 steppers. The extension creates the steps with ramp (speed in steps/s, acceleration in steps/s²); the ESP only sends the target. In Home Assistant the target position is a number. When the link breaks the motor stops and EN switches the driver off.',
      de: 'Nur am Erweiterungsboard, bis 2 Schrittmotoren. Die Erweiterung erzeugt die Schritte mit Rampe (Geschwindigkeit in Schritten/s, Beschleunigung in Schritten/s²); der ESP schickt nur das Ziel. In Home Assistant ist die Zielposition eine Zahl. Reißt die Verbindung ab, stoppt der Motor und EN schaltet den Treiber ab.',
    },
    options: [{ key: 'speed' as never, label: 'speed', def: '400', ctor: 400 }, { key: 'accel' as never, label: 'accel', def: '800', ctor: 800 }, ...HA_OPTS(false)],
    sketch: `${head('Stepper DOOR on the extension board: back and forth between 0 and 2000 steps.')}
  if (!io.DOOR.busy()) io.DOOR.moveTo(io.DOOR.position() == 0 ? 2000 : 0);
}
`,
  },
  {
    type: 'ledstrip',
    pre: [EXT_ROW],
    row: { name: 'STRIP', type: 'ledstrip', exp: 'EXT1', pin: at(6), count: 30, label: 'Strip', ha: true } as DocRow,
    wiring: {
      en: 'WS2812B/NeoPixel strip: DIN through 330 Ω to a pin of the extension board, GND joined. **Own 5 V supply** at the strip (up to 60 mA per LED at full white), 1000 µF across the supply at the strip. Nano/Uno up to 100 LEDs in all, Mega up to 500.',
      de: 'WS2812B/NeoPixel-Streifen: DIN über 330 Ω an einen Pin des Erweiterungsboards, GND verbunden. **Eigene 5-V-Versorgung** am Streifen (bis 60 mA je LED bei vollem Weiß), 1000 µF über der Versorgung am Streifen. Nano/Uno bis 100 LEDs gesamt, Mega bis 500.',
    },
    note: {
      en: 'Only on an extension board, up to 2 strips. In Home Assistant the strip is a light with brightness and colour; all LEDs show the same colour. When the link breaks the strip goes dark.',
      de: 'Nur am Erweiterungsboard, bis 2 Streifen. In Home Assistant ist der Streifen ein Licht mit Helligkeit und Farbe; alle LEDs zeigen dieselbe Farbe. Reißt die Verbindung ab, wird der Streifen dunkel.',
    },
    options: [{ key: 'count' as never, label: 'count', def: '–' }, ...HA_OPTS(false)],
    sketch: `${head('LED strip STRIP on the extension board: orange while MQTT is not connected.')}
  static bool was = true;
  if (node.mqttConnected() != was) {
    was = node.mqttConnected();
    if (was) io.STRIP.off();
    else io.STRIP.fill(255, 80, 0);
  }
}
`,
  },
];
/** Zeile mit den Pins einer Familie (wie exampleIo im Server). */
export function rowFor(r: DocRow, family: keyof PinByFamily): IoItem {
  // Reihenfolge wie in der Gerätedatei der App: name, pin, (pin2), type, …
  const { name, pin, pin2, type, ...rest } = r;
  return { name, pin: pin[family], ...(pin2 ? { pin2: pin2[family] } : {}), type, ...rest } as IoItem;
}
