# Werte live beobachten und ändern (SY_WATCH)

Eine Pumpe gießt im Intervall. Der Sketch markiert seine Variablen mit `SY_WATCH` – die App zeigt sie live
wie eine Beobachtungstabelle im SPS-Programm. Lauf- und Pausenzeit lassen sich dort im laufenden Betrieb ändern.

## Einrichten

1. Gerät → **I/O**: Pins von Pumpenrelais und Taster prüfen.
2. Einstellungen → **MQTT für Geräte** muss eingerichtet sein; der Baustein *logs* (bei neuen Geräten an) überträgt die Werte.
3. Bauen und flashen, dann Arbeitsbereich → **Log** unten → **Beobachten**.

## Im Sketch

```cpp
uint16_t runSeconds = 30;
SY_WATCH_RW(runSeconds, "RUN_S", 5, 300);   // aus der App schreibbar, 5…300
uint32_t runs = 0;
SY_WATCH(runs, "runs");                     // nur lesen
```

| Name | Typ | |
|---|---|---|
| RUN_S | Zahl, 5…300 | Pumpe ein je Lauf (s) |
| PAUSE_MIN | Zahl, 1…1440 | Pause zwischen den Läufen (min) |
| enabled | TRUE/FALSE | aus = nur der Taster startet |
| runs, next in (min), pump, state | nur lesen | |

## Wert ändern

**Steuern freigeben** (Warnung, einmal je Sitzung) → neuen Wert eingeben → **Schreiben**. Das Gerät prüft die
Grenzen selbst und antwortet; jede Änderung steht im Log (*Gerät live*). Änderungen werden nicht gespeichert:
nach einem Neustart gelten wieder die Werte aus dem Sketch.

Mehr: Dokumentation → *Variablen beobachten*.