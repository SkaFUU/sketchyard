<p align="center">
  <img src="ha-app/sketchyard/logo.png" width="96" alt="">
</p>

<h1 align="center">Sketchyard</h1>

<p align="center">
  Plain Arduino C++ for ESP32, ESP8266 and Raspberry Pi Pico –<br>
  built in Home Assistant, flashed over the air, with Home Assistant entities from your sketch.
</p>

<p align="center">
  <a href="https://github.com/SkaFUU/sketchyard/releases"><img src="https://img.shields.io/github/v/release/SkaFUU/sketchyard?include_prereleases" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/SkaFUU/sketchyard" alt="License: AGPL-3.0 (app), MIT (device library)"></a>
  <a href="https://skafuu.github.io/sketchyard/"><img src="https://img.shields.io/badge/docs-website-0f7c80" alt="Website"></a>
</p>

<p align="center">
  <a href="https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FSkaFUU%2Fsketchyard"><img src="https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg" alt="Add repository to my Home Assistant"></a>
</p>

![Sketchyard workspace: files, code and device side by side](site/img/workspace-dark.png)

Like ESPHome, but your own code instead of YAML: a normal Arduino sketch, a small device library
for network, OTA, status, logs and Home Assistant entities, and an app in Home Assistant that
builds and flashes it.

- **Your code, plain Arduino C++** – modules, `config.h`, any library supported by arduino-cli.
- **Over the air** with safe mode, watchdog and rollback; first flash over USB right in the browser.
- **Home Assistant entities from your sketch** (`HaSwitch`, `HaSensor`, `HaCover`, `HaClimate` …)
  via MQTT discovery, plus online state, firmware update and diagnostics for every device.
- **Pin table** like the I/O list of a PLC: relays, buttons, PWM, sensors as rows – objects,
  libraries and entities are created for you.
- **Safe for real devices**: protected devices, hidden secrets, pinned versions per device,
  backup/restore.
- **English and German**, app and device texts.

## Quick start

1. Install the **Mosquitto broker** app and the MQTT integration in Home Assistant (Sketchyard
   needs MQTT, there is no native API).
2. Add this repository with the button above (or *Settings → Apps → App store → ⋮ → Repositories*,
   `https://github.com/SkaFUU/sketchyard`), install **Sketchyard** and start it. The image is built
   on your host (amd64 or aarch64) and takes a few minutes.
3. In Sketchyard: **Settings → Secrets** (WiFi, OTA password), **Settings → MQTT for devices**, then
   **+ Device** – pick a board and an example.
4. Plug the board into your computer, **Flash via USB** in the browser – from then on over the air.

Details, blocks, examples and FAQ: **<https://skafuu.github.io/sketchyard/>**

> Status: young project (first stable release 1.0 in December 2026), used daily on real ESP8266, ESP32-C3 and RP2350 (W5500) boards.
> Feedback and board reports are welcome – see [CONTRIBUTING.md](CONTRIBUTING.md).

## LoRa gateway for Home Assistant

For places WiFi does not reach: a radio device sends its Home Assistant entities over LoRa (SX1262) to a small
ESP32 gateway, which passes them on to MQTT. **With derived keys (device library 0.17.0) a new radio device just
works: flash it and it appears in Home Assistant – no gateway change, every device with its own key.** Every
packet is encrypted and signed (AES-CCM) with replay protection; commands from Home Assistant go back with the
device's next packet.

![Radio devices → gateway → MQTT → Home Assistant](site/img/lora-schema.svg)

