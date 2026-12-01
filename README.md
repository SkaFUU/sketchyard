# Sketchyard

Manage, build and flash your own C++ firmware for Arduino-compatible boards from Home Assistant —
as convenient as ESPHome, but with plain Arduino code instead of YAML.

> Status: early development. The core app runs locally and has flashed real ESP8266, ESP32-C3 and
> RP2350 boards over the air. The Home Assistant app package exists but is not published yet.

- **Home Assistant app** with device overview, editor, build and OTA updates
- **Fixed versions per device**: board core, options and libraries pinned like in PlatformIO
- **Only what you need**: downloads just the toolchain parts your boards actually use
  (e.g. ESP32 classic: 1.7 GB instead of 7 GB)
- **Any board and library** supported by `arduino-cli` (RP2040/RP2350, ESP32, ESP8266, SAMD, …)
- **Device library** (planned): networking, MQTT + HA discovery, OTA, watchdog, safe mode, logs
- **MCP server** (planned) so AI clients can read code, build and — with your permission — flash

Concept (German): [docs/konzept.md](docs/konzept.md)

## Home Assistant app (local install, for testing)

```sh
npm install
npm run pack:ha    # → dist-ha/sketchyard
```

Copy `dist-ha/sketchyard` into the `addons` share of your Home Assistant (Samba or SSH app), then
reload the app store and install **Sketchyard** under *Local apps*. The image is built on the
Home Assistant host (amd64 or aarch64). With the Mosquitto broker app, every device shows up as
MQTT entities (online, firmware update, build button).

## Run locally (development)

Requires Node.js 22+.

```sh
npm install
npm run build      # builds the web UI and the server
npm start          # http://localhost:6062
```

During development: `npm run dev` (server with reload) and `npm run dev:web` (UI with hot reload).
Tests: `npm test`.

Settings via environment variables:

| Variable | Default |
|---|---|
| `SKETCHYARD_DATA` | Windows `%LOCALAPPDATA%\Sketchyard`, Linux `/data` or `~/.local/share/sketchyard` |
| `SKETCHYARD_PORT` | `6062` – keep it fixed, the package index URLs handed to arduino-cli contain it |
| `SKETCHYARD_ARDUINO_CLI` | own copy in the data folder (downloaded on first start) |

Sketchyard calls [arduino-cli](https://github.com/arduino/arduino-cli) (GPL-3.0) as a separate
program; it never links it. Your Arduino IDE installation is not touched.

Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not affiliated with Arduino.

## License

MIT
