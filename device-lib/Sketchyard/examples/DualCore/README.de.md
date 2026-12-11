# Zwei Kerne: messen mit loop1

Der zweite Kern tastet einen Analogeingang 1000-mal pro Sekunde ab, der erste meldet den Mittelwert
jeder Sekunde alle 10 s an Home Assistant:

| Entität | Inhalt |
|---|---|
| Level (Füllstand) | Mittelwert der letzten Sekunde in % (0 … 3,3 V) |
| Samples per second | wie viele Messungen loop1 geschafft hat (Diagnose) |

**Boards:** ESP32 und ESP32-S3 (zwei Kerne), RP2040 und RP2350 (Pico, Pico 2). Auf dem ESP32-C3
(ein Kern) läuft der Sketch auch, loop1 läuft dann abwechselnd mit loop. ESP8266 und AVR haben kein
loop1 – der Compiler meldet `redefinition of 'void loop1()'`.

**Anschluss:** Potentiometer zwischen 3,3 V und GND, Schleifer an `A0` (ESP32: GPIO 36, C3: GPIO 0,
S3: GPIO 1, Pico: GP26). Anderer Pin: Parameter `SENSOR_PIN`.

## Regeln für loop1()

- **Erste Zeile `if (!node.loop1()) return;`** – Lebenszeichen für den Watchdog: Hängt loop1
  30 s (`SY_LOOP1_WDT_S`), startet das Gerät neu (Reset-Grund `sy:loop1-haengt`). Auf RP2040/RP2350
  geht das nur mit diesem Aufruf; ohne ihn steht einmal im Log
  `loop1 watchdog inactive: call node.loop1() in loop1()`. `false` heißt: noch nicht. RP2040/RP2350
  starten den zweiten Kern schon vor `setup()`, also auch im OTA-Fenster und im Safe-Mode – dort
  wartet loop1.
- **Werte übergeben mit `SyShared<T>`** (ein Wert oder eine Struktur, nie halb geschrieben) oder
  **`SyQueue<T, N>`** (mehrere Werte oder Ereignisse der Reihe nach, loop1 schreibt, loop liest).
- **HA-Werte** (`setValue`, `setState`) dürfen aus loop1 gesetzt werden; gesendet werden sie im
  nächsten `node.loop()`. Höchstens 16 Textänderungen pro loop-Durchlauf – weitere werden verworfen
  und im Log gezählt. Besser: in loop1 messen, aus loop melden (wie dieser Sketch).
- **HA-Ereignisse** (`HaEvent`, `HaDeviceTrigger`, `HaTagScanner`) nur aus loop: aus loop1 werden sie nicht
  gesendet (im Log gezählt). Mit einer `SyQueue` an loop übergeben.
- **Kein WLAN, MQTT oder Serial** aus loop1. `node.log()` geht – loop gibt die Zeile aus.
- **Ausgänge** aus der Pin-Tabelle dürfen aus loop1 geschaltet werden. Mit Verriegelung wartet der
  Wunsch auf das nächste `node.loop()`, „aus“ wirkt sofort. Im Safe-Mode und bevor `node.begin()`
  fertig ist, werden Wünsche aus loop1 verworfen.
- **Safe-Mode** hält das eigene `setup()`/`loop()` an. Auf dem ESP32 startet auch loop1 nicht; auf
  RP2040/RP2350 läuft der zweite Kern weiter, aber `node.loop1()` liefert `false`, und Ausgänge/HA
  aus loop1 sind gesperrt. Code, der Pins direkt schreibt, muss mit der `node.loop1()`-Zeile
  beginnen.
- **Stack** des loop1-Tasks auf dem ESP32: 8 KB (`SY_LOOP1_STACK`).
