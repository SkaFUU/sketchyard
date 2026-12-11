# Wetterstation mit BME280 und LCD

Ein BME280 (Temperatur, Feuchte, Luftdruck) und ein Text-LCD mit I2C-Rucksack (PCF8574,
HW-061/FC-113) teilen sich einen I2C-Bus. Das Display zeigt:

| Zeile | 16x2 | 20x4 |
|---|---|---|
| 1 | `21.4°C  45%` | gleich |
| 2 | `1013.2hPa +1.4` – Luftdruck und seine Änderung über 3 Stunden | gleich |
| 3 | – | `Dew point 9.1°C` (Taupunkt) |
| 4 | – | `Min 12.1 Max 23.4` seit Mitternacht, ohne gültige Uhr `Up 0d 03:12` (Laufzeit) |

Die Änderung über 3 Stunden erscheint 3 Stunden nach dem Start (vorher nur der Druck). Steigender
Druck heißt meist besseres Wetter, mehr als etwa 3 hPa Fall in 3 Stunden schlechteres. Antwortet
der BME280 nicht, zeigt das Display *Sensor missing* – nie alte Zahlen.

**Pin-Tabelle** (Gerät → Reiter E/A) – beim Anlegen passend zum Board eingetragen:

| Name | Art | Pin (ESP32 / C3 / ESP8266 / Pico) | Einstellung |
|---|---|---|---|
| WEATHER | BME280 | SDA 21 / 6 / 4 (D2) / 4, SCL 22 / 7 / 5 (D1) / 5 | Adresse 0x76 |
| LCD | Text-LCD (I2C) | gleiche SDA/SCL | Adresse 0x27, Größe 16x2 |

Für ein 2004-Display nur *Größe* auf 20x4 stellen. Meldet das Log „LCD 0x27: no answer“, hat der
Rucksack wohl die Adresse 0x3F (PCF8574AT) – dann die Adresse der Zeile LCD in der Pin-Tabelle
ändern. Welche Adressen antworten, zeigt der I2C-Scan im Log. BME280 auf 0x77: Adresse von WEATHER
ändern.

**Verdrahtung:** Der Knopf *Schaltplan* im Reiter E/A zeichnet den Plan für dein Board. Kurz: der
LCD-Rucksack an **5 V**, SDA und SCL über einen 4-Kanal-Pegelwandler mit BSS138 (LV an 3,3 V, HV an
5 V, GND gemeinsam; LV1/LV2 an SDA/SCL des Boards, HV1/HV2 an SDA/SCL des Rucksacks). Der BME280
bleibt auf der **3,3-V-Seite**: VCC an 3,3 V, SDA/SCL an dieselben Board-Pins wie LV1/LV2.
**Kontrast:** das blaue Poti am Rucksack drehen, bis die Zeichen sichtbar sind.

Ohne Pegelwandler (nur als Notlösung): Rucksack an 3,3 V und SDA/SCL direkt – geht oft, aber mit
schwachem Kontrast und außerhalb der Spezifikation des PCF8574.

**Home Assistant:** Temperatur, Feuchte und Luftdruck kommen aus der Pin-Tabelle; der Sketch fügt
*Dew point* (Taupunkt) und *Pressure trend 3 h* (hPa, > 0 = steigend) hinzu. Beide gehen jede Minute
raus und werden sofort *nicht verfügbar*, wenn der Sensor fehlt; der Trend auch in seinen ersten
3 Stunden. Die LCD-Zeilen sind Texte und die Beleuchtung ein Schalter, wie im Beispiel *Text-LCD 16x2*.

**Min/Max** braucht den Baustein *time* (beim Anlegen eingeschaltet) und eine gültige Uhr; um
Mitternacht beginnt es neu. Ohne Uhr zeigt Zeile 4 die Laufzeit.

Blöcke: *ha* und *time* werden beim Anlegen eingeschaltet.

ESP32-C3: Das Beispiel belegt etwa 86 % des Flash – für eigene Erweiterungen bleibt wenig Reserve.
