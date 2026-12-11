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

- **Erste Zeile `node.loop1();` – Pflicht.** Ohne sie läuft loop1 bis zum Halt ungeschützt; im
  Safe-Mode muss Kern 1 dann zurückgesetzt werden und kann dabei in einer Sperre stecken (malloc,
  Serial, Queues) – Restrisiko hängender Safe-Mode-Start. Außerdem ist sie das Lebenszeichen für den Watchdog: Hängt loop1 30 s
  (`SY_LOOP1_WDT_S`), startet das Gerät neu (Reset-Grund `sy:loop1-haengt`). Auf RP2040/RP2350 geht
  das nur mit diesem Aufruf; ohne ihn steht einmal im Log
  `loop1 watchdog inactive: call node.loop1() in loop1()`. RP2040/RP2350 starten den zweiten Kern
  schon vor `setup()`: `node.loop1()` wartet, bis `node.begin()` fertig ist (auch im OTA-Fenster).
- **Werte übergeben mit `SyShared<T>`** (ein Wert oder eine Struktur, nie halb geschrieben) oder
  **`SyQueue<T, N>`** (mehrere Werte oder Ereignisse der Reihe nach, loop1 schreibt, loop liest).
  In `SyShared::update(f)` keine Entität setzen und keinen Ausgang schalten – auf RP2040/RP2350
  hängt das Gerät sonst (Deadlock).
- **HA-Werte** (`setValue`, `setState`) dürfen aus loop1 gesetzt werden; gesendet werden sie im
  nächsten `node.loop()`. Höchstens 16 Textänderungen pro loop-Durchlauf – weitere werden verworfen
  und im Log gezählt. Besser: in loop1 messen, aus loop melden (wie dieser Sketch).
- **HA-Ereignisse** (`HaEvent`, `HaDeviceTrigger`, `HaTagScanner`) nur aus loop: aus loop1 werden sie nicht
  gesendet (im Log gezählt). Mit einer `SyQueue` an loop übergeben.
- **Kein WLAN, MQTT oder Serial** aus loop1. `node.log()` geht – loop gibt die Zeile aus.
- **Ausgänge** aus der Pin-Tabelle dürfen aus loop1 geschaltet werden. Mit Verriegelung oder
  Laufzeitgrenze (`setMaxOn`) wartet der Wunsch auf das nächste `node.loop()`, „aus“ wirkt sofort.
  Bevor `node.begin()` fertig ist, werden Wünsche aus loop1 verworfen.
- **Safe-Mode** hält das eigene `setup()`/`loop()` und loop1 an: Auf dem ESP32 startet loop1 nicht,
  auf RP2040/RP2350 wird der zweite Kern angehalten (er bleibt in `node.loop1()` stehen oder wird
  zurückgesetzt, wenn loop1 dort nicht binnen 2 s ankommt). OTA geht weiter. Restrisiko auf
  RP2040/RP2350: `setup1()` läuft vor der Safe-Mode-Entscheidung – ein Absturz dort fängt der
  Safe-Mode nicht ab (`setup1()` kurz halten, notfalls per USB flashen).
- **Stack** des loop1-Tasks auf dem ESP32: 8 KB (`SY_LOOP1_STACK`).
