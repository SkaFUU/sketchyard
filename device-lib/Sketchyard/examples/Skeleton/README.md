# Skeleton (professional structure)

Starting point for your own devices. Structured like in embedded practice:

| File | Content |
|---|---|
| `Skeleton.ino` | only include modules, start them in `setup()`, call them in `loop()` |
| `src/config.h` | pins, times, start values (like a symbol table) |
| `src/blinker.*` | module Blinker: LED at a fixed rate, without `delay()` |
| `src/input.h` | module Input: push button debounced with `plc::TON`, edges with `plc::R_TRIG`/`F_TRIG` |

**Hardware:** none – the board LED blinks. Optionally a push button between `BUTTON_PIN` (4) and
GND; pressing and releasing show up in the live log.

**Change pins:** in the device definition under *Parameters* (e.g. `BUTTON_PIN = 5`) or directly in
`src/config.h`.

**Add your own module:** in the editor *New module* – creates `src/<name>.h/.cpp` and adds it to
the main file (with preview).
