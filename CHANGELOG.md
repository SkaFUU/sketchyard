# Changelog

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
