# Baustein ha_values

Zustände vorhandener Home-Assistant-Entitäten am Gerät – Außentemperatur, Strompreis, Sonnenstand, ein Helfer-Wert. In Home Assistant ist nichts einzurichten: die App liest die Zustände und schickt sie über MQTT ans Gerät.

Geräte-Panel → Reiter **Bausteine** → *Werte aus Home Assistant*. Braucht die Bausteine *network* und *ha* und die Geräte-Bibliothek 0.14.0 oder neuer. Nicht auf AVR-Boards (Arduino Mega/Uno).

## Werte wählen

1. In *Wert aus Home Assistant hinzufügen* tippen – die Suche findet Entitäten nach Name oder ID und zeigt den aktuellen Zustand.
2. Treffer anklicken: die Zeile bekommt einen **Namen im Sketch** (aus der Entitäts-ID vorgeschlagen, gern ändern) und die Entität.
3. *Attribut*: leer = der Zustand; oder ein Attribut der Entität (z. B. `temperature` einer `weather`-Entität).
4. **Speichern**, dann **Bauen** und **Flashen** – die Namen lernt das Gerät mit der Firmware.

Höchstens 16 Werte je Gerät. Name: `a–z`, `0–9`, `_`, beginnt mit einem Buchstaben, bis 24 Zeichen.

## Im Code

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaValue aussen("aussen");       // derselbe Name wie im Baustein

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  if (aussen.valid() && aussen.toFloat() < 3.0) {
    // Frostschutz …
  }
}
```

`valid()` ist falsch, solange kein Wert da ist oder Home Assistant `unavailable`/`unknown` meldet. Weitere Aufrufe: `toFloat()`, `isOn()` (für `on`/`off`, `home` …), `age()` (Millisekunden seit dem letzten Wert), `onChange(…)`, der Text selbst mit `c_str()`, `is("heat")`, `toInt()`.

Das Gerät hält je Wert bis zu **64 Byte**. Für längere Texte im Sketch vor `#include <Sketchyard.h>` `#define SY_HA_VALUE_LEN 255` setzen. Ein längerer Text wird nie abgeschnitten: `tooLong()` ist wahr und `valid()` falsch.

## Was das Gerät bekommt

- Den Wert als **Text**, so wie Home Assistant ihn zeigt (`21.5`, `on`, `home`). Listen und Objekte als JSON. Ein Wert über 255 Byte kommt als `unknown` an – das Geräte-Panel warnt dann.
- **Schnelle Sensoren** werden je Wert höchstens alle 5 s gesendet – immer der neueste Wert, nichts geht verloren.
- **Home Assistant weg** für mehr als eine Minute: alle Werte werden `unavailable`. Nach dem Wiederverbinden kommen die aktuellen Werte sofort.
- Nach einem Neustart des Geräts oder der App sind die aktuellen Werte gleich wieder da (der Broker hält sie).
- **Schlaf** (Baustein *sleep*): Ein Wert, der während des Schlafs ankommt, ist beim nächsten Aufwachen da. `age()` zählt nach dem Tiefschlaf ab dem Empfang nach dem Aufwachen (der Speicher ist dann leer).

## Zugang zu Home Assistant

- **Home-Assistant-App:** automatisch.
- **Docker:** *Einstellungen → Home-Assistant-Werte für Geräte*: Adresse von Home Assistant und ein langlebiger Token als Secret – oder die Variablen `SKETCHYARD_HA_URL` und `SKETCHYARD_HA_TOKEN`, siehe [Docker](docker.html#ha-values). Ohne Zugang ist der Baustein ausgegraut.

Die App liest nur (Zustände und deren Änderungen); sie ändert nie etwas in Home Assistant.

## Achtung: am Broker lesbar

Die Werte liegen gehalten (retained, Topic `sketchyard/<gerät>/in/<name>`) am MQTT-Broker und jeder Broker-Benutzer kann sie lesen. Keine heiklen Entitäten wählen – Alarmanlage, Schlösser, Anwesenheit von Personen.

## Einstellungen

Der Baustein in der Gerätedatei – das Panel schreibt ihn für dich:

```yaml
sketchyard:
  ha_values:
    aussen: sensor.aussentemperatur
    wind:
      entity: weather.home
      attribute: wind_speed
```
