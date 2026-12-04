# Klima-Sensoren und Kellerlüftung

Die vier Sensor-Arten der Pin-Tabelle in einem Gerät. Jeder Fühler ist eine Zeile in der Tabelle
(Gerät → Reiter E/A) – Bibliotheken, Bus und HA-Entitäten erledigt Sketchyard. Im Code stehen nur
noch die Werte: `io.BASEMENT.humidity()`, `io.FLOW.temperature()`, `io.ROOM.pressure()` …

| Name | Sensor | Pin (ESP32 / C3 / ESP8266 / Pico) | in HA |
|---|---|---|---|
| FLOW (Vorlauf) | DS18B20, Fühler 0 | 4 / 3 / 14 (D5) / 2 | Temperatur |
| RETURN (Rücklauf) | DS18B20, Fühler 1 | wie FLOW | Temperatur |
| BASEMENT (Keller) | SHT3x, 0x44 | SDA 21 / 6 / 4 (D2) / 4, SCL 22 / 7 / 5 (D1) / 5 | Temperatur, Feuchte |
| ROOM (Raum) | BME280, 0x76 | selber Bus | Temperatur, Feuchte, Luftdruck |
| OUTDOOR (außen) | DHT22 | 27 / 10 / 12 (D6) / 3 | Temperatur, Feuchte |
| FAN (Lüfter) | Relais, aktiv LOW | 26 / 4 / 13 (D7) / 6 | Schalter |

**Anschluss**
- DS18B20: Daten mit 4,7 kΩ nach 3,3 V. Mehrere Fühler an einem Pin: „Fühler-Nummer“ 0, 1, … in
  der Reihenfolge der Bus-Suche – oder fest die ROM-Adresse eintragen (dann vertauscht ein
  Fühlerwechsel nichts).
- SHT3x und BME280 teilen sich SDA/SCL. Die meisten Platinen haben die Pull-ups schon.
- DHT22: Daten mit 10 kΩ nach 3,3 V (Module haben ihn meist), höchstens alle 2 s abfragbar.

**Fehlt ein Fühler**, zeigt HA ihn nach drei Fehlversuchen als *nicht verfügbar*; das Gerät fragt
alle paar Sekunden neu an und meldet ihn, sobald er wieder antwortet. Nichts blockiert die Schleife.

**Kellerlüftung:** Lüften trocknet den Keller nur, wenn draußen *absolut* weniger Wasser in der
Luft ist. Die Automatik rechnet darum aus Temperatur und relativer Feuchte die absolute Feuchte
(g/m³) und schaltet den Lüfter ein, wenn der Keller um `DIFF_ON` (1,5 g/m³) feuchter ist, und aus
unter `DIFF_OFF` (0,5). Bei Frost (unter `OUTDOOR_MIN_C`) und ohne Messwerte bleibt er aus. Mit dem
Schalter *Ventilation automatic* (Lüftungsautomatik) in HA aus → Lüfter nur von Hand.

Bausteine: *ha* wird beim Anlegen eingeschaltet; die Sensor-Bibliotheken trägt die Pin-Tabelle ein.
