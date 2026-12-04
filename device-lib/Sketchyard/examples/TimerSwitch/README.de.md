# Zeitschaltuhr mit Sonnenzeiten

Rollladen und Außenlicht nach Uhrzeit und Sonnenstand – mit dem Baustein **Uhrzeit** (`time`).

| Was | Wann |
|---|---|
| Rollladen auf | Sonnenaufgang, werktags frühestens 6:30, Sa/So frühestens 8:00 |
| Rollladen ab | 15 min nach Sonnenuntergang |
| Außenlicht an | Sonnenuntergang |
| Außenlicht aus | 23:00 |

Die Zeiten stehen in `src/config.h`.

## Einrichten

1. Gerät → **Bausteine** → *Uhrzeit* einschalten: Zeitzone wählen (leer = wie die App) und für die
   Sonnenzeiten Breite/Länge eintragen (*Standort von Home Assistant übernehmen*). Ohne Koordinaten
   gelten die Ersatzzeiten aus `config.h`.
2. Gerät → **E/A**: Pins der beiden Rollladen-Relais, des Licht-Relais und des Tasters prüfen.

## Sicher auch ohne Uhrzeit

- Bis die Uhr gestellt ist (`node.timeValid()`), schaltet **nichts nach Zeit**. Das gilt nach dem Start
  ohne Netz und solange kein NTP-Server erreichbar ist (Ersatz: die Sketchyard-App sendet die Zeit über
  MQTT).
- Eine Schaltzeit löst nur in den **ersten 5 Minuten** danach aus und höchstens einmal am Tag
  (`src/switchtime.h`). Wer um 14:00 neu startet, bekommt die Fahrt von 6:30 nicht nachgeliefert.
- Sommer-/Winterzeit stellt der Baustein selbst um.
- HA-Schalter, Taster und der Schalter **Automatic** (aus = nur noch von Hand) gehen immer.

## Verriegelung

`SHUTTER_UP` und `SHUTTER_DOWN` sind in der Pin-Tabelle gegeneinander verriegelt: Wird eine
Richtung eingeschaltet, geht die andere sofort aus, die neue folgt nach 500 ms Pause. Jede Richtung
läuft höchstens `RUN_TIME_MS` (Sketch) bzw. 60 s (Pin-Tabelle, Notbremse), auch wenn sie in HA
eingeschaltet wurde.

## In Home Assistant

- *Shutter up*, *Shutter down*, *Outdoor light* (Schalter aus der Pin-Tabelle; Bezeichnung dort
  änderbar)
- *Automatic* (Schalter, Stand bleibt nach Neustart)
- *Sun times today* – „up 07:12, down 16:20“
- Diagnose: *Zeit gültig*, *Letzte Zeit-Synchronisation* (mit Gerätesprache Deutsch)
