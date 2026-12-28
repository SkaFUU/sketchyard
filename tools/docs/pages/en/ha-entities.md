# Home Assistant entities

With the block [ha](block-ha.html) every entity type of the MQTT discovery is one class. Pattern: declare it globally with a **key**, set it up in `setup()` after `node.begin()`, report values with `setState`/`setValue` – sent only when they change.

```cpp
HaNumber setpoint("setpoint");                      // global, key a–z 0–9 _
// setup():
setpoint.setName("Setpoint");
setpoint.setUnit("°C");
setpoint.setMin(5); setpoint.setMax(30); setpoint.setStep(0.5);
setpoint.setRestore(true);                            // last value from the broker after a restart
setpoint.onCommand([](float v, HaNumber*) { target = v; });
```

## Types

| Class | In Home Assistant | Report | Command from Home Assistant |
|---|---|---|---|
| `HaSensor` | sensor (number or text) | `setValue(21.5)`, `setValue("text")` | – |
| `HaBinarySensor` | binary sensor | `setState(true)` | – |
| `HaSwitch` | switch | `setState(on)` | `onCommand([](bool on, HaSwitch* s) {…})` |
| `HaButton` | button | – | `onCommand([](HaButton* b) {…})` |
| `HaNumber` | number (box or slider) | `setState(v)` | `onCommand([](float v, HaNumber* n) {…})` |
| `HaSelect` | select | `setState(index)` | `onCommand([](int8_t i, HaSelect* s) {…})` |
| `HaText` | text input | `setState("…")` | `onCommand([](const char* t, HaText* x) {…})` |
| `HaLight` | light (on/off, brightness, colour temperature, RGB) | `setState`, `setBrightness`, `setColorTemperature`, `setRGBColor` | `onStateCommand`, `onBrightnessCommand`, `onColorTemperatureCommand`, `onRGBColorCommand` |
| `HaCover` | cover (shutter, gate, roof), optional position and tilt | `setState(HaCover::Open…)`, `setPosition`, `setTilt` | `onCommand`, `onPositionCommand`, `onTiltCommand` |
| `HaFan` | fan, optional speed and oscillation | `setState`, `setSpeed`, `setOscillation` | `onStateCommand`, `onSpeedCommand`, `onOscillationCommand` |
| `HaClimate` | climate (thermostat, heat pump) | `setCurrentTemperature`, `setTargetTemperature`, `setMode("heat")`, `setAction("heating")` | `onTargetTemperatureCommand`, `onModeCommand`, `onFanModeCommand`, `onSwingModeCommand`, `onPowerCommand` |
| `HaLock` | lock | `setState(HaLock::Locked…)` | `onCommand([](HaLock::Command c, HaLock* l) {…})` |
| `HaScene` | scene | – | `onCommand([](HaScene* s) {…})` |
| `HaEvent` | event | `trigger("type")` | – |
| `HaButtonEvent` | event of a push button: pressed, double, held, released | `update(digitalRead(PIN) == LOW)` in every `loop()` | – |
| `HaDeviceTrigger` | device trigger for automations | `trigger()` | – |
| `HaTagScanner` | tag scanner (RFID/NFC) | `tag("id")` | – |

Constructor arguments where needed: `HaLight l("l", HaLight::Brightness | HaLight::Rgb)`, `HaCover c("c", true)` (with position), `HaFan f("f", HaFan::Speed)`, `HaLock k("k", true)` (can also *open*), `HaDeviceTrigger t("btn1_short", "button_short_press", "button_1")`.

## Common to all

| Call | Meaning |
|---|---|
| `setName("…")` | display name (string literal or text that lives on) |
| `setIcon("mdi:pump")` | icon |
| `setDeviceClass("temperature")` | device class of Home Assistant |
| `setEntityCategory(HaEntity::Diagnostic)` / `Config` | shown under diagnostics / configuration |
| `setEnabledByDefault(false)` | created disabled |
| `setAvailability(false)` | this entity unavailable (in addition to the device) |
| `setJsonAttributes("{…}")` | extra attributes |
| `setForceInterval(300)` | send again every 300 s even without a change |
| `setObjectId("…")` | suggestion for the entity ID |
| `setDevice(subDevice)` | belongs to a sub-device (`HaDevice`) |
| `removeFromHa()` | remove the entity from Home Assistant |

Sensors additionally: `setUnit`, `setStateClass("measurement" / "total_increasing")`, `setPrecision(1)`, `setExpireAfter(s)`.

## Commands and states

- A callback may report the new state itself (`sender->setState(x)`). If it does not, Sketchyard takes over the commanded value automatically – Home Assistant then shows what was commanded.
- `setCurrentState(x)` before the first connection is the **start value**. A real `setState(x)` always wins.
- `setRestore(true)` fetches the last reported value from the broker after a restart and calls the callback with it – for values Home Assistant owns (setpoints, modes). Do **not** use it for values the device itself knows (read from a heat pump, a meter …).
- `setOptimistic(true)`: Home Assistant shows the command immediately as the state, without feedback.

## Removing deleted entries {#cleanup}

If you delete a pin row or an entity in your code, the old entry would stay in Home Assistant. So after connecting, the device sends the app the list of its entities. After flashing, the app removes once whatever is no longer in the list. To do it by hand, use **⋯ → Remove orphaned entries**; it shows a preview.

Since 1.1 this also works for LoRa devices. Over radio it can take hours, depending on airtime; the app waits up to 24 h. From about 100 entities the list no longer fits the radio queue – then nothing is removed.

## Size
Discovery is streamed, not built in RAM. 70 entities take about 6 KB RAM and 20 KB flash on a Pico 2.

The example *All features* (*+ Device → Advanced: project, template, protection → From example*) has one entity of every type.
