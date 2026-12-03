# Sketchyard

Build plain Arduino C++ sketches and flash them over the air – like ESPHome, but with your own code.

## Use

Open **Sketchyard** in the sidebar. The app is only reachable through Home Assistant (no open port in
your network).

1. **Projects → import** an existing sketch (folder as ZIP) or create a new one (template with
   modules, network and OTA – or empty).
2. **+ Device**, or take over a device found on the network (*Found on the network → As new
   device*): choose board, core version and libraries. The core version is fixed per device.
3. Open the device: files, code and device panel side by side. **Build**, then **Flash** over the
   air (ArduinoOTA). The first flash of a new board is done over USB (download the `.bin`/`.uf2`).

Passwords go into `secrets.yaml` (Settings, values hidden until you click *show*) and are referenced
with `!secret name`. They never appear in logs.

**Building blocks** (tab *Blocks*, ESP8266, ESP32, RP2040/RP2350): network, OTA with safe mode,
status and logs come from the Sketchyard device library – your sketch only calls `node.begin()` and
`node.loop()`. For status and logs, enter *MQTT for devices* in Settings: the IP of Home Assistant
and a user just for devices (e.g. a login in the Mosquitto app), password as a secret.

**Protected devices** (devices that move or heat something): flashing only after typing the device
name; Home Assistant shows the version but offers no *Install*.

**Moving from a PC install:** Settings → Backup → download on the PC, then import it here. You see
every entry first (new / same / different) and choose what to take over.

## Home Assistant entities (MQTT)

With the Mosquitto broker app installed, every device gets:

- **Online** – reachable on the network
- **Firmware** – update entity: *installed* is the version last flashed by Sketchyard, *latest* the
  last build. **Install** flashes over the air, with the same checks as in the app.
- **Build** – button

## Permissions

- **MQTT service** (`mqtt:want`): the broker login for the entities above.
- **Home Assistant API** (`homeassistant_api`): read only, for one thing: the time block's button
  *Standort von Home Assistant übernehmen* reads latitude/longitude with `GET /api/config` (for sunrise and
  sunset). The app makes no other call to Home Assistant and changes nothing there. The time zone
  comes from the Supervisor and needs no permission.

## Data and backups

Everything lives in the app's data folder. Toolchains and build caches are excluded from backups;
they are downloaded again when needed. Projects, devices, `secrets.yaml` and firmware are backed up.

## Supported boards

ESP8266, ESP32 (incl. C3/S3), RP2040/RP2350 (arduino-pico, Pico W and WIZnet W5500 boards).

Arduino Mega (and other AVR boards with ≥ 64 KB flash) with an Ethernet shield: over the air with the
[ArduinoOTA library by Juraj Andrassy](https://github.com/JAndrassy/ArduinoOTA)
(`ArduinoOTA.begin(Ethernet.localIP(), name, password, InternalStorage)`). This needs the Optiboot
bootloader, and the sketch can use at most half of the flash. Enter the device's IP address.
Uno/Nano (32 KB) can be built, but are flashed over USB only.

**Devices that move things** (blinds, roofs, heating): a flash restarts the board. Plan updates when
a restart is safe.

Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not affiliated with Arduino.
