# Your code

A Sketchyard project is a normal Arduino sketch folder. You can open it in the Arduino IDE or PlatformIO, and any sketch can become a Sketchyard project. What Sketchyard adds is a device library (`Sketchyard.h`) and two generated files.

## The smallest sketch

```ino
#include "sketchyard_config.h"  // generated at every build: blocks, credentials, version, pin table
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();  // network, OTA window, safe mode, Home Assistant – then your own code
}

void loop() {
  node.loop();   // network, OTA, status, watchdog, inputs of the pin table – takes a few ms
}
```

`node.begin()` comes first in `setup()`, `node.loop()` first in `loop()`. Everything else is yours.

## The two generated files

| File | Content | When |
|---|---|---|
| `sketchyard_config.h` | `#define`s of the blocks (`SY_*`), WiFi and broker credentials from the secrets, `FW_VERSION`, your [parameters](#parameters) | at every build |
| `sketchyard_io.h` | constants and `io.NAME` objects of the [pin table](components.html) | at every build, included by `sketchyard_config.h` |

They are written into the build folder, not into your project, and contain your secrets – never copy them into the code. Outside Sketchyard (e.g. in the Arduino IDE) you set the few `#define`s yourself before `#include <Sketchyard.h>` – the library example *Basic* shows how.

## Rule number one: never wait in `loop()`

`loop()` runs again and again, typically every few milliseconds. Network, OTA, Home Assistant and the watchdog only work while it does. So:

- no `delay()` longer than a few milliseconds, no `while` loops that wait for something
- timing with `millis()` – or the [PLC helpers](plc.html) `plc::TON`, `plc::TOF`, `plc::TP`
- long work in small steps (a state machine / step sequence)

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
const uint8_t LED = 2;

void setup() {
  node.begin();
  pinMode(LED, OUTPUT);
}

void loop() {
  node.loop();
  static uint32_t last = 0;
  static bool on = false;
  if (millis() - last >= 1000) {  // every second, without blocking
    last = millis();
    on = !on;
    digitalWrite(LED, on);
  }
}
```

If the code hangs for longer than the watchdog time (8 s by default), the board restarts. After 3 failed starts in a row it stays in **safe mode**: your code does not run, network, status and OTA do – so you can flash a fix. See [ota](block-ota.html).

## Modules

The template puts the real work into modules under `src/` – one class per functional unit, like a function block in a PLC: `begin()` once, `update()` in every pass. **+ Module** above the file tree creates the `.h`/`.cpp` pair and shows the change to the `.ino` before writing it.

Modules use the node with `extern Sketchyard node;` and include `"../sketchyard_config.h"` (the template's `src/config.h` already does).

## Parameters {#parameters}

Values that differ per device (setpoints, times, pins of a hand-written module) go into device panel → tab **Parameters**. They become `#define`s in `sketchyard_config.h`; in `src/config.h` give each a default:

```cpp
#ifndef PUMP_RUN_S
#define PUMP_RUN_S 120
#endif
```

So one project can serve several devices with different values. Values from Home Assistant at run time are [entities](ha-entities.html) instead (`HaNumber`, `HaSelect` …).

## The node

| Call | What it does |
|---|---|
| `node.begin()` / `node.loop()` | see above |
| `node.log(SyLevel::Info, "Pump %s", on ? "on" : "off")` | printf-style message to Serial and – with the block [logs](block-logs.html) – to the app. Levels `Debug`, `Info`, `Warn`, `Error` |
| `SY_MARK("filling")` | remembers where the code is; after a watchdog reset the status shows it as the last position |
| `node.feed()` | feeds the watchdog when something takes long once (e.g. a slow sensor init in `setup()`) |
| `node.online()`, `node.ip()` | network up? IP address |
| `node.safeMode()`, `node.resetReason()` | for your own diagnostics |
| `node.restart()` | clean restart (does not count as a failed start) |
| `node.time()`, `node.timeValid()`, `node.sun()` | with the block [time](block-time.html) |
| `node.haDevice()` | the Home Assistant device (name, area, model …) – block [ha](block-ha.html) |

### Your own MQTT

With the blocks *status*, *logs* or *ha* the device is connected to the broker anyway. You can use the connection:

| Call | What it does |
|---|---|
| `node.subscribe("plc/setpoint")` | subscribe to a topic (string literal; kept after a reconnect; up to 12) |
| `node.onMessage([](const char* topic, const char* payload) { … })` | messages of these topics |
| `node.publishTo("my/topic", "42", retain)` | publish to any topic |
| `node.publish("value", "42")` | publish under `sketchyard/<device>/dev/value` |
| `node.onCommand([](const char* cmd) { … })` | own commands on `sketchyard/<device>/dev/cmd` |
| `node.onConnected([]() { … })` | after every (re)connect to the broker |
| `node.mqttConnected()` | broker reachable? |

**Broker gone:** your sketch keeps running, the device tries again on its own (first after 2 s, later every 60 s). On an ESP32 (device library 1.1.0 or newer) `loop()` does not stop during these attempts. On ESP8266, Pico and ESP32 devices with *deep sleep* each attempt can hold `loop()` for a few seconds – protection logic (limit switches, pump protection) then also belongs into `node.onMqttWait([]() { … })`, which runs while the device waits for the broker's answer. The TCP connect itself cannot be interrupted there.

## Libraries

Device panel → tab **Libraries**: libraries from the Arduino library manager, a ZIP file or a Git repository, each in a fixed version. The libraries a board package brings (WiFi, Ethernet, Wire, SPI …) are always there. Sensors of the pin table add their libraries themselves.

**Updates:** a library stays on its version until you change it. **Check for updates** (under the list) looks up the Arduino index and marks newer versions; **Update** sets the new version, it takes effect with the next build. Without network the check uses the local index.

**Without network:** once a device was built, the next builds need no network – the libraries stay in the data folder. A version that was never downloaded can not be built offline; the build then stops with “library … not downloaded”: build once with network, or go back to the version used before.

**Library or module?** A library is plain code for your own sketch. A [module](own-modules.html) is a building block of the pin table (rows, template, its own libraries in a fixed version) – use it when the part should appear in the pin table and in Home Assistant without code.

## Without the blocks

The device library also works without the blocks – e.g. on a board that has no Sketchyard network support, or with your own network code. Then call `io.begin()` in `setup()` and `io.loop()` at the start of `loop()` for the pin table. The [PLC helpers](plc.html) work on every board. An Arduino Mega with an Ethernet shield gets Home Assistant entities with `SketchyardHA.h`. AVR (Uno, Nano, Mega): only Home Assistant (`SketchyardHA.h`) and PLC helpers (`SketchyardPLC.h`); pin table (`io`), SyKeep and modules not – see [Switching from ArduinoHA](migrate-arduinoha.html#mega).
