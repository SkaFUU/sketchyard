# Getting started

At the end of this page you have an ESP32, ESP8266 or Pico W with a **DS18B20 temperature sensor** that shows up in Home Assistant and gets its updates over WiFi. It takes about 30 minutes, most of it waiting for the first download.

**You need:** Home Assistant OS or Supervised (for apps), a board (e.g. ESP32-C3 SuperMini, ESP32 DevKit, NodeMCU, D1 mini or Pico W), a DS18B20 (the waterproof cable version is fine), a 4.7 kΩ resistor, a USB data cable and a computer with Chrome, Edge or a current Firefox. Without Home Assistant OS: [Installation with Docker](docker.html), then continue here with step 3.

## 1. MQTT broker {#broker}

Sketchyard and your devices talk to Home Assistant over MQTT. If you already use MQTT, skip to step 2.

1. *Settings → Apps → App store*: install **Mosquitto broker** and start it.
2. *Settings → Devices & services*: Home Assistant offers the **MQTT** integration – confirm it.
3. *Settings → People → Users*: add a user for your devices, e.g. `devices`, with *Can only log in from the local network*. Mosquitto accepts Home Assistant users as broker logins. Note the password.

## 2. Install Sketchyard {#install}

1. Open *Settings → Apps → App store → ⋮ → Repositories* and add `https://github.com/SkaFUU/sketchyard` (or use the button *Add to Home Assistant* on the [home page](../)).
2. Install **Sketchyard** and start it. The first start builds the app on your machine and takes a few minutes.
3. Switch on *Show in sidebar* and open Sketchyard.

The app follows your Home Assistant language; *Settings → Language* changes it.

## 3. Settings (once) {#settings}

1. **Settings → Default credentials** (at the very top):
   - *WiFi name* and *WiFi password* of your WiFi
   - *Broker address* = the IP address of your Home Assistant, leave *Port* empty (1883)
   - *User* and *MQTT password* = the user from step 1

   → **Save**. Every new device takes these by itself. Passwords are never shown; an empty password field keeps the stored one. If something is missing, the card has a red border and the overview shows a hint. Sketchyard itself finds the broker without this – the MQTT data is for the devices.
2. **Settings → Secrets**: add `ota_password` – any password for updates over the air. Values stay hidden; devices refer to them by name.

A device in another WiFi: choose *Other WiFi* when creating it, or later in the device panel → **Blocks** → *Network* → *other*. This stays with the device, the default does not change. The overview then shows “own WiFi”.

A device with its own MQTT user (e.g. its own rights on the broker): device panel → **Blocks** → *MQTT* → *other* → enter broker, user and password → **Use this MQTT**, then build and flash again. The password goes into the secret `<device>_mqtt_password` and is never shown. On the same broker as the default everything works as usual. On another broker the device runs too, but status and logs then do not appear in Sketchyard – the app only listens on the default broker. In the YAML:

```yaml
sketchyard:
  mqtt:
    host: 192.168.1.10
    user: pump             # or !secret …
    password: !secret pump_mqtt_password   # only as !secret
```

## 4. Create the device {#device}

