# Text-LCD 16x2 (I2C)

Ein 1602-Display mit I2C-Rucksack (PCF8574, HW-061/FC-113). Der Sketch schreibt die Laufzeit in
Zeile 1; Zeile 2 zeigt die Außentemperatur aus Home Assistant oder einen Zähler. In Home Assistant
ist jede Zeile ein **Text** (Eintippen schreibt die Zeile) und die Beleuchtung ein **Schalter**.

**Pin-Tabelle** (Gerät → Reiter E/A) – beim Anlegen passend zum Board eingetragen:

| Name | Art | Pin (ESP32 / C3 / ESP8266 / Pico) | Einstellung |
|---|---|---|---|
| LCD | Text-LCD (I2C) | SDA 21 / 6 / 4 (D2) / 4, SCL 22 / 7 / 5 (D1) / 5 | Adresse 0x27, Größe 16x2 |

**Verdrahtung:** Der Rucksack braucht **5 V** (bei 3,3 V kaum Kontrast). Sein PCF8574 erwartet
dann mindestens 3,5 V als High – mehr, als ein ESP/Pico liefert. Darum SDA und SCL über einen
4-Kanal-Pegelwandler mit BSS138: LV an 3,3 V, HV an 5 V, GND gemeinsam; LV1/LV2 an SDA/SCL des
Boards, HV1/HV2 an SDA/SCL des Rucksacks. An Arduino Uno/Nano/Mega ist kein Wandler nötig.
**Kontrast:** das blaue Poti auf dem Rucksack drehen, bis die Zeichen sichtbar sind – bei einem
neuen Display ist anfangs oft nichts zu sehen.

Adresse: 0x27 (PCF8574T) oder 0x3F (PCF8574AT). Meldet das Log „no answer“, die andere probieren.
Bleibt das Display leer, obwohl es antwortet: Feld *Rucksack-Belegung* = alt (ältere
mjkdz-Rucksäcke).

**Zeile 2 aus Home Assistant:** im Reiter Bausteine *Werte aus Home Assistant* einschalten und eine
Entität (z. B. `sensor.outdoor_temperature`) mit dem Namen `outside` hinzufügen. Ohne den Baustein
zählt Zeile 2.

Das Display wird ohne Warten beschrieben: `print()` füllt nur einen Puffer, `node.loop()` schickt die
geänderten Zeichen (je Zeichen bei 100 kHz etwa 0,4 ms, ein Durchlauf bis ca. 2,9 ms). Jede Runde drucken flackert nicht. Umlaute,
`°` und `µ` werden umgesetzt (Feld *Zeichensatz (ROM)*).

Im Code: `io.LCD.print(0, "Temp %d", t)`, `io.LCD.print(1, 12, "%4d", n)`, `io.LCD.clear()`,
`io.LCD.backlight(false)`, `io.LCD.online()`.

Blöcke: *ha* wird beim Anlegen eingeschaltet.