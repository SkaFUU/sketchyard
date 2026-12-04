# Zwei Gewächshäuser (Unter-Geräte in HA)

Ein Board steuert zwei Gewächshäuser. In Home Assistant erscheinen sie als **zwei eigene Geräte**
„Greenhouse north“ und „Greenhouse south“, jeweils mit *Temperature*, *Window* (Fenster, Schalter)
und *Ventilate from* (Lüften ab, Sollwert). Das Board selbst ist das Hauptgerät; HA zeigt bei den
Häusern „verbunden über …“ (`via_device`). So lassen sich die Häuser getrennt Bereichen zuordnen
und in Dashboards verwenden. Die Namen stehen im Code und in der Pin-Tabelle (Bezeichnung) und
lassen sich dort auf Deutsch ändern.

**Pin-Tabelle** (Gerät → Reiter E/A):

| Name | Art | Pin (ESP32 / C3 / ESP8266 / Pico) |
|---|---|---|
| NORTH_TEMP | DS18B20, Fühler 0 | 4 / 3 / 14 (D5) / 2 |
| SOUTH_TEMP | DS18B20, Fühler 1 | selber Pin |
| NORTH_WINDOW | Relais, aktiv LOW | 26 / 4 / 13 (D7) / 6 |
| SOUTH_WINDOW | Relais, aktiv LOW | 25 / 5 / 12 (D6) / 7 |

Welcher Fühler „0“ und welcher „1“ ist, bestimmt die Bus-Suche. Vertauscht? In der Tabelle die
Nummern tauschen – oder besser die ROM-Adresse eintragen (`io.NORTH_TEMP.romText(buf, sizeof(buf))`
liefert sie, z. B. für eine Log-Zeile).

**Im Code:** Die HA-Entitäten der Tabelle heißen `io.ha.<name klein>`, z. B. `io.ha.north_temp`.
Mit `setDevice(subDevice)` wandern sie zum Unter-Gerät. Die Kennung des Unter-Geräts wird aus der
des Hauptgeräts gebildet – so bleiben mehrere Boards mit diesem Beispiel in HA getrennt.

**Regelung:** Fenster auf ab *Ventilate from* + 1 K, zu unter *Ventilate from* − 1 K (`HYSTERESIS`
2 K). Von Hand in HA geschaltet bleibt es so, bis die Temperatur die nächste Schwelle kreuzt. Ohne
Messwert geht das Fenster zu.

**Fensterantriebe** mit Auf/Zu-Motor brauchen zwei Relais mit Verriegelung (Tabelle: „Verriegelt
mit“) – siehe Beispiel *Rollladen*. Hier ist es ein Antrieb mit Federrückstellung (Strom = auf).

Bausteine: *ha* wird beim Anlegen eingeschaltet.
