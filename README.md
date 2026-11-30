# Sketchyard

Manage, build and flash your own C++ firmware for Arduino-compatible boards from Home Assistant —
as convenient as ESPHome, but with plain Arduino code instead of YAML.

> Status: concept / early development. Nothing usable yet.

- **Home Assistant app** with device overview, editor, build and OTA updates
- **Device library**: networking, MQTT + HA discovery, OTA, watchdog, safe mode, logs
- **Any board and library** supported by `arduino-cli` (RP2040/RP2350, ESP32, ESP8266, SAMD, …)
- **MCP server** so AI clients can read code, build and — with your permission — flash

Concept (German): [docs/konzept.md](docs/konzept.md)

Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not affiliated with Arduino.

## License

MIT
