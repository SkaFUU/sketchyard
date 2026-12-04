# Grundgerüst (Profi-Struktur)

Ausgangspunkt für eigene Geräte. Aufbau wie in der Embedded-Praxis:

| Datei | Inhalt |
|---|---|
| `Skeleton.ino` | nur Module einbinden, in `setup()` starten, in `loop()` aufrufen |
| `src/config.h` | Pins, Zeiten, Startwerte (wie eine Symboltabelle) |
| `src/blinker.*` | Modul Blinker: LED im Takt, ohne `delay()` |
| `src/input.h` | Modul Input (Eingang): Taster entprellt mit `plc::TON`, Flanken mit `plc::R_TRIG`/`F_TRIG` |

**Hardware:** keine – die Board-LED blinkt. Optional ein Taster zwischen `BUTTON_PIN` (4) und GND;
Drücken und Loslassen erscheinen im Live-Log.

**Pins ändern:** in der Gerätedefinition unter *Parameter* (z. B. `BUTTON_PIN = 5`) oder direkt in
`src/config.h`.

**Eigenes Modul dazu:** im Editor *Neues Modul* – legt `src/<name>.h/.cpp` an und trägt es in die
Hauptdatei ein (mit Vorschau).
