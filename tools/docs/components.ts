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
  row: DocRow;
  wiring?: L;
  /** Zusätzlicher Hinweis unter den Optionen */
  note?: L;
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

const I2C_PINS = { sda: { esp32: 21, esp32c3: 6, esp8266: 4, rp2040: 4 }, scl: { esp32: 22, esp32c3: 7, esp8266: 5, rp2040: 5 } };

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
      en: 'At most 3.3 V on the pin. Raw values: ESP32 and Pico 0–4095, ESP8266 0–1023 (NodeMCU and D1 mini have a divider for 0–3.3 V on A0; the bare chip takes only 1 V). Sensors with 0–10 V need a voltage divider, 4–20 mA a shunt resistor (e.g. 150 Ω → 0.6–3 V). On the classic ESP32, use ADC1 pins – ADC2 does not work while WiFi is on.',
      de: 'Höchstens 3,3 V am Pin. Rohwerte: ESP32 und Pico 0–4095, ESP8266 0–1023 (NodeMCU und D1 mini haben an A0 einen Teiler für 0–3,3 V; der nackte Chip verträgt nur 1 V). Sensoren mit 0–10 V brauchen einen Spannungsteiler, 4–20 mA einen Messwiderstand (z. B. 150 Ω → 0,6–3 V). Am klassischen ESP32 ADC1-Pins nehmen – ADC2 geht nicht, solange WLAN an ist.',
    },
    note: {
      en: 'The example scales 0–4095 to 0–100 %; on an ESP8266 the raw range is 0–1023. *Filter* smooths the value (0 = off, 0.9 = strong).',
      de: 'Das Beispiel rechnet 0–4095 in 0–100 % um; am ESP8266 ist der Rohbereich 0–1023. *Filter* glättet den Wert (0 = aus, 0,9 = stark).',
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
];

/** Zeile mit den Pins einer Familie (wie exampleIo im Server). */
export function rowFor(r: DocRow, family: keyof PinByFamily): IoItem {
  // Reihenfolge wie in der Gerätedatei der App: name, pin, (pin2), type, …
  const { name, pin, pin2, type, ...rest } = r;
  return { name, pin: pin[family], ...(pin2 ? { pin2: pin2[family] } : {}), type, ...rest } as IoItem;
}
