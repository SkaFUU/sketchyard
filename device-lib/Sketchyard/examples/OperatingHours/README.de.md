# Betriebsstunden-Zähler

Zählt, wie lange eine Maschine läuft und wie oft sie startet, und erinnert an die nächste Wartung.
Meldet an Home Assistant:

| Entität | Inhalt |
|---|---|
| Operating hours (Betriebsstunden) | Stunden, `total_increasing` |
| Starts | Anzahl Starts (steigende Flanke von RUNNING) |
| Service in (Wartung in) | Stunden bis zur nächsten Wartung (negativ = überfällig) |
| Service due (Wartung fällig) | Problem-Sensor, an, sobald die Wartung fällig ist |
| Service done (Wartung erledigt) | Taster: nächste Wartung in `SERVICE_EVERY_H` Stunden (Standard 250) |
| Machine running | Binärsensor aus der Pin-Tabelle |

**Pin-Tabelle** (Gerät → Reiter E/A): Zeile `RUNNING`, Art *Eingang*, Pin 25 (ESP32) / 3 (C3) /
14 = D5 (ESP8266) / 3 (Pico). Kontakt gegen GND, interner Pull-up.

## Persist-Variablen

Die Zähler sind normale Variablen mit `Persist<…>` davor:

```cpp
Persist<uint32_t> runMinutes("op_minutes", 0);
Persist<Service> service("op_service", {SERVICE_EVERY_H * 60UL, 0});
```

- Das erste Argument ist der **Schlüssel** im Flash. Nicht ändern, sonst beginnt der Wert neu.
- Beim Start liest `node.begin()` den gespeicherten Wert. Gibt es keinen oder passt er nicht
  (anderer Typ, beschädigt), gilt der Startwert; das Log zeigt, woher der Wert kam.
- Änderungen werden **gebündelt, höchstens einmal je Intervall** gesichert: Gerät → Bausteine →
  *Persist-Variablen*, Standard 60 s. Vor einem geplanten Neustart und vor einem OTA-Update wird
  immer gesichert. Ein Stromausfall verliert höchstens das letzte Intervall.
- Der Sketch zählt die Sekunden im RAM und addiert nur ganze Minuten zu `runMinutes`. So ändert
  sich der Wert höchstens einmal pro Minute – der Flash nutzt sich mit jedem Schreiben ab.

Mehr: Doku-Seite *Persist-Variablen*.