Limits: SX1262 and ESP32 only, EU868 tested, no LoRaWAN, no mesh, one gateway per device.
Devices per gateway depend on the chip: up to 18 on ESP32-S3/C3 (8 learned + 10 in the list), 9 on ESP32, 6 on ESP32-S2.
Tested: Heltec Wireless Tracker with 0.17.0 as gateway and radio device (derived keys, learning, forgetting,
blocking, unblocking); Heltec WiFi LoRa 32 (V3) only with 0.16.0 and keys in the list – 0.17.0 not tested on it yet.
More: [LoRa page](https://skafuu.github.io/sketchyard/lora/) · docs
[lora](https://skafuu.github.io/sketchyard/docs/block-lora.html),
[lora_gateway](https://skafuu.github.io/sketchyard/docs/block-lora_gateway.html).

## Repository layout

| Folder | What |
|---|---|
| [server](server) | app backend (Node.js, Fastify) – builds with arduino-cli, OTA, MQTT |
| [web](web) | app UI (Svelte) |
| [device-lib/Sketchyard](device-lib/Sketchyard) | device library and examples |
| [ha-app/sketchyard](ha-app/sketchyard) | Home Assistant app (config, Dockerfile, docs) |
| [site](site) | website |

## Run locally (development)

Requires Node.js 22+.

```sh
npm install
npm run build      # builds the web UI and the server
npm start          # http://localhost:6062
```

During development: `npm run dev` (server with reload) and `npm run dev:web` (UI with hot reload).
Tests: `npm test`.

| Variable | Default |
|---|---|
| `SKETCHYARD_DATA` | Windows `%LOCALAPPDATA%\Sketchyard`, Linux `/data` or `~/.local/share/sketchyard` |
| `SKETCHYARD_PORT` | `6062` – keep it fixed, the package index URLs handed to arduino-cli contain it |
| `SKETCHYARD_ARDUINO_CLI` | own copy in the data folder (downloaded on first start) |

Release (maintainers): `npm run pack:release` → `dist-ha/sketchyard-app-<version>.tar.gz`, tag
`v<version>` and attach the archive and `dist-ha/docker-compose.yml` to the GitHub release; the
app's Dockerfile downloads the archive. Publishing the release builds the Docker image
(`.github/workflows/docker.yml`): `latest` only for the highest version without a suffix – a fix of
an older line (e.g. 0.9.1 after 0.10.0) does not get it. Check the log line `latest:` of the run.
The push to `main` deploys the website (`.github/workflows/pages.yml`); if GitHub answers "try
again later", the run itself tries twice more (after 90 s and 180 s). If the run still fails, never
re-run it with `gh run rerun --failed` – that builds a second `github-pages` artifact and fails
again; start a new run instead: `gh workflow run pages.yml --ref main`.
Local test install: `npm run pack:ha` and copy `dist-ha/sketchyard` into the `addons` share.

## For companies

You may use Sketchyard freely, also at work and to build devices you sell – the firmware of your
devices is yours. If you pass on a modified version of the app (also as a service over a network),
the AGPL requires you to publish its source; if that does not suit you, a commercial license is
available. Support, own blocks, hardware profiles and setup are available on request. Contact:
<https://mt-automation.at>.

## Licenses

Free and open source – **app AGPL-3.0, device library MIT (your firmware stays yours)**.

- The app (server, web interface, tools) is licensed under the [GNU AGPL-3.0](LICENSE). If you
  run a modified version for other people (also over a network), you must offer them its source.
  The app links to the source of the running version under *Settings → About*.
- The device library [`device-lib/Sketchyard`](device-lib/Sketchyard) is
  [MIT](device-lib/Sketchyard/LICENSE). Your sketches and the firmware built from them only use the
  library, so the AGPL does not apply to them – keep them private or sell devices with them.
- From 0.8.0 the app has one additional term under AGPL section 7(b): the attribution
  *Sketchyard by MT-Automation (Michael Thallmayer)* stays in the app's info area (Settings →
  About), also in modified versions. Nothing else changes – see [NOTICE](NOTICE).
- Versions up to 0.6.1 were released under MIT and stay that way.

It calls [arduino-cli](https://github.com/arduino/arduino-cli)
(GPL-3.0) as a separate program and never links it; your Arduino IDE installation is not touched.
Other bundled components: [THIRD_PARTY.md](THIRD_PARTY.md).

Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not affiliated with
Arduino, Espressif, Raspberry Pi or Home Assistant.

Made by [MT-Automation](https://www.mt-automation.at/) · [Impressum](https://www.mt-automation.at/impressum.html)

Copyright (C) 2026 Michael Thallmayer (MT-Automation)
