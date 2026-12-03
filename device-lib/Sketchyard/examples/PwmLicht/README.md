# Dimmbares Licht (PWM) mit Taster

Ein LED-Streifen hängt über einen MOSFET am PWM-Pin. In Home Assistant ist er ein **Licht mit
Helligkeit**; vor Ort bedient man ihn mit einem Taster:

| Taster | Wirkung |
|---|---|
| kurz | an/aus – „an“ mit der zuletzt eingestellten Helligkeit |
| doppelt | volle Helligkeit |
| halten | heller bzw. dunkler, beim nächsten Halten andersherum (aus → von 5 % hoch) |

**Pin-Tabelle** (Gerät → Reiter E/A):

| Name | Art | Pin (ESP32 / C3 / ESP8266 / Pico) | Einstellung |
|---|---|---|---|
| LICHT | PWM | 25 / 4 / 13 (D7) / 6 | aktiv HIGH, 1000 Hz, nach dem Start: letzter Wert aus HA, in HA als Licht |
| TASTER | Taster | 26 / 5 / 12 (D6) / 7 | gegen GND, interner Pull-up |

**Anschluss:** Logic-Level-MOSFET (schaltet schon mit 3,3 V am Gate voll durch, z. B. IRLZ44N, oder
ein fertiges MOSFET-Modul). Gate über 100 Ω an den Pin, 10 kΩ vom Gate nach GND – dann bleibt der
Streifen auch beim Booten dunkel. GND von Netzteil und Board verbinden.

**Frequenz:** 1000 Hz flimmert nicht sichtbar. Wer im Handyvideo Streifen sieht, stellt in der
Tabelle höher (ESP32 bis 20 kHz).

Dimm-Schritte als Parameter: `SCHRITT_PCT`, `SCHRITT_MS`, `MIN_PCT`.

Bausteine: *ha* wird beim Anlegen eingeschaltet.
