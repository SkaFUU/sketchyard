# Persist variables

Variables that survive restart, power loss and OTA update – counters, operating hours, set values, a name. Write `Persist<…>` in front of the type, everything else works like a normal variable:

```cpp
Persist<uint32_t> runMinutes("op_minutes", 0);    // key, start value
Persist<float> setpoint("setpoint", 21.5f);
Persist<bool> holiday("holiday", false);
Persist<String> label("label", "Pump");

struct Cfg { int16_t offset; bool summer; };
Persist<Cfg> cfg("cfg", {0, false}, 2);             // 2 = version of the structure

void loop() {
  node.loop();
  if (io.BUTTON.clicked()) runMinutes++;
  if (setpoint > 25) setpoint = 25;
  cfg->offset = 3;                                  // change a field directly
}
```

Example **Operating hours counter** in the gallery shows it with Home Assistant.

## Types

Numbers, `bool`, `enum`, structures without pointers (up to 512 bytes) and `String` (up to 512 characters). Arrays go into a structure.

## Key

The first argument is the name in flash. Every variable needs its own key; keep it, otherwise the value starts again. If two variables get the same key, `node.begin()` logs an error: the second keeps its start value and is not saved, the first stays untouched. The same applies to `SyKeep` names – they must be unique in the sketch too.

## When is it saved?

- At start, `node.begin()` reads all values.
- Changes are saved **together, at most once per interval**: device panel → tab **Blocks** → *Persist variables*, default **60 s** (10 s to 24 h). For one variable: `runMinutes.setInterval(600);`
- **Always** before a planned restart (button, command), the safe-mode command and an OTA update. For restarts use `node.restart()`; `ESP.restart()`/`rp2040.reboot()` does not save.
- If nothing changes, nothing is written.

A power cut or crash loses at most the changes of the last interval.

## Flash wear

Flash memory can only be written a limited number of times (ESP32/ESP8266/RP2040: about 10 000 to 100 000 times per sector; the file system and NVS spread the writes). With the default of 60 s a value that changes all the time is written at most 1440 times a day.

- Do not count fast values directly (seconds, pulses): count in RAM and only add whole minutes or kWh to the persist variable – the example does this.
- `setInterval(0)` saves on every change. Use it only for values that rarely change.
- `runMinutes.writes()` tells how often a variable was written since the start.

## Safe against wrong values

Every value is stored with type tag, version, length and CRC-32. If it does not fit – other type, new version number, damaged – the **start value** applies, never half a value. `node.begin()` then logs a warning. Ask in the sketch where the value came from:

```cpp
if (cfg.from() == sy::PItem::From::Reset) node.log(SyLevel::Warn, "cfg reset");
```

`From::New` = never saved, `From::Flash` = read, `From::Reset` = did not fit. A different type (e.g. `int` → `float`, number → text, another structure) is detected; a renamed structure counts as a different type. If you change the fields of a structure and keep its name, increase its version (third argument): the old record is then ignored on purpose. After a change of the board package or compiler, structures and `enum` may fall back to the start value once (their type tag depends on the compiler); numbers, `bool` and text stay.

## Storage

| Board | Where |
|---|---|
| ESP32 | NVS (namespace `sy`) |
| ESP8266, RP2040/RP2350 | LittleFS, folder `/sy` |

ESP8266 and Pico need a file system area in the flash layout (*Flash size* with FS). If the area contains foreign data, Sketchyard does not format it – the values then stay in RAM only and the log says so. Erasing the flash (*erase flash*) deletes the values.

From 1.0 on this format is fixed: later versions keep reading stored values. The NVS namespace `sy`, all namespaces `sy_…` (WLAN, LoRa) and the folder `/sy` belong to the library – store your own sketch data under other names.
