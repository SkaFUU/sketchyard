# Rollladen / Jalousie mit Laufzeit und Neigung

Ein Rollladen oder eine Jalousie in Home Assistant: **Auf, Ab, Stopp, Position (0–100 %)** und –
bei Jalousien – **Lamellen-Neigung**. Die Position wird über die Laufzeit berechnet, ein Sensor ist
nicht nötig.

**Hardware**
- Zwei Relais: `UP_PIN` (5, auf) und `DOWN_PIN` (4, ab). Standard **aktiv LOW** (zieht bei LOW an,
  wie die meisten fertigen Module); für aktiv HIGH Parameter `MOTOR_ACTIVE_HIGH = 1`. Beim Start
  erst Ruhepegel, dann Ausgang – kein Zucken. **Zusätzlich elektrisch verriegeln**
  (Richtungs-Relais als Wechsler), damit nie beide Wicklungen Strom bekommen – auch nicht bei einem
  Fehler in der Software.
- Optional zwei Taster gegen GND: `BUTTON_UP_PIN`, `BUTTON_DOWN_PIN`. Drücken fährt, nochmal
  drücken stoppt.

**Einstellen (Parameter in der Gerätedefinition)**
| Parameter | Bedeutung |
|---|---|
| `RUN_TIME_MS` | Zeit von ganz zu bis ganz auf – mit der Stoppuhr messen |
| `TILT_TIME_MS` | Zeit, bis die Lamellen von zu auf offen gedreht sind; `0` = Rollladen ohne Lamellen |
| `CHANGEOVER_MS` | Pause beim Richtungswechsel (Standard 500 ms) |

**So rechnet das Modul:** Wie bei echten Jalousien drehen beim Losfahren zuerst die Lamellen
(Wendezeit), danach bewegt sich der Behang. Nach dem Einschalten ist die Position unbekannt: Die
erste Fahrt geht bis ans Ende (bei einem Zwischenwert erst ganz zu, dann zum Ziel). An den Enden
fährt es 5 % länger – das gleicht kleine Abweichungen immer wieder aus.

**Sicherheit:** nie beide Relais gleichzeitig, Pause beim Richtungswechsel, Abschaltung spätestens
nach 130 % der Laufzeit. Das Gerät in Sketchyard als **geschützt** markieren.

Neigungswinkel in HA 2026.12: optional `cover.setTiltAngles(-90, 90)` – dann weiß HA, welche
Stellung „offen“ ist.
