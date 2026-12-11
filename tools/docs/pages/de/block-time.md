# Baustein time

Ortszeit per NTP, mit Sommer- und Winterzeit, dazu Sonnenauf- und -untergang für deinen Standort. Ohne Internet schickt die App die Zeit stattdessen jede Minute über MQTT.

Geräte-Panel → Reiter **Bausteine** → *Zeit*. Braucht den Baustein *network*.

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| *Zeitzone* | als Name, z. B. `Europe/Vienna` – Sommerzeit inklusive | die Zeitzone der App |
| NTP-Server | bis zu zwei | `pool.ntp.org` |
| *Breite*, Länge | für die Sonnenzeiten (optional) – **Standort von Home Assistant übernehmen** füllt sie aus | – |
| `ha` | Diagnose-Entitäten *Zeit gültig* und *Letzte Zeit-Synchronisation* (mit Baustein ha) | an |

## Im Code

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
const uint8_t LIGHT = 4;

void setup() {
  node.begin();
  pinMode(LIGHT, OUTPUT);
}

void loop() {
  node.loop();
  if (!node.timeValid()) return;  // never switch on an unset clock
  SyTime t = node.time();
  sy::SunTimes s = node.sun();    // minutes after midnight, -1 = unknown
  bool dark = s.set >= 0 && (t.dayMinute >= s.set + 15 || t.dayMinute < 6 * 60);
  digitalWrite(LIGHT, dark);
}
```

| Aufruf | Bedeutung |
|---|---|
| `node.timeValid()` | die Uhr wurde seit dem Start gestellt (NTP oder MQTT) – vor Schalten nach Uhrzeit prüfen |
| `node.time()` | `SyTime`: `year`, `month`, `day`, `hour`, `minute`, `second`, `weekday` (1 = Montag … 7 = Sonntag), `dayMinute` (0–1439), `epoch` (UTC), `utcOffset` (Minuten) |
| `node.sun()` | `rise`, `noon`, `set` heute in Minuten nach Mitternacht (Ortszeit); -1 ohne Koordinaten oder bei Polartag/-nacht |
| `node.timeSinceSync()` | Sekunden seit der letzten Synchronisation |
| `node.timeSource()` | `"ntp"`, `"mqtt"` oder `""` |

Das Beispiel *Zeitschaltuhr* (*+ Gerät → Erweitert: Projekt, Vorlage, Schutz → Aus Beispiel*) zeigt eine vollständige Rollladen- und Lichtsteuerung nach Sonnenzeiten.
