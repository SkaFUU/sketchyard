# Anwesenheit mit LD2410C-Radar

Das HLK-LD2410C ist ein 24-GHz-Radarmodul: Anders als ein PIR erkennt es auch Menschen, die still
sitzen oder liegen (Atmen genügt). Das Gerät spricht mit ihm über einen UART mit 256000 Baud und einem
eigenen Protokoll (keine zusätzliche Bibliothek) und wartet nie auf eine Antwort.

**Pin-Tabelle** (Gerät → Reiter I/O) – wird beim Anlegen passend zum Board ausgefüllt:

| Name | Art | Pin (ESP32 / C3 / Pico) | Einstellung |
|---|---|---|---|
| RADAR | LD2410C | RX 26 / 6 / 1, TX 25 / 7 / 0, OUT 27 / 5 / 2 | Intervall 1 s |
| LED | Ausgang | 4 / 10 / 25 | aktiv high |

**Verdrahtung:**

- VCC des Radars an **5 V** (USB/VIN), GND an GND. An 3,3 V läuft das Modul nicht zuverlässig.
- TX des Radars → RX des Boards, RX des Radars → TX des Boards (gekreuzt). TX und OUT des Radars sind
  3,3 V – kein Teiler.
- OUT des Radars → OUT-Pin (optional; HIGH, solange jemand da ist, etwas schneller als die seriellen Daten).
- Flache Seite des Moduls in den Raum, kein Metall davor.

Nicht für ESP8266: SoftwareSerial ist für 256000 Baud zu langsam.

**Home Assistant:** der Anwesenheits-Sensor (occupancy), *Bewegt* und *Ruhend*, *Entfernung bewegt* und
*Entfernung ruhend* in cm und zwei Einstellungen des Radars: *Haltezeit* (0–3600 s, wie lange
Anwesenheit nach der letzten Erkennung an bleibt) und *Max. Tor* (2–8, ein Tor = 0,75 m). Beides
speichert das Radar selbst; das Gerät liest es etwa 1,5 s nach dem Start. Der Befehl 0060 setzt Tor bewegt =
ruhend: abweichende Werte aus der HLK-App werden dabei angeglichen. Eine Haltezeit über 3600 s aus der HLK-App zeigt
Home Assistant als 3600.

**Im Code:** `io.RADAR.present()`, `io.RADAR.moving()`, `io.RADAR.still()`, `io.RADAR.movingCm()`,
`io.RADAR.stillCm()`, `io.RADAR.setHold(10)`, `io.RADAR.setMaxGate(4)`, `io.RADAR.ok()`.

Kommen 3 s lang keine Daten (TX/RX vertauscht, keine 5 V) oder bestätigt das Radar eine Einstellung
nicht, steht das einmal im Log.

Blöcke: *ha* wird beim Anlegen eingeschaltet.