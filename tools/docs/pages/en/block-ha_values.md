# Block ha_values

States of existing Home Assistant entities on the device – outdoor temperature, electricity price, sun position, a helper value. Nothing to set up in Home Assistant: the app reads the states and sends them to the device over MQTT.

Device panel → tab **Blocks** → *Values from Home Assistant*. Needs the blocks *network* and *ha* and the device library 0.14.0 or newer. Not on AVR boards (Arduino Mega/Uno).

## Choosing values

1. Type into *Add value from Home Assistant* – the search finds entities by name or ID and shows the current state.
2. Click a hit: the row gets a **name in the sketch** (suggested from the entity ID, change it if you like) and the entity.
3. *Attribute*: empty = the state; or one attribute of the entity (e.g. `temperature` of a `weather` entity).
4. **Save**, then **Build** and **Flash** – the device learns the names with the firmware.

At most 16 values per device. Name: `a–z`, `0–9`, `_`, starts with a letter, up to 24 characters.

## In code

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaValue outside("outside");     // same name as in the block

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  if (outside.valid() && outside.toFloat() < 3.0) {
    // frost protection …
  }
}
```

`valid()` is false as long as no value has arrived or Home Assistant reports `unavailable`/`unknown`. Further calls: `toFloat()`, `isOn()` (for `on`/`off`, `home` …), `age()` (milliseconds since the last value), `onChange(…)`, the text itself with `c_str()`, `is("heat")`, `toInt()`.

The device keeps up to **64 bytes** per value. For longer texts set `#define SY_HA_VALUE_LEN 255` in the sketch before `#include <Sketchyard.h>`. A longer text is never cut: `tooLong()` is true and `valid()` false.

## What the device gets

- The value as **text**, as Home Assistant shows it (`21.5`, `on`, `home`). Lists and objects as JSON. A value longer than 255 bytes arrives as `unknown` – the device panel shows a warning.
- **Fast sensors** are sent at most every 5 s per value – always the latest value, nothing gets lost.
- **Home Assistant gone** for more than a minute: all values become `unavailable`. After the reconnect the current values come at once.
- After a restart of the device or of the app, the current values are there again right away (the broker keeps them).
- **Sleep** (block *sleep*): a value that arrives while the device sleeps is there at the next wake-up. After deep sleep `age()` counts from the reception after waking up (the memory is empty then).

## Access to Home Assistant

- **Home Assistant app:** automatic.
- **Docker:** *Settings → Home Assistant values for devices*: address of Home Assistant and a long-lived token as a secret – or the variables `SKETCHYARD_HA_URL` and `SKETCHYARD_HA_TOKEN`, see [Docker](docker.html#ha-values). Without access the block is greyed out.

The app only reads (states and their changes); it never changes anything in Home Assistant.

## Note: readable on the broker

The values are stored on the MQTT broker (retained, topic `sketchyard/<device>/in/<name>`) and every broker user can read them. Do not choose sensitive entities – alarm system, locks, presence of people.

## Settings

The block in the device file – the panel writes it for you:

```yaml
sketchyard:
  ha_values:
    outside: sensor.outdoor_temperature
    wind:
      entity: weather.home
      attribute: wind_speed
```
