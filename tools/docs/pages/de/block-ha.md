# Baustein ha

Home-Assistant-Entitäten aus deinem Sketch, per MQTT-Discovery. Die Entitäten hängen am selben Home-Assistant-Gerät wie Status und Firmware.

Geräte-Panel → Reiter **Bausteine** → **Home Assistant** anhaken → **Speichern**. Braucht den Broker (*Einstellungen → MQTT für Geräte*) und die MQTT-Integration in Home Assistant.

## Zwei Wege zu Entitäten

1. **Pin-Tabelle:** in einer Zeile **HA** anhaken – Relais werden Schalter, Sensoren Sensoren, Taster Ereignisse. Ohne Code. Siehe [Pin-Tabelle](components.html).
2. **Dein Code:** Entität anlegen, in `setup()` einrichten, in `loop()` Werte melden:

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSensor level("level");       // key: a–z, 0–9, _ – part of the unique_id, never change it
HaSwitch pump("pump");

void setup() {
  node.begin();
  level.setName("Level");
  level.setUnit("%");
  level.setPrecision(0);
  pump.setName("Pump");
  pump.onCommand([](bool on, HaSwitch*) { digitalWrite(5, on); });  // reported back by itself
  pinMode(5, OUTPUT);
}

void loop() {
  node.loop();
  level.setValue(analogRead(A0) * 100 / 4095);  // only sent when it changes
}
```

Alle Entitäts-Arten und ihre Aufrufe: [Home-Assistant-Entitäten](ha-entities.html). Im Editor `ha` tippen – die Vorschläge *HA: … anlegen* und *HA: … einrichten* fügen die Zeilen ein.

## Wann Entitäten erscheinen

Discovery und Befehle starten nach dem [OTA-Fenster](block-ota.html) (30 s nach dem Start) und nie im Safe-Mode – Callbacks sind dein Code. Nach einer Neuverbindung schickt das Gerät Discovery und alle Zustände neu.

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| `device_id` | Kennung des Home-Assistant-Geräts – beim Umzug von [ArduinoHA](migrate-arduinoha.html) die alte behalten (*Kennung des HA-Geräts*) | `sketchyard_<gerät>` |
| `prefix` | Discovery-Prefix | `homeassistant` |

```yaml
sketchyard:
  ha:
    device_id: heatpump
```

## Namen und IDs

- Der **Schlüssel** (`"level"`) ist der feste Teil: unique_id = `<device_id>_<schlüssel>`. Home Assistant behält Name, Bereich, Automationen und Verlauf, solange er gleich bleibt.
- `setName("Level")` ist nur der Anzeigename – jederzeit änderbar. Ohne `setName` zeigt Home Assistant den Schlüssel.
- Entitäten der Pin-Tabelle: Schlüssel = Zeilenname klein (`PUMPE` → `pumpe`), Name = *Anzeigename*. Sensoren mit mehreren Werten bekommen `_t`, `_h`, `_p` (Temperatur, Feuchte, Luftdruck).
- Entitätsnamen, die die Bibliothek selbst anlegt (Diagnose, Zeit), folgen der Gerätesprache (*Einstellungen → Sprache*).

## Geräteinfo

Mit dem Baustein `ha` (Geräte-Bibliothek ab 0.8.1) meldet das Gerät Home Assistant selbst Name, Hersteller, Modell und Versionen; die App überschreibt sie nie. Standard: Hersteller *Sketchyard*, Modell = Board, Software-Version = `FW_VERSION`, Hardware-Version = *Sketchyard library x.y*. Ändern in `setup()`:

```cpp
node.haDevice().setManufacturer("Acme");
node.haDevice().setModel("Ofen 3000");
node.haDevice().setHardwareVersion("Rev B");
```

## Unter-Geräte

Ein Board, mehrere Geräte in Home Assistant (z. B. zwei Gewächshäuser): ein `HaDevice` anlegen und an den Entitäten `setDevice(...)` aufrufen. Siehe das Beispiel *Zwei Gewächshäuser* (*+ Gerät → Erweitert: Projekt, Vorlage, Schutz → Aus Beispiel*).
