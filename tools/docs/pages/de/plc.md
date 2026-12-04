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

Mit der [Pin-Tabelle](components.html) bringen Eingänge die Flanken schon mit (`io.X.rose()`, `io.X.fell()`) und Ausgänge Verriegelung und Laufzeitbegrenzung – oft braucht es keinen eigenen Baustein. Das Beispiel *Schrittkette* (*+ Gerät → Aus Beispiel*) zeigt eine Bewässerung als Schrittkette.
