# Block status

The device reports what it is doing – in the app and as diagnostic entities in Home Assistant. Once a minute and on request, over MQTT (`sketchyard/<device>/dev/state`).

Device panel → tab **Blocks** → *Status*. New devices get it switched on. Needs the broker (*Settings → Default credentials*).

## In Home Assistant

The app creates the entities on the device in Home Assistant (names follow the device language, *Settings → Language*):

| Entity | Content |
|---|---|
| Version (running) | `FW_VERSION` of the running firmware |
| Uptime | seconds since the start |
| IP address | |
| Last restart | reason and – after a watchdog reset – the last `SY_MARK` |
| Safe mode | problem sensor, on in [safe mode](block-ota.html) |
| WiFi signal, WiFi signal (%), WiFi reconnects | WiFi devices only |
| Chip temperature | chips that can measure it (ESP32-C3/S2/S3/C6, RP2040/RP2350 – not ESP8266 and classic ESP32) |
| Free RAM | |
| Restart | button (not on protected devices) |

Independent of this block every device has **Online**, **Firmware** (update entity) and **Build** – they come from the app.

## In the app

The overview and the workspace show online state, version, uptime and the last restart. **Restart** and **Start normally** (leave safe mode) are sent over MQTT – they need a block with a broker connection (status, logs or ha).
