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
  (`src/schaltzeit.h`). Wer um 14:00 neu startet, bekommt die Fahrt von 6:30 nicht nachgeliefert.
- Sommer-/Winterzeit stellt der Baustein selbst um.
- HA-Schalter, Taster und der Schalter **Automatik** (aus = nur noch von Hand) gehen immer.

## Verriegelung

`ROLLO_AUF` und `ROLLO_AB` sind in der Pin-Tabelle gegeneinander verriegelt: Wird eine Richtung
eingeschaltet, geht die andere sofort aus, die neue folgt nach 500 ms Pause. Jede Richtung läuft
höchstens `LAUFZEIT_MS` (Sketch) bzw. 60 s (Pin-Tabelle, Notbremse), auch wenn sie in HA eingeschaltet
wurde.

## In Home Assistant

- *Rollladen auf*, *Rollladen ab*, *Außenlicht* (Schalter aus der Pin-Tabelle)
- *Automatik* (Schalter, Stand bleibt nach Neustart)
- *Sonnenzeiten heute* – „auf 07:12, ab 16:20“
- Diagnose: *Zeit gültig*, *Letzte Zeit-Synchronisation*
