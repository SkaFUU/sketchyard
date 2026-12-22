# sy-ext – Erweiterungsboard über UART

Ein Arduino Nano, Uno, Pro Mini oder Mega 2560 mit der Firmware **sy-ext** bringt einem ESP32/ESP8266/RP2040
weitere Pins: Eingänge, Taster, Ausgänge, Relais, PWM, Analog sowie Servo, DS18B20, Schrittmotor und
LED-Streifen (WS2812). In der Pin-Tabelle eine Zeile **Erweiterungsboard** anlegen (z. B. `EXT1`) und bei
den anderen Zeilen als Pin `EXT1.D5` oder `EXT1.A0` wählen.

## Firmware aufspielen

**In Sketchyard:** Gerät öffnen → Flashen → USB → „Am Server-Rechner“ → Schnittstellen suchen →
Abschnitt **Erweiterungsboard (sy-ext)** → Board wählen → **Erweiterungsboard flashen**.
Ohne USB am Server (z. B. Home Assistant): **HEX herunterladen** und mit der Arduino IDE oder avrdude aufspielen.

- **Bootloader Optiboot nötig.** Nano: in der Arduino IDE „ATmega328P“, nicht „ATmega328P (Old Bootloader)“.
  Der alte Bootloader hängt nach einem Watchdog-Reset in einer Schleife – nicht unterstützt.
  Pro-Mini-Klone haben oft den alten Bootloader: einmal Optiboot per ISP brennen (z. B. „Bootloader brennen“
  mit Board „Arduino Uno“). Der Mega 2560 ist nicht betroffen.
- Beim Flashen den Draht an **D0 (RX)** abziehen, sonst stört der ESP den Upload. Trotzdem „not in sync“?
  Den Hauptcontroller beim Flashen vom Strom trennen (beim ESP32-C3 beobachtet).
- Sketchyard verweigert Ports, die nicht angeschlossen sind, und den Port, an dem zuletzt ein **geschütztes**
  Gerät per USB geflasht wurde. Es kennt nur Ports, über die aus Sketchyard geflasht wurde – ein anderswo
  (z. B. mit der Arduino IDE) geflashter Controller wird nicht erkannt: vor dem Flashen den Port prüfen.

## Verdrahtung

| Erweiterungsboard | ESP |
|---|---|
| TX (D1) | über Spannungsteiler an RX |
| RX (D0) | über 220 Ω an TX |
| GND | GND (gemeinsame Masse, Pflicht) |

- **Spannungsteiler 5 V → 3,3 V:** 1 kΩ vom Nano-TX zum ESP-RX, von dort 2 kΩ nach GND
  (2 kΩ = zwei 1 kΩ in Reihe). Beim Pro Mini 3,3 V entfällt der Teiler.
- **220 Ω in ESP-TX → D0:** Beim Nano/Uno hängt der USB-Wandler (CH340/16U2) über 1 kΩ an D0; der Widerstand
  schützt beide Seiten, wenn USB gleichzeitig steckt.
- Baud: 115200, Pro Mini 3,3 V / 8 MHz: 57600 (stellt Sketchyard selbst ein).
- Servos, Schrittmotoren und LED-Streifen **aus eigenem Netzteil** versorgen, nicht vom 5-V-Pin des Boards –
  nur die Masse verbinden.

## Grenzen je Board

| | Nano / Uno / Pro Mini | Mega 2560 |
|---|---|---|
| Servos | 4 | 8 |
| DS18B20 | 4 | 8 |
| Schrittmotoren | 2 | 2 |
| LED-Streifen | 2, zusammen höchstens 100 LEDs | 2, zusammen höchstens 500 LEDs |
| PWM, solange ein Servo läuft | nicht an D9/D10 | nicht an D44–D46 |
| Nur analog | A6, A7 (Nano/Pro Mini) | – |

Sketchyard prüft diese Grenzen in der Pin-Tabelle.

## Sicherheit

- Verliert das Erweiterungsboard 2 s lang die Verbindung, gehen Ausgänge auf ihren sicheren Pegel (normal: aus),
  PWM auf 0, Schrittmotoren stoppen (EN abgeschaltet), LED-Streifen werden dunkel. Servos bekommen keinen Impuls
  mehr und sind kraftlos – eine Last am Servo braucht eine eigene Bremse oder Selbsthemmung.
- In Home Assistant zeigt die Zeile des Erweiterungsboards zwei Diagnose-Entitäten: **online** und **Firmware**.
- Das Erweiterungsboard ist kein Sicherheitsbauteil: Not-Aus und Verriegelungen gehören in Hardware.
