# Sketchyard

Manage, build and flash your own C++ firmware for Arduino-compatible boards from Home Assistant —
as convenient as ESPHome, but with plain Arduino code instead of YAML.

> Status: early development (0.5). The app runs in Home Assistant; the device library is tested on
> real ESP8266, ESP32-C3 and RP2350 (W5500) boards, including safe mode and rollback.

- **Home Assistant app** with device overview, workspace (files, code and device side by side),
  build and OTA updates
- **USB flashing in the browser** (Web Serial): plug the board into your own PC – ESP32, ESP8266,
  Pico/Pico 2 and AVR (Nano, Uno, Mega). Needs Chrome, Edge or a current Firefox over HTTPS (or
  localhost). Inside Home Assistant, click *Open Sketchyard in a new tab* first: the HA panel frame
  does not allow USB access.
- **Safe for real devices**: protected devices (flash only after typing the name, never from HA),
  hidden secrets, backup/restore with preview, take over devices found on the network
- **Project template** with modules (`.h`/`.cpp`), `config.h` and a “new module” helper that shows
  the change before writing – or start empty, everything stays plain Arduino code
- **Fixed versions per device**: board core, options and libraries pinned like in PlatformIO
- **Only what you need**: downloads just the toolchain parts your boards actually use
  (e.g. ESP32 classic: 1.7 GB instead of 7 GB)
- **Any board and library** supported by `arduino-cli` (RP2040/RP2350, ESP32, ESP8266, SAMD, …)
- **Device library** with building blocks: network, OTA with safe mode and watchdog, status and
  live logs over MQTT ([device-lib/Sketchyard](device-lib/Sketchyard)), and **Home Assistant
  entities straight from your sketch** (block `ha`, compatible with ArduinoHA's IDs – switching
  guide: [docs/arduinoha-umstieg.md](docs/arduinoha-umstieg.md))
- **MCP server** (planned) so AI clients can read code, build and — with your permission — flash

Concept (German): [docs/konzept.md](docs/konzept.md)

## Install in Home Assistant

[![Add repository](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FSkaFUU%2Fsketchyard)

Or: *Settings → Apps → App store → ⋮ → Repositories*, add `https://github.com/SkaFUU/sketchyard`,
then install **Sketchyard**. The image is built on your Home Assistant host (amd64 or aarch64) and
takes a few minutes. With the Mosquitto broker app, every device shows up as MQTT entities
(online, firmware update, build button).

### Release (maintainers)

```sh
npm run pack:release   # → dist-ha/sketchyard-app-<version>.tar.gz
```

Tag `v<version>`, attach the archive to the GitHub release. The app's Dockerfile downloads it.
For a local test install: `npm run pack:ha` and copy `dist-ha/sketchyard` into the `addons` share.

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
Other bundled components and their licenses: [THIRD_PARTY.md](THIRD_PARTY.md).

Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not affiliated with Arduino.

## License

MIT
