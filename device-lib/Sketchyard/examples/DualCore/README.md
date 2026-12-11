# Two cores: measure with loop1

The second core samples an analog input 1000 times per second, the first core reports the average
of each second to Home Assistant every 10 s:

| Entity | Content |
|---|---|
| Level | average of the last second in % (0 … 3.3 V) |
| Samples per second | how many samples loop1 managed (diagnostics) |

**Boards:** ESP32 and ESP32-S3 (two cores), RP2040 and RP2350 (Pico, Pico 2). On the ESP32-C3 (one
core) the sketch runs too, loop1 then runs alternately with loop. ESP8266 and AVR have no loop1 –
the compiler reports `redefinition of 'void loop1()'`.

**Wiring:** potentiometer between 3.3 V and GND, wiper to `A0` (ESP32: GPIO 36, C3: GPIO 0, S3:
GPIO 1, Pico: GP26). Other pin: parameter `SENSOR_PIN`.

## Rules for loop1()

- **First line `if (!node.loop1()) return;`** – sign of life for the watchdog: if loop1 hangs for
  30 s (`SY_LOOP1_WDT_S`), the device restarts (reset reason `sy:loop1-haengt`). On RP2040/RP2350
  this works only with this call; without it the log says once
  `loop1 watchdog inactive: call node.loop1() in loop1()`. `false` means: not yet. RP2040/RP2350
  start the second core before `setup()`, also during the OTA window and in safe mode – there
  loop1 waits.
- **Hand values over with `SyShared<T>`** (one value or a struct, never half-written) or
  **`SyQueue<T, N>`** (several values or events in order, loop1 writes, loop reads).
- **HA values** (`setValue`, `setState`) may be set from loop1; they are sent by the next
  `node.loop()`. At most 16 text changes per loop pass – more are dropped and counted in the log.
  Better: measure in loop1, report from loop (like this sketch).
- **HA events** (`HaEvent`, `HaDeviceTrigger`, `HaTagScanner`) only from loop: from loop1 they are not sent
  (counted in the log). Pass them to loop with a `SyQueue`.
- **No WiFi, MQTT or Serial** from loop1. `node.log()` is fine – loop prints the line.
- **Outputs** from the pin table may be switched from loop1. With interlocking the request waits
  for the next `node.loop()`, "off" takes effect at once. In safe mode and before `node.begin()`
  has finished, requests from loop1 are dropped.
- **Safe mode** stops your `setup()`/`loop()`. On ESP32 loop1 does not start either; on
  RP2040/RP2350 the second core keeps running, but `node.loop1()` returns `false` and outputs/HA
  from loop1 are blocked. Code that writes pins directly must start with the `node.loop1()` line.
- **Stack** of the loop1 task on ESP32: 8 KB (`SY_LOOP1_STACK`).
