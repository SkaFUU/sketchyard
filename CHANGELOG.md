# Changelog

## 0.4.1 – fix: USB flash in the browser stuck on “running”

- A browser flash whose page was left (e.g. Pico waiting for the drive) kept the device busy for
  15 minutes; new attempts queued silently behind it and did nothing visible
- Now: a new attempt ends the stuck one; another flash in progress (OTA, USB on the server) is
  refused right away instead of queuing; the browser sends a sign of life every 20 s and the flash
  is cancelled after 2 minutes without one; leaving the page while waiting cancels at once

## 0.4.0 – USB flashing in the browser

- **Flash over USB from your own PC** (Web Serial) – firmware tab → *Flash via USB* → *In the
  browser*; the old way (*On the server computer*) stays for installs without Home Assistant
  - **ESP32 / ESP8266** with esptool-js: bootloader, partitions and app; settings stored on the
    device (NVS) are kept; wrong chip → nothing is written, the board restarts as before
  - **Pico / Pico 2** (arduino-pico): reset into the boot drive, then save the `.uf2` onto it;
    also works for a board already in BOOTSEL mode
  - **AVR** (Nano, Uno, Mega): STK500 with chip signature check and verify
  - Same checks as OTA: board options, protected devices only after typing the name; the result
    shows as *flashed*, a failed flash keeps the previous state
- Clear notice without Web Serial or HTTPS (plus firmware download); inside Home Assistant a button
  opens Sketchyard in a new tab, where USB access is allowed
- Device library: last reset “USB” on ESP32 (flashing/monitor)
- License texts of bundled components under `licenses/`, overview in `THIRD_PARTY.md`

## 0.3.0 – device library (building blocks)

- **Sketchyard device library** (MIT, ships with the app): tick blocks in the new *Blocks* tab
  instead of writing network/OTA code – `node.begin()` / `node.loop()` in your sketch
  - **network**: WLAN (best access point first, then one by one) or Ethernet (W5500, W5100S,
    ENC28J60 on arduino-pico), reconnect, restart after 60 s without network
  - **ota**: ArduinoOTA, 30 s OTA window after start, watchdog, **safe mode** after 3 failed
    starts (your code doesn't run, OTA does), ESP32 rollback to the previous firmware
  - **status**: running version, uptime, IP, last reset with location (`SY_MARK`), safe mode →
    app and Home Assistant diagnostic entities, restart button
  - **logs**: `node.log()` → live log in the workspace
- Device card says **running** only when the device reports it, otherwise **flashed**; shows safe
  mode, last reset and a rollback hint
- Settings: *MQTT for devices* (own device user, password as secret)
- Several instances on one broker: a non-HA instance stays passive when the HA instance is active
- Project template uses the library
- Fixes: server crash when a device was deleted during an MQTT update; Windows file lock on save

## 0.2.0 – safe for real devices

- **Workspace**: files, code and device panel side by side, build/flash log below (collapsible),
  panel sizes remembered; compact navigation inside Home Assistant
- **Device panel**: definition as form or YAML, parameters (`defines`) as form with secrets as
  choice, firmware list with USB flash and rollback; building blocks placeholder (milestone 4)
- **Protected devices**: flashing (OTA, USB, rollback) only after typing the device name; Home
  Assistant shows the version without *Install*
- **Found on the network**: take over a device as new device (prefilled) or assign its address to
  an existing one
- **Backup**: export/import as one ZIP with preview per entry; without secrets also without
  firmware (passwords are compiled in)
- **Secrets hidden** in settings; secret values are replaced in logs and error messages
- **Project template** with modules (`src/*.h/.cpp`), `config.h`, network + OTA module; **New
  module** shows the change before writing; file tree as modules or plain files, rename, folders
- OTA password/port of the device definition reach the sketch as `SKETCHYARD_OTA_PASSWORD` /
  `SKETCHYARD_OTA_PORT`
- Fix: a failed flash no longer forgets which version runs on the device

## 0.1.1

- Home Assistant app: fixed Debian base image, icon and logo

## 0.1.0

- First test release: build with pinned cores and libraries, OTA for ESP8266, ESP32, RP2040/RP2350
  and Mega + Ethernet, USB flash, MQTT discovery
