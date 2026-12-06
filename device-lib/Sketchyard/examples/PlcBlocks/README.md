# PLC helpers: counter, hysteresis, debounce, blinker

Shows the helper blocks from `SketchyardPLC.h` on a small tank:

| Block | Here | Behaviour |
|---|---|---|
| `plc::HYST` | pump PUMP | on at LEVEL ≥ 80 %, off at ≤ 20 % – in between it stays as it was |
| `plc::DEBOUNCE` | float switch FLOAT | "overflow" only when the switch stays on for 3 s (and off just as long) – sloshing water is ignored |
| `plc::CTU` | piece sensor PART | counts every rising edge; Q = batch full (count ≥ batch size) |
| `SyKeep` | piece count | the count survives restart, OTA update and power loss |
| `plc::BLINK` | lamp LAMP | blinks 0.5 s/0.5 s while the batch is full, fast on overflow |

**Home Assistant:** pieces, batch size (setting, kept), button "Reset count", "Batch full", "Overflow"
(problem), level and pump.

**Pin table** (device → tab I/O): LEVEL (analog), FLOAT and PART (inputs to GND), PUMP and LAMP
(outputs, active LOW). The level is scaled to 0–100 % in `setup()`.

**Keep the count:** `SyKeep piecesKeep(pieces.CV, "pieces");` – the same rule as the pulse counter:
reset-proof RAM on every change, flash at most every 10 min (only if changed) and always before OTA
and restart. After a power loss at most the pieces of the last 10 min are missing. ESP32, ESP8266
and RP2040; up to 8 kept values per device (together with pulse counters). The key is the name in
flash: never change it.

Start values (thresholds, debounce time, batch size) are parameters in `src/config.h`.
