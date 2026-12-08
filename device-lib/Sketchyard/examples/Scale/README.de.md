# Waage mit HX711

Ein HX711-Modul liest eine Wägezelle (24 Bit). Das Gewicht geht an Home Assistant; dort gibt es
auch die Taster **Tara** und **Kalibrieren** und den **Kalibrierfaktor** als Zahl.

**Pin-Tabelle** (Gerät → Reiter E/A) – beim Anlegen passend zum Board eingetragen:

| Name | Art | Pin (ESP32 / C3 / ESP8266 / Pico) | Einstellung |
|---|---|---|---|
| SCALE | HX711 | DOUT 32 / 4 / 12 (D6) / 2, SCK 33 / 5 / 14 (D5) / 3 | Kalibriergewicht 500, Einheit g |

**Verdrahtung:** VCC des Moduls (und VDD, falls die Platine beide hat) an **3,3 V**, GND an GND,
DT/DOUT und SCK an die Pins oben. Wägezelle: rot E+, schwarz E−, weiß A−, grün A+ (Farben
schwanken – wird das Gewicht beim Belasten negativ, A+ und A− tauschen oder lassen: ein negativer
Faktor geht auch).

**Kalibrieren:** leere Waage → *Tara*. Das Kalibriergewicht (500 g, in der Pin-Tabelle eingestellt)
auflegen → *Kalibrieren*. Tara und Faktor werden im Gerät gespeichert und überleben Neustart und
Update. Den Faktor kann man auch in HA eintippen (Rohwert je Einheit).

Das Gerät liest, ohne zu warten: `node.loop()` schaut nur, ob ein Wert fertig ist (10 pro Sekunde),
und taktet ihn dann in wenigen Mikrosekunden heraus. Gemittelt wird über 10 Werte (*Mittel über* in
der Pin-Tabelle). Sendet der HX711 nicht mehr oder steht der Wert am Anschlag (Wägezelle falsch
angeschlossen oder überlastet), steht das einmal im Log.

Im Code: `io.SCALE.weight()`, `io.SCALE.raw()`, `io.SCALE.ok()`, `io.SCALE.tare()`,
`io.SCALE.calibrate(500)`.

Blöcke: *ha* wird beim Anlegen eingeschaltet.