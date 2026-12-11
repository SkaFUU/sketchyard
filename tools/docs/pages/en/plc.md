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
| `plc::CTU` | up counter: every rising edge at `CU` → `CV + 1`; `R` → `CV = 0`; `Q = CV >= PV` |
| `plc::CTD` | down counter: every rising edge at `CD` → `CV - 1`; `LD` → `CV = PV`; `Q = CV <= 0` |
| `plc::CTUD` | up/down counter: `CU`/`CD` as above, `R` (dominant) and `LD`; `QU = CV >= PV`, `QD = CV <= 0` |
| `plc::HYST` | two-point switch: `Q` on at `X >= ON`, off at `X <= OFF`; with `ON < OFF` the other way round (heating) |
| `plc::DEBOUNCE` | `Q` takes over `IN` only after `IN` kept the new value for `PT` (in both directions) |
| `plc::BLINK` | while `EN`: `Q` `PULSE` ms true, `PAUSE` ms false, starting with true; no drift |

Counters count `CV` as `int32_t` and stop at its limits. Call style: `c(cu, r, pv)` or short `c(cu)` with the stored `PV`; `HYST`: `h(x, on, off)`; `DEBOUNCE`: `d(in, ms)`; `BLINK`: `b(en, pulse, pause)`.

**Keep a count across restart, OTA and power loss** (ESP32, ESP8266, RP2040): `SyKeep keep(counter.CV, "name");` – reset-proof RAM on every change, flash at most every 10 min (third argument, minutes) if changed, and always before OTA and restart; the same rule as the pulse counter. Up to 8 kept values per device (`SyKeep` and pulse counters with keep together); with more, the others survive a crash only with their last flash save – `node.begin()` warns in the log. `keep.restoredFrom()`: 0 new, 1 RAM, 2 flash. The name is the key in flash – never change it. After a reset or another important change call `keep.save()`: it writes to flash right away – otherwise a power loss within the next 10 min brings back the old value.

**Input already on at start:** counters and `R_TRIG` start with "was off", so an input that is on at power-up counts as an edge – with `SyKeep` that is one piece too many after every restart. `R_TRIG`: set `edge.CLK = input;` in `setup()`. Counter: count only after the input was off once:

```ino
plc::CTU pieces;
SyKeep piecesKeep(pieces.CV, "pieces");

void loop() {
  node.loop();
  static bool armed = false;  // a part in front of the sensor at start is no new piece
  bool part = io.PART.isOn();
  if (!part) armed = true;
  pieces(armed && part);
}
```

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

With the [pin table](components.html), inputs already bring edges (`io.X.rose()`, `io.X.fell()`) and outputs bring interlock and run time limit – often no extra helper is needed. The example *Step sequence* (*+ Device → Advanced: project, template, protection → From example*) shows an irrigation as a step chain, the example *PLC helpers* a tank with counter, hysteresis, debounce and blinker.
