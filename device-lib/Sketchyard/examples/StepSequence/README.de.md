# Schrittkette im SPS-Stil (Bewässerung)

Ablauf wie in der Ablaufsprache (SFC/GRAFCET), in C++:

```
Grundstellung ──Start──▶ Vorlauf ──3 s──▶ Kreis 1 ──Zeit 1──▶ Kreis 2 ──Zeit 2──▶ Druckabbau ──3 s──▶ Grundstellung
                 (Ventil 1)       (Pumpe + V1)        (Pumpe + V2)          (V2)
Stopp: aus jedem Schritt sofort in die Grundstellung
```

Im Code heißen die Schritte englisch: `Idle` (Grundstellung), `Prerun` (Vorlauf), `Circuit1/2`
(Kreis 1/2), `PressureRelief` (Druckabbau).

**Aufbau in `src/irrigation.cpp`**
1. **Transitionen** – ein `switch` über den aktiven Schritt; ist die Bedingung erfüllt, `next(...)`.
2. **Aktionen** – die Ausgänge hängen nur vom aktiven Schritt ab, an einer einzigen Stelle
   (`actions()`). Kein Setzen/Rücksetzen quer durch den Code.
3. **Schrittzeit** – ein `plc::TON`, der beim Betreten des Schritts neu startet.
4. **Start-Flanke** mit `plc::R_TRIG` – ein gehaltener Taster startet die Kette nicht nochmal.

**Home Assistant:** Knöpfe *Start*/*Stop*, Anzeige *Step* (Schritt) und *Step time remaining*
(Restzeit), Laufzeiten der Kreise in Minuten (unter *Konfiguration*, neustartfest). Laufzeit 0 =
Kreis 2 überspringen.

**Hardware:** Pumpe und Ventile über Relais – Standard **aktiv LOW** wie bei den meisten
Relaismodulen (`OUTPUT_ACTIVE_HIGH = 1` für aktiv HIGH); beim Start erst Ruhepegel, dann Ausgang.
Taster gegen GND. Pins in `src/config.h` bzw. als Parameter.

**Sicherheit:** Der Stopp-Taster ist ein Bedienelement, **kein Not-Aus**. Ein Not-Aus gehört in die
Hardware (Schütz), unabhängig von der Software.
