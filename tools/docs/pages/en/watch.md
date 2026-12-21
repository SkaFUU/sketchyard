# Watch variables (SY_WATCH)

A live table of the variables in your sketch – like a watch table in a PLC tool. Variables marked as writable can be changed from the app while the device runs. New in library 0.21.

## In the sketch

```cpp
float level;                SY_WATCH(level, "Level");                 // read only
int setpoint = 50;          SY_WATCH_RW(setpoint, "Setpoint", 0, 100); // writable, 0…100
bool pumpOn;                SY_WATCH(pumpOn, "Pump");
char state[24] = "start";   SY_WATCH(state, "State");                // text, read only
```

- Only **global or `static`** variables (the address must stay valid).
- Types: `bool`, all integer types, `float`, `double`, `char[]` (text, read only, up to 32 characters shown).
- `SY_WATCH_RW(var, "Name", min, max)`: the **device** checks the limits and refuses everything outside them. For `bool` use `0, 1`.
- Names: up to 39 characters, each name once. At most 32 variables (`SY_WATCH_MAX`); more are reported in the log and not shown.
- In own modules (`src/*.cpp`): `#include "../sketchyard_config.h"` and `#include <SketchyardWatch.h>`.

**Never passwords, keys or tokens:** the values go over MQTT in plain text.

## Which devices

ESP32, ESP8266 and Pico W with WiFi or Ethernet, with one of the blocks *logs*, *status* or *ha* (they carry the MQTT connection). Not on LoRa devices (airtime) and not on AVR boards (Mega, Uno) – the build then stops with a clear message.

## In the app

Workspace → **Log** at the bottom → **Watch**.

- The device only sends while the table is open: the app asks for 60 s and renews every 30 s. After closing, the device stops by itself after at most 60 s.
- Changed values only, at most twice a second.
- The dot next to the name shows *live* when values arrived within the last 3 s.

## Changing a value

1. **Enable control** – a warning comes once per session (browser tab).
2. Numbers: enter the value → **Write** (comma or point). `bool`: **TRUE** / **FALSE**.
3. The device answers: *set* or *refused* (out of range, unknown, read only).

Every change appears in the device log: `Watch: Setpoint 50 -> 70 (by Anna)`. *By* is the name the app sends along (Home Assistant user, `admin` with password, `local` from the same computer) – the device does not check it.

**Changes are not saved.** After a restart the sketch starts with its own values again. Keep important settings in the sketch, in [persist](block-persist.html) or as [values from Home Assistant](block-ha_values.html).

## Who may write

| Setup | Writing |
|---|---|
| Home Assistant app | every HA user who can open Sketchyard; *by* = HA user name |
| Docker with password (default) | after signing in; *by* = `admin` |
| without password (`SKETCHYARD_AUTH` not `1`, e.g. started by hand) | only from the same computer (127.0.0.1) |
| AI interface (MCP) | never – `get_watch` only reads |

Switch writing off completely:

- **Home Assistant:** Settings → Apps → Sketchyard → **Configuration** → *watch_write* off, restart the app.
- **Docker:** `SKETCHYARD_WATCH_WRITE=0` in `docker-compose.yml`, then `docker compose up -d`.

Watching stays possible in both cases.

**Docker without password:** a reverse proxy on the same computer forwards everything from 127.0.0.1 – then anyone who reaches the proxy may write. Switch on the password or `SKETCHYARD_WATCH_WRITE=0`. With a normal port mapping (`6062:6062`) requests come from the Docker network (e.g. 172.17.0.1), so writing is off there.

## Example

*WatchValues* (Examples → Basics): a pump waters in intervals, run and pause time can be changed live.
