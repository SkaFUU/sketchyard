# Sketchyard

Write plain Arduino C++ for your ESP32, ESP8266 or Raspberry Pi Pico, build it in Home Assistant
and flash it over the air. Your sketch gets network, OTA, status, logs and Home Assistant entities
from a small device library – no YAML, your own code.

The app speaks English and German (Settings → Language; by default it follows your Home Assistant
language).

## Before you start: MQTT broker

Sketchyard talks to your devices and to Home Assistant over **MQTT**. There is no native API like
ESPHome's. If you do not have a broker yet:

1. *Settings → Apps → App store* → install **Mosquitto broker** and start it.
2. *Settings → Devices & services*: Home Assistant offers the **MQTT** integration – confirm it.
3. *Settings → People → Users*: create a user just for devices (e.g. `devices`, "can only log in
   from the local network"). The Mosquitto app accepts Home Assistant users as broker logins.

Sketchyard finds the broker by itself (`mqtt:want`). Your devices need the login from step 3:
enter it once under **Settings → MQTT for devices** (host = IP of Home Assistant, password as a
secret).

## Getting started

1. **Settings → Secrets**: add your WiFi name and password (`wifi_ssid`, `wifi_password`) and an
   OTA password. Values stay hidden; devices refer to them as `!secret name`.
2. **Overview → + Device**: choose the board (e.g. *ESP32-C3*, *NodeMCU*, *Pico W*), a name,
   and a project – *from example* (relay, push button, shutter, energy meter …) or a new empty one.
   The blocks network, OTA, status and logs are switched on for you.
3. **First flash over USB**: plug the board into the computer you are using right now, click
   **Flash via USB** and choose *Board is plugged into the computer with this browser* (Chrome, Edge
   or a current Firefox; works inside the Home Assistant window). Alternatively download the
   firmware file.
4. From now on: **Build** and **Flash** over the air. The device shows up in Home Assistant with
   its entities (*Online*, *Firmware* update, diagnostics, and whatever your sketch defines).

## Your code

Every project is a normal Arduino sketch. With the device library it looks like this:

```cpp
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSwitch relay("relay");

void setup() {
  node.begin();                 // network, OTA, safe mode, status, Home Assistant
  relay.setName("Relay");
  relay.onCommand([](bool on, HaSwitch*) { digitalWrite(5, on); });
}

void loop() {
  node.loop();                  // never blocks
}
```

- **Pin table** (device → *I/O*): relays, buttons, PWM, analog inputs, pulse counters and sensors
  (DS18B20, DHT22, SHT3x, BME280/BMP280) as rows, like the I/O list of a PLC. Sketchyard creates
  the objects, the libraries and the Home Assistant entities; your code uses `io.PUMP.on()`.
- **Blocks** (device → *Blocks*): network (WiFi with a setup hotspot, or Ethernet on the Pico),
  OTA with safe mode and watchdog, status, logs, Home Assistant, values from Home Assistant (states
  of your entities on the device), time with sun times.
- **Examples** (*+ Device → Advanced: project, template, protection → From example*): complete, commented projects to start from.

## Home Assistant entities

Every device gets **Online**, **Firmware** (update entity: *Install* flashes over the air, with the
same checks as in the app) and **Build**. With the block *status* also diagnostics: version, uptime,
IP, last restart, safe mode, WiFi signal, chip temperature, free RAM and a restart button. The names
follow the device language (Settings → Language); IDs never change.

Entities you define in your sketch (`HaSwitch`, `HaSensor`, `HaLight`, `HaCover`, `HaClimate` …)
appear on the same device.

## Safety

- **Protected devices** (devices that move or heat something): flashing only in the app after
  typing the device name; Home Assistant shows the version but offers no *Install*.
- A flash restarts the board. Plan updates when a restart is safe.
- Passwords live in `secrets.yaml` and never appear in logs.

## Permissions

- **MQTT service** (`mqtt:want`): the broker login for the entities above.
- **Home Assistant API** (`homeassistant_api`): read only, for two things – the time block's button
  *Take location from Home Assistant* reads latitude/longitude with `GET /api/config` (for sunrise
  and sunset), and the block *Values from Home Assistant* reads the states of the entities you chose
  (WebSocket `get_states` and `subscribe_entities`). The app changes nothing in Home Assistant.
- **Host network**: needed for mDNS discovery and OTA (the device connects back to the app).

## Data and backups

Everything lives in the app's data folder. Toolchains and build caches are excluded from Home
Assistant backups and downloaded again when needed. Projects, devices, `secrets.yaml` and firmware
are backed up. **Settings → Backup** also exports a ZIP, e.g. to move from a PC install.

## Supported boards

ESP32 (incl. C3/S3), ESP8266, RP2040/RP2350 (arduino-pico: Pico W, Pico 2 W, WIZnet W5500 boards).
Arduino Mega with an Ethernet shield: Home Assistant entities with `SketchyardHA.h`, OTA with the
[ArduinoOTA library by Juraj Andrassy](https://github.com/JAndrassy/ArduinoOTA). Any other board
supported by arduino-cli can be built and flashed over USB.

## More

Website and documentation: <https://skafuu.github.io/sketchyard/> ·
Source and issues: <https://github.com/SkaFUU/sketchyard>

License: the app is [GNU AGPL-3.0](https://github.com/SkaFUU/sketchyard/blob/main/LICENSE), the device library
[MIT](https://github.com/SkaFUU/sketchyard/blob/main/device-lib/Sketchyard/LICENSE) – your sketches and firmware stay yours
(the AGPL does not apply to them). *Settings → About* links to the source of the running version.
From 0.8.0 the app carries one additional term (AGPL section 7(b), see
[NOTICE](https://github.com/SkaFUU/sketchyard/blob/main/NOTICE)): the attribution
*Sketchyard by MT-Automation (Michael Thallmayer)* stays in the info area.
Copyright (C) 2026 Michael Thallmayer (MT-Automation).

Sketchyard uses [arduino-cli](https://github.com/arduino/arduino-cli) (GPL-3.0) as a separate
program. Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not
affiliated with Arduino.
