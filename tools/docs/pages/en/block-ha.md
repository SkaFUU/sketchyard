# Block ha

Home Assistant entities from your sketch, over MQTT discovery. The entities sit on the same Home Assistant device as status and firmware.

Device panel → tab **Blocks** → tick **Home Assistant** → **Save**. Needs the broker (*Settings → Default credentials*) and the MQTT integration in Home Assistant.

## Two ways to get entities

1. **Pin table:** tick **HA** in a row – relays become switches, sensors become sensors, buttons become events. No code. See [Pin table](components.html).
2. **Your code:** declare an entity, set it up in `setup()`, report values in `loop()`:

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSensor level("level");       // key: a–z, 0–9, _ – part of the unique_id, never change it
HaSwitch pump("pump");

void setup() {
  node.begin();
  level.setName("Level");
  level.setUnit("%");
  level.setPrecision(0);
  pump.setName("Pump");
  pump.onCommand([](bool on, HaSwitch*) { digitalWrite(5, on); });  // reported back by itself
  pinMode(5, OUTPUT);
}

void loop() {
  node.loop();
  level.setValue(analogRead(A0) * 100 / 4095);  // only sent when it changes
}
```

All entity types and their calls: [Home Assistant entities](ha-entities.html). In the editor, type `ha` – the suggestions *HA: create …* and *HA: set up …* insert the lines.

## When entities appear

Discovery and commands start after the [OTA window](block-ota.html) (30 s after a start) and never in safe mode – callbacks are your code. After a reconnect the device sends discovery and all states again.

## Settings

| Setting | Meaning | Default |
|---|---|---|
| `device_id` | identifier of the Home Assistant device – keep the old one when you move from [ArduinoHA](migrate-arduinoha.html) | `sketchyard_<device>` |
| `prefix` | discovery prefix | `homeassistant` |

```yaml
sketchyard:
  ha:
    device_id: heatpump
```

## Names and IDs

- The **key** (`"level"`) is the stable part: unique_id = `<device_id>_<key>`. Home Assistant keeps name, area, automations and history as long as it stays.
- `setName("Level")` is only the display name – change it any time. Without `setName` Home Assistant shows the key.
- Entities of the pin table: key = row name in lower case (`PUMP` → `pump`), name = *Display name*. Sensors with several values get `_t`, `_h`, `_p` (temperature, humidity, pressure).
- Entity names created by the library itself (diagnostics, time) follow the device language (*Settings → Language*).

## Device info

With the block `ha` (device library 0.8.1 or newer) the device itself tells Home Assistant its name, manufacturer, model and versions; the app never overwrites them. Defaults: manufacturer *Sketchyard*, model = board, software version = `FW_VERSION`, hardware version = *Sketchyard library x.y*. Change them in `setup()`:

```cpp
node.haDevice().setManufacturer("Acme");
node.haDevice().setModel("Oven 3000");
node.haDevice().setHardwareVersion("Rev B");
```

## Sub-devices

One board, several devices in Home Assistant (e.g. two greenhouses): create an `HaDevice` and call `setDevice(...)` on the entities. See the example *Two greenhouses* (*+ Device → Advanced: project, template, protection → From example*).
