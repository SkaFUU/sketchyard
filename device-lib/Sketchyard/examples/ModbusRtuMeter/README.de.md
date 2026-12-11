# Energiezähler über Modbus RTU (RS485)

Liest zwei Werte eines Energiezählers am RS485-Bus und schickt sie an Home Assistant. Beide Zeilen
nutzen dieselben RX/TX-Pins und teilen sich einen RS485-Wandler: Sie fragen nacheinander, nie
gleichzeitig, und `loop()` wartet nie auf die Antwort. Nur das Senden der Anfrage hält kurz auf: am
ESP8266 (SoftwareSerial) und am Pico mit DE-Pin etwa 9 ms je Anfrage bei 9600 Baud, am ESP32 nicht.

**Pin-Tabelle** (Gerät → Reiter E/A) – wird beim Anlegen passend zum Board ausgefüllt:

| Name | Typ | Pin (ESP32 / C3 / ESP8266 / Pico) | Einstellung |
|---|---|---|---|
| LEISTUNG | Modbus RTU | RX 26 / 6 / 14 (D5) / 1, TX 25 / 7 / 12 (D6) / 0, DE 27 / 3 / 13 (D7) / 2 | input 12, f32, W |
| ENERGIE | Modbus RTU | gleiche Pins | input 342, f32, kWh, alle 10 s |

Baudrate 9600, Rahmen 8N1 und Unit-ID 1 sind die Vorgaben – wie im Zähler eingestellt eintragen.

**Verdrahtung:**

- Wandler *RO* → RX-Pin, *DI* → TX-Pin, *DE* und *RE* gebrückt → DE-Pin.
- Blaue MAX485-Module brauchen 5 V: dann RO über einen Spannungsteiler (1 kΩ von RO, 2 kΩ nach GND)
  an den RX-Pin. DI und DE vertragen 3,3 V direkt.
- *A* an A, *B* an B des Zählers (verdrillte Leitung). Lange Leitungen: 120 Ω zwischen A und B an
  beiden Enden.

**Home Assistant:** *Leistung* (W) und *Energie* (kWh). Sie werden erst nach 3 Fehlern hintereinander
*nicht verfügbar*; das Log sagt, warum (keine Antwort, CRC-Fehler, Ausnahme, Bus belegt/Störung).

**Im Code:** `io.LEISTUNG.value()`, `io.LEISTUNG.ok()`, `io.LEISTUNG.exception()`, `io.LEISTUNG.errors()`.

Bausteine: *ha* wird beim Anlegen eingeschaltet.