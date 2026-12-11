# SPS-Bausteine

Zeitglieder, Flanken und Speicher wie in IEC 61131-3 – nicht blockierend, auf jedem Board, auch ohne die übrigen Bausteine. In `Sketchyard.h` schon enthalten; einzeln: `#include <SketchyardPLC.h>`. Namensraum `plc::`.

Jeden Baustein **einmal pro `loop()`-Durchlauf** aufrufen. Zeiten in Millisekunden; der `millis()`-Überlauf nach 49 Tagen ist berücksichtigt.

| Baustein | Verhalten |
|---|---|
| `plc::TON` | Einschaltverzögerung: `Q` wird true, wenn `IN` ununterbrochen `PT` lang true war. `ET` = abgelaufene Zeit |
| `plc::TOF` | Ausschaltverzögerung: `Q` folgt `IN` sofort auf true und fällt erst `PT` nach dem Abschalten von `IN` |
| `plc::TP` | Impuls: steigende Flanke an `IN` → `Q` genau `PT` lang true (nicht nachtriggerbar) |
| `plc::R_TRIG` | steigende Flanke: `Q` einen Aufruf lang true, wenn `CLK` von false auf true wechselt |
| `plc::F_TRIG` | fallende Flanke: `Q` einen Aufruf lang true, wenn `CLK` von true auf false wechselt |
| `plc::SR` | Speicher, Setzen dominant: `Q1 = S1 oder (Q1 und nicht R)` |
| `plc::RS` | Speicher, Rücksetzen dominant: `Q1 = nicht R1 und (S oder Q1)` |
| `plc::CTU` | Vorwärtszähler: jede steigende Flanke an `CU` → `CV + 1`; `R` → `CV = 0`; `Q = CV >= PV` |
| `plc::CTD` | Rückwärtszähler: jede steigende Flanke an `CD` → `CV - 1`; `LD` → `CV = PV`; `Q = CV <= 0` |
| `plc::CTUD` | Auf-/Abwärtszähler: `CU`/`CD` wie oben, `R` (dominant) und `LD`; `QU = CV >= PV`, `QD = CV <= 0` |
| `plc::HYST` | Zweipunktschalter: `Q` ein bei `X >= ON`, aus bei `X <= OFF`; mit `ON < OFF` umgekehrt (Heizung) |
| `plc::DEBOUNCE` | `Q` übernimmt `IN` erst, wenn `IN` den neuen Wert `PT` lang gehalten hat (in beide Richtungen) |
| `plc::BLINK` | solange `EN`: `Q` `PULSE` ms true, `PAUSE` ms false, beginnend mit true; ohne Drift |

Zähler zählen `CV` als `int32_t` und bleiben an dessen Grenzen stehen. Aufruf: `c(cu, r, pv)` oder kurz `c(cu)` mit dem gespeicherten `PV`; `HYST`: `h(x, ein, aus)`; `DEBOUNCE`: `d(in, ms)`; `BLINK`: `b(en, puls, pause)`.

**Zählerstand über Neustart, OTA und Stromausfall halten** (ESP32, ESP8266, RP2040): `SyKeep keep(zaehler.CV, "name");` – Reset-fester RAM bei jeder Änderung, Flash höchstens alle 10 min (drittes Argument, Minuten) bei Änderung und immer vor OTA und Neustart; dieselbe Regel wie beim Impulszähler. Bis zu 8 gehaltene Werte je Gerät (`SyKeep` und Impulszähler mit „behalten“ zusammen); bei mehr überstehen die übrigen einen Absturz nur mit ihrer letzten Flash-Sicherung – `node.begin()` warnt im Log. `keep.restoredFrom()`: 0 neu, 1 RAM, 2 Flash. Der Name ist der Schlüssel im Flash – nie ändern. Nach einem Rücksetzen oder einer anderen wichtigen Änderung `keep.save()` aufrufen: Das schreibt sofort in den Flash – sonst bringt ein Stromausfall in den nächsten 10 min den alten Wert zurück.

**Eingang beim Start schon ein:** Zähler und `R_TRIG` beginnen mit „war aus“, ein Eingang, der beim Einschalten schon ein ist, zählt also als Flanke – mit `SyKeep` ist das nach jedem Neustart ein Stück zu viel. `R_TRIG`: in `setup()` `flanke.CLK = eingang;` setzen. Zähler: erst zählen, wenn der Eingang einmal aus war:

```ino
plc::CTU pieces;
SyKeep piecesKeep(pieces.CV, "pieces");

void loop() {
  node.loop();
  static bool armed = false;  // ein Teil vor dem Sensor beim Start ist kein neues Stück
  bool part = io.PART.isOn();
  if (!part) armed = true;
  pieces(armed && part);
}
```

## Beispiel: Pumpe mit Trockenlaufschutz

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
const uint8_t REQUEST = 5, FLOW = 6, PUMP = 4;
plc::TON noFlow;    // flow missing for 10 s → fault
plc::SR fault;      // stays until acknowledged
plc::R_TRIG ackEdge, faultEdge;

void setup() {
  node.begin();
  pinMode(REQUEST, INPUT_PULLUP);
  pinMode(FLOW, INPUT_PULLUP);
  pinMode(PUMP, OUTPUT);
}

void loop() {
  node.loop();
  bool request = digitalRead(REQUEST) == LOW;
  bool flow = digitalRead(FLOW) == LOW;
  static bool pump = false;
  bool ack = ackEdge(!request);                       // releasing the request acknowledges
  fault(noFlow(pump && !flow, 10000), ack);
  pump = request && !fault.Q1;
  digitalWrite(PUMP, pump);
  if (faultEdge(fault.Q1)) node.log(SyLevel::Error, "Pump: no flow – release the request to acknowledge");
}
```

Mit der [Pin-Tabelle](components.html) bringen Eingänge die Flanken schon mit (`io.X.rose()`, `io.X.fell()`) und Ausgänge Verriegelung und Laufzeitbegrenzung – oft braucht es keinen eigenen Baustein. Das Beispiel *Schrittkette* (*+ Gerät → Erweitert: Projekt, Vorlage, Schutz → Aus Beispiel*) zeigt eine Bewässerung als Schrittkette, das Beispiel *SPS-Helfer* einen Behälter mit Zähler, Hysterese, Entprellen und Blinker.
