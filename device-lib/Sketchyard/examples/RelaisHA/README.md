# Relais / Schalter in Home Assistant

Ein Relais erscheint in Home Assistant als Schalter. Ein Taster vor Ort schaltet um, HA sieht den
neuen Zustand sofort.

**Hardware**
- Relaismodul an `RELAIS_PIN` (5). Standard: **aktiv LOW** (zieht bei LOW an, wie die meisten
  fertigen Module). Zieht es bei HIGH an: Parameter `RELAIS_AKTIV_HIGH = 1`. Beim Start schreibt
  das Gerät erst den Ruhepegel, dann schaltet es den Pin auf Ausgang – kein Zucken.
- Optional Taster zwischen `TASTER_PIN` (4) und GND.

**Nach einem Neustart** holt das Gerät den letzten Zustand vom Broker (`setRestore(true)`).
Bis dahin – und ohne Netzwerk – gilt `RELAIS_START` (Standard aus).

**Achtung:** Was das Relais schaltet, muss einen Neustart und einen Ausfall des Netzwerks vertragen.
Für Pumpen, Heizungen, Motoren das Gerät in Sketchyard als *geschützt* markieren.

Bausteine: *ha* wird beim Anlegen eingeschaltet.
