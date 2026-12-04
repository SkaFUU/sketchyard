# Taster mit HA-Tastenereignissen

Zwei Taster erscheinen in Home Assistant als **Ereignis-Entitäten vom Typ Taste**. Damit gehen
die Auslöser von HA 2026.12 ohne Umwege:

| In der Automation | Was am Taster passiert |
|---|---|
| *Taste gedrückt* | einmal kurz – oder 2×/3×/4× kurz hintereinander (Anzahl wählbar) |
| *Taste gehalten* | länger als `LONG_MS` (500 ms) gedrückt; HA wiederholt im eingestellten Intervall |
| *Halten beendet* | nach dem Halten losgelassen |

**Hardware:** Taster zwischen `BUTTON1_PIN` (4) bzw. `BUTTON2_PIN` (5) und GND. Die Board-LED
leuchtet, solange ein Taster gedrückt ist.

**Taster 2** zählt keinen Mehrfachdruck (`setMaxPresses(1)`) – dann kommt *gedrückt* sofort beim
Loslassen, ohne auf einen zweiten Druck zu warten. Gut für Taster, die nur eine Sache tun.

**Wichtig:** Das Gerät schaltet selbst nichts – die Wirkung liegt in HA. Was auch ohne Netzwerk
gehen muss (z. B. Licht im Stiegenhaus), besser vor Ort schalten wie im Beispiel *Relais /
Schalter in Home Assistant*.

Ältere HA-Versionen zeigen die Ereignisse auch (Ereignis-Entität), nur ohne die neuen Auslöser.