1. **Overview → + Device**.
2. *Name*: e.g. `temp-garden` (letters, digits, `-` and `_`). This is also the network name of the device.
3. *Project (code)*: **New project (named like the device)**, **With template (recommended)**.
4. *Board*: choose the board package (e.g. *esp32*, *esp8266* or *rp2040*) and your board (e.g. *ESP32C3 Dev Module*, *NodeMCU 1.0*, *Raspberry Pi Pico W*). A missing board package is downloaded now – only the parts this board needs.
5. *Modules (optional)*: tick what you connect (e.g. *DS18B20* with count 1), for several of the same kind set the count. Sketchyard suggests free pins that pass the [pin check](components.html) (no strapping, ADC2 or used pins) and shows them under *Suggested pins*. Whatever does not fit safely is listed under *Not placed* – add it by hand later. On *Create* the rows go into the pin table; everything stays changeable afterwards. Step 6 below is then not needed – the [wiring plan](#wiring) shows how to plug it in.
6. *OTA*: address `temp-garden.local`, password = the value of `ota_password`. You can also enter this later.
7. **Create**.

The device opens in the workspace: files on the left, code in the middle, the **device panel** on the right. The blocks *network*, *ota*, *status* and *logs* are already on.

## 5. Switch on Home Assistant {#ha}

Device panel → tab **Blocks** → tick **Home Assistant** → **Save**.

## 6. Add the sensor to the pin table {#sensor}

Wire the DS18B20 first:

| DS18B20 wire | Board |
|---|---|
| red (VDD) | 3.3 V |
| black (GND) | GND |
| yellow (DATA) | a free GPIO, e.g. GPIO 3 on the ESP32-C3, GPIO 4 on the ESP32, D5 (GPIO 14) on the ESP8266, GP2 on the Pico |
| 4.7 kΩ | between DATA and 3.3 V |

Then device panel → tab **I/O** → **+ Row**:

- *Name*: `TEMP`
- *Pin*: the GPIO you used – the list only offers pins that work and marks boot pins
- *Type*: **DS18B20** (group *Sensors*)
- tick **HA**
- under **Options**, *Display name*: `Temperature`

**Save**. The app adds the libraries *OneWire* and *DallasTemperature* to the device in a fixed version. You do not need to write any code: the pin table creates the sensor object and the Home Assistant entity. Details: [DS18B20](component-ds18b20.html).

### Wiring plan {#wiring}

Tab **I/O** → **Wiring** (or *View wiring* in the setup list at the top) opens a plan of the saved pin table in a new tab: the board picture with numbered, coloured wires and a list to tick off, step by step, also for printing. The page needs no internet. Outputs are drawn as an LED with a series resistor (for testing), relays as a relay module with IN/VCC/GND. Parts not yet checked on real hardware have a dashed frame and are named at the top – compare the pin labels on your own module there. If the pin table has errors, the plan shows only those errors; fix them in the pin table first. Boards without a picture (e.g. WT32-ETH01, Arduino Uno/Mega) get the wires as a list. Analog rows and types without a drawing are listed under the notes.

## 7. First flash over USB {#usb}

1. Plug the board into the computer **you are using right now** (the one with the browser).
2. Click **Build** (above the editor). The first build takes a few minutes (the toolchain is downloaded and cached); later builds are much faster. The **Log** at the bottom shows the progress.
3. Device panel → tab **Firmware** → **Flash via USB** → *Board is plugged into the computer with this browser* → the browser asks for the serial port → choose the board.

> Board not listed? Use a USB **data** cable (many cables only charge). ESP32 boards without auto-reset: hold *BOOT*, press *RESET*, release *BOOT*. The Pico: hold *BOOTSEL* while plugging it in. No computer at hand? [Flashing from the phone](phone-flash.html).

After the flash the board restarts, joins your WiFi and connects to the broker. For the first 30 seconds after every start it only runs network and OTA ([why](block-ota.html)).

## 8. Look in Home Assistant {#check}

*Settings → Devices & services → MQTT → temp-garden*. The device has:

- **Temperature** – your DS18B20 (updated every 10 s, sent when it changes)
- **Online**, **Firmware** (update entity) and **Build**
- diagnostics from the *status* block: version, uptime, IP address, WiFi signal …

No value? **Log → Device live** at the bottom of the workspace shows what the device reports. `TEMP` unavailable means the sensor does not answer: check the 4.7 kΩ resistor and the pin.

## 9. From now on: over the air {#ota}

Change something – e.g. a warning when it gets hot – in the `.ino` file:

```ino io=ds18b20
// temp-garden – DS18B20 TEMP from the pin table, in Home Assistant by itself.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  static bool hot = false;
  if (io.TEMP.ok() && io.TEMP.t() > 30 && !hot) node.log(SyLevel::Warn, "Hot: %.1f °C", io.TEMP.t());
  hot = io.TEMP.ok() && io.TEMP.t() > 29;
}
```

**Build**, then **Flash** – the board is updated over WiFi; no cable needed. Home Assistant can do the same: the **Firmware** entity offers *Install* when a newer build exists.

## Next steps

- [Your code](your-code.html) – how a sketch is structured and why `loop()` must never wait
- [Pin table](components.html) – relays, buttons, PWM, pulse counters and more sensors
- [Home Assistant entities](ha-entities.html) – your own switches, numbers, lights from code
- *+ Device → Advanced: project, template, protection → From example* – complete projects: relay, shutter, energy meter, step sequence …
