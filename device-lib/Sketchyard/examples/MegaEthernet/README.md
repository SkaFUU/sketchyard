# Mega + Ethernet shield → Home Assistant (slim)

For boards without the Sketchyard blocks (no ESP, no Pico): the block *ha* alone as
`SketchyardHA.h`. The device registers in Home Assistant via MQTT discovery – with the same entities
as on the ESP (`HaSwitch`, `HaBinarySensor`, `HaSensor` …), but without OTA, status and logs over
the network. Flashing is done via USB.

| In HA | Pins |
|---|---|
| Relay 1–4 (switch, after a restart the last state from the broker) | 22, 23, 24, 25 – active LOW |
| Contact 1–2 (binary sensor) | 30, 31 – to GND, internal pull-up |
| Voltage A0 | A0, 0–5 V |

Used by the shield: 10 (CS), 50–52 (SPI), 4 (SD card – gets deselected). There is no pin table
for AVR yet; the pins are at the top of the sketch.

**Parameters of the device** (device → parameters):

| Name | Example |
|---|---|
| `MQTT_HOST` | `192.168.1.10` or `homeassistant.local` |
| `MQTT_USER` | `mega` |
| `MQTT_PASS` | `!secret mqtt_password` (from secrets.yaml – never in the code) |
| `DEVICE_ID` / `DEVICE_NAME` | `barn` / `Barn` |
| `MAC_LAST_BYTE` | a different value for every Mega (number, e.g. 2) |

Without DHCP the device takes `FIXED_IP` from `src/config.h`. The serial monitor (115200 Bd) shows
the address.

**Size:** about 30 KB flash and 2.5 KB RAM of 8 KB – room for your own logic. A Uno/Nano (2 KB
RAM) is not enough for this.

**Library Ethernet** (2.0.2) is added when the device is created and works with W5100, W5200 and
W5500.
