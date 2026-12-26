# Switching from ArduinoHA

The block [ha](block-ha.html) replaces [ArduinoHA](https://github.com/dawidchyrzynski/arduino-home-assistant) (home-assistant-integration). It is separate code under MIT – nothing is taken from ArduinoHA (AGPL-3.0). The names are close on purpose, so switching is mostly search and replace.

## Keep the entities in Home Assistant

Home Assistant recognises an entity by its `unique_id`. If it stays the same, Home Assistant keeps the entity with its name, area, automations and history. Three things have to match:

1. **Device identifier:** what was in `HADevice device("…")` or `device.setUniqueId(…)` → device panel → tab **Blocks** → *Home Assistant* → *HA device ID* (or `sketchyard: ha: { device_id: … }` in the device file).
2. **Entity keys:** the text in the constructor, e.g. `HASensor temp("outdoor")` → `HaSensor temp("outdoor")`.
3. **Form of the unique_id:** ArduinoHA uses **only the key** (`outdoor`) by default, with `device.enableExtendedUniqueIds()` it uses `device_outdoor`. Sketchyard uses the long form by default. If the old device had **no** `enableExtendedUniqueIds()`, add in `setup()`:

   ```cpp
   node.haDevice().setExtendedUniqueIds(false);
   ```

Discovery topic (`homeassistant/<type>/<id>/<key>/config`) and unique_id are then exactly as before, so the old discovery messages are overwritten, not duplicated. States and commands move from `aha/…` to `sketchyard/<device>/ha/…` – Home Assistant follows automatically.

## Side by side

| ArduinoHA | Sketchyard (`#include <Sketchyard.h>`, block `ha`) |
|---|---|
| `#include <ArduinoHA.h>` | not needed (block `ha` in the tab Blocks) |
| `HADevice device(mac, 6)` / `device.setName(…)` | `node.haDevice().setName(…)`; name and version otherwise come from the device definition |
| `HAMqtt mqtt(client, device)` / `mqtt.begin(ip, user, pw)` | not needed – broker from *Settings → Default credentials* |
| `mqtt.loop()` | `node.loop()` |
| `device.enableSharedAvailability()` / `enableLastWill()` | always on (last will of the device) |
| `device.enableExtendedUniqueIds()` | default; without: `node.haDevice().setExtendedUniqueIds(false)` |
| `HASensor s("x")` + `setValue("text")` | `HaSensor s("x")` + `setValue("text")` |
| `HASensorNumber s("x", HASensorNumber::PrecisionP1)` + `setValue(21.5)` | `HaSensor s("x")`, `s.setPrecision(1)`, `s.setValue(21.5)` |
| `HABinarySensor`, `HASwitch`, `HAButton`, `HALock`, `HAScene` | `HaBinarySensor`, `HaSwitch`, `HaButton`, `HaLock`, `HaScene` |
| `HANumber n("x", HANumber::PrecisionP1)`, callback `(HANumeric number, HANumber* sender)` | `HaNumber n("x")`, `n.setPrecision(1)`, callback `(float value, HaNumber* sender)` |
| `HASelect`, `setOptions("a;b;c")`, callback `(int8_t index, HASelect*)` | `HaSelect`, the same |
| `HALight l("x", HALight::BrightnessFeature \| HALight::RGBFeature)` | `HaLight l("x", HaLight::Brightness \| HaLight::Rgb)` |
| `HACover c("x", HACover::PositionFeature)` | `HaCover c("x", true)` |
| `HAFan f("x", HAFan::SpeedsFeature)` | `HaFan f("x", HaFan::Speed)` |
| `HAHVAC h("x", …)` with enum modes | `HaClimate h("x")`, modes as text: `setModes("off;heat;auto")`, `setMode("heat")` |
| `HADeviceTrigger t(HADeviceTrigger::ButtonShortPressType, "btn1")` | `HaDeviceTrigger t("btn1_short", "button_short_press", "btn1")` |
| `HATagScanner` + `tagScanned(id)` | `HaTagScanner` + `tag(id)` |
| – | `HaText` (text input), `HaEvent` (event entity), `HaButtonEvent` (push button events) |
| `setName`, `setIcon`, `setDeviceClass`, `setUnitOfMeasurement`, `setStateClass`, `setExpireAfter`, `setForceUpdate`, `setRetain`, `setOptimistic`, `setCurrentState`/`setCurrentValue`, `setState(x, force)` | the same |
| `setObjectId("x")` | the same (becomes `default_entity_id`) |
| `setJsonAttributes(…)` (some types) | `setJsonAttributes(…)` on all |
| `setAvailability(bool)` | the same (per entity, in addition to the device) |
| – | `setEntityCategory(HaEntity::Diagnostic/Config)`, `setEnabledByDefault(false)`, `setForceInterval(s)`, `setRestore(true)`, `setDevice(subDevice)` |
| `mqtt.subscribe("plc/…")` + `mqtt.onMessage(f)` | `node.subscribe("plc/…")` + `node.onMessage(f)` – `f(const char* topic, const char* payload)`, stays subscribed after a reconnect |
| `mqtt.publish("topic", "value", retain)` | `node.publishTo("topic", "value", retain)` |
| `mqtt.onConnected(f)` | `node.onConnected(f)` (after every connect, after discovery) |
| `mqtt.isConnected()` | `node.mqttConnected()` |
| fixed MAC `Ethernet.begin(mac)` | tab **Parameters**: `SY_ETH_MAC` = `"02:00:00:00:00:01"` (keeps the DHCP reservation) |

## Differences worth knowing

- **Callbacks:** as in ArduinoHA, a callback may report the new state itself (`sender->setState(x)`). If it does not, Sketchyard takes over the commanded value.
- **Timing:** discovery and commands start after `node.begin()` (after the OTA window) and never in safe mode.
- **Values after a restart:** `setRestore(true)` fetches the last reported value from the broker and calls the callback with it. `setCurrentState(x)` before is only the **start value**; a real `setState(x)` always wins. Do not use `setRestore` for values the device itself knows (e.g. parameters read from a heat pump) – the callback would write an old broker value back.
- **Sent only on change,** like ArduinoHA; `setForceInterval(300)` also sends every 5 minutes.

## Example

Before (ArduinoHA):

```cpp
#include <Ethernet.h>
#include <ArduinoHA.h>
byte mac[] = {…};
EthernetClient client;
HADevice device("heatpump");
HAMqtt mqtt(client, device);
HASensorNumber outdoor("outdoor", HASensorNumber::PrecisionP1);
HANumber setpoint("setpoint_hc1", HANumber::PrecisionP1);

void setup() {
  Ethernet.begin(mac);
  device.setName("Heat pump");
  outdoor.setName("Outdoor temperature");
  outdoor.setUnitOfMeasurement("°C");
  setpoint.setName("Setpoint HC1");
  setpoint.onCommand([](HANumeric n, HANumber* s) { writeSetpoint(n.toFloat()); s->setState(n); });
  mqtt.begin(BROKER, USER, PASS);
}
void loop() {
  Ethernet.maintain();
  mqtt.loop();
  outdoor.setValue(readOutdoor());
}
```

After (Sketchyard, blocks network/ota/status/logs/ha, *HA device ID* = `heatpump`):

```cpp
#include "sketchyard_config.h"
#include <Sketchyard.h>
Sketchyard node;
HaSensor outdoor("outdoor");
HaNumber setpoint("setpoint_hc1");

void setup() {
  node.begin();
  node.haDevice().setExtendedUniqueIds(false);  // old IDs without the device identifier
  outdoor.setName("Outdoor temperature");
  outdoor.setUnit("°C");
  outdoor.setPrecision(1);
  setpoint.setName("Setpoint HC1");
  setpoint.setPrecision(1);
  setpoint.onCommand([](float v, HaNumber*) { writeSetpoint(v); });  // value is reported afterwards
}
void loop() {
  node.loop();
  outdoor.setValue(readOutdoor());
}
```

## Without the other blocks (Arduino Mega + Ethernet) {#mega}

Boards without Sketchyard network support use `SketchyardHA.h` alone: entities like above, your own Ethernet code, flashing over USB.

```cpp
#include <Ethernet.h>
#include <SketchyardHA.h>
byte mac[] = {0x02, 0x00, 0x00, 0x00, 0x00, 0x01};
EthernetClient eth;
SketchyardHA ha(eth, "garden", "Garden");
HaCover roof("roof", true);
void setup() { Ethernet.begin(mac); roof.setName("Roof"); ha.begin(IPAddress(192, 0, 2, 10), "user", "password"); }
void loop()  { Ethernet.maintain(); ha.loop(); }
```

About 32 KB flash and 2.8 KB RAM (of 8 KB) on the Mega with 15 entities. The example *Mega + Ethernet* (*+ Device → Advanced: project, template, protection → From example*) is complete.
