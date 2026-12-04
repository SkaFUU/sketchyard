# PLC helpers

Timers, edges and latches as in IEC 61131-3 – non-blocking, on every board, also without the other blocks. In `Sketchyard.h` already included; alone: `#include <SketchyardPLC.h>`. Namespace `plc::`.

Call every helper **once per `loop()` pass**. Times in milliseconds; the `millis()` overflow after 49 days is handled.

| Helper | Behaviour |
|---|---|
| `plc::TON` | on-delay: `Q` becomes true when `IN` has been true for `PT` without interruption. `ET` = elapsed time |
| `plc::TOF` | off-delay: `Q` follows `IN` to true at once and falls `PT` after `IN` went false |
| `plc::TP` | pulse: rising edge at `IN` → `Q` true for exactly `PT` (not retriggerable) |
| `plc::R_TRIG` | rising edge: `Q` true for one call when `CLK` goes false → true |
| `plc::F_TRIG` | falling edge: `Q` true for one call when `CLK` goes true → false |
| `plc::SR` | latch, set dominant: `Q1 = S1 or (Q1 and not R)` |
| `plc::RS` | latch, reset dominant: `Q1 = not R1 and (S or Q1)` |

## Example: pump with dry-run protection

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

With the [pin table](components.html), inputs already bring edges (`io.X.rose()`, `io.X.fell()`) and outputs bring interlock and run time limit – often no extra helper is needed. The example *Step sequence* (*+ Device → From example*) shows an irrigation as a step chain.
