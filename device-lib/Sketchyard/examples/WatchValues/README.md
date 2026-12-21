# Watch and change values live (SY_WATCH)

A pump waters in intervals. The sketch marks its variables with `SY_WATCH` – the app shows them live
like a watch table in a PLC tool. Run and pause time can be changed there while the device runs.

## Setup

1. Device → **I/O**: check the pins of the pump relay and the push button.
2. Settings → **MQTT for devices** must be set up; the block *logs* (on for new devices) carries the values.
3. Build and flash, then Workspace → **Log** at the bottom → **Watch**.

## In the sketch

```cpp
uint16_t runSeconds = 30;
SY_WATCH_RW(runSeconds, "RUN_S", 5, 300);   // writable from the app, 5…300
uint32_t runs = 0;
SY_WATCH(runs, "runs");                     // read only
```

| Name | Type | |
|---|---|---|
| RUN_S | number, 5…300 | pump on per run (s) |
| PAUSE_MIN | number, 1…1440 | pause between runs (min) |
| enabled | TRUE/FALSE | off = only the push button starts a run |
| runs, next in (min), pump, state | read only | |

## Changing a value

**Enable control** (warning, once per session) → enter the new value → **Write**. The device checks the
limits itself and answers; it logs every change (*Device live*). Changes are not saved: after a restart the
values from the sketch apply again.

More: documentation → *Watch variables*.