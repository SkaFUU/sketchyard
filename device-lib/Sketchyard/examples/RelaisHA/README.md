# Relais / Schalter in Home Assistant

Ein Relais erscheint in Home Assistant als Schalter. Ein Taster vor Ort schaltet um, HA sieht den
neuen Zustand sofort.

**Pin-Tabelle** (Gerät → Reiter E/A) – beim Anlegen passend zum Board eingetragen:

| Name | Art | Pin (ESP32 / C3 / ESP8266 / Pico) | Einstellung |
|---|---|---|---|
| RELAIS | Relais | 26 / 4 / 13 (D7) / 6 | aktiv LOW, nach dem Start: letzter Wert aus HA, in HA als Schalter |
| TASTER | Taster | 27 / 5 / 12 (D6) / 7 | gegen GND, interner Pull-up |

Andere Pins oder ein Relais, das bei HIGH anzieht: einfach in der Tabelle ändern – der Code bleibt.
Beim Start schreibt das Gerät erst den Ruhepegel, dann schaltet es den Pin auf Ausgang – kein Zucken.

**Nach einem Neustart** holt das Gerät den letzten Zustand vom Broker. Bis dahin – und ohne
Netzwerk – bleibt das Relais aus.

**Achtung:** Was das Relais schaltet, muss einen Neustart und einen Ausfall des Netzwerks vertragen.
Für Pumpen, Heizungen, Motoren das Gerät in Sketchyard als *geschützt* markieren und in der Tabelle
eine Laufzeitgrenze („höchstens an“) setzen.

Bausteine: *ha* wird beim Anlegen eingeschaltet.
