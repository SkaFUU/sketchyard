# Presence switch with LD2410C radar

A relay (light, fan) is on while the 24 GHz radar HLK-LD2410C notices someone – unlike a PIR also when
the person sits still. When nobody is there any more, the **run-on time** starts; after it the relay
goes off. If someone comes back before that, it stays on.

**Pin table** (device → I/O tab) – filled in for your board when you create the device:

| Name | Type | Pin (ESP32 / C3 / Pico) | Setting |
|---|---|---|---|
| RADAR | LD2410C | RX 26 / 6 / 1, TX 25 / 7 / 0, OUT 27 / 5 / 2 | interval 1 s |
| LIGHT | Relay | 4 / 10 / 6 | active low, without the HA tick |

The relay has no switch of its own in Home Assistant: it follows the mode (see below).

**Wiring:** the button *Wiring* in the I/O tab draws the plan for your board. In short:

- Radar: VCC to **5 V** (USB/VIN), GND to GND. Radar TX → board RX, radar RX → board TX (crossed),
  OUT → OUT pin. TX and OUT give 3.3 V – no divider, no level shifter. On ESP32 and RP2040/RP2350 the
  OUT pin gets the internal pull-down; on other chips add 10 kΩ to GND – a loose OUT wire without a
  pull-down floats and switches the light at random. On the Pico 2 (RP2350) also add 10 kΩ to GND:
  because of erratum E9 an input with the internal pull-down can stick at about 2 V.
- Relay module (prefer one with JD-VCC separation or a 3.3 V module): VCC to 5 V, GND to GND, IN to the pin of the row LIGHT. A 5 V module does not always
  switch reliably from a 3.3 V pin – try it: mode *On* must pull in reliably, *Off* must release
  reliably. Otherwise use a module with a 3.3 V input (high-level trigger, row set to *active high*).
  For trying out, an LED with 330 Ω works too (row as output, active high).
- Mains voltage on the relay only if you know what you are doing – contacts and housing must be rated for it.

**Home Assistant:**

- *Run-on time* – 5–1800 s (start 60 s).
- *Mode* – *Auto* (switches with presence), *On* (always on), *Off* (always off).
- *Light* – shows whether the relay is on.
- From the pin table: presence, Moving, Still, both distances, *Hold time* and *Max. gate* of the radar.

Run-on time and mode are kept across a restart (the device fetches them from the broker). After a
restart *Auto* waits for the stored mode – at most 10 s – so a light set to *Off* stays off. If nothing
has arrived by then (no network, no broker), the start values from `src/config.h` apply (60 s, Auto). The
radar's *Hold time* comes before the run-on time: the run-on starts only when the radar reports
"nobody there". For short times keep the hold time small (e.g. 5 s).

**When data are missing:**

- If only the serial data fail (TX wire loose) but OUT is connected, *Auto* keeps switching via OUT.
  Moving/Still and the distances are then *unavailable*. Once in the log:
  "radar serial data missing - Auto keeps switching via OUT".
- If there is no presence at all any more (no data, no OUT pin), the relay goes off after the run-on
  time and stays off. Once in the log: "no presence data …".
- When the data come back: "radar data back …", without a restart.

No light sensor: the LD2410C has none, so the example does not switch by brightness. For that, use an
automation in Home Assistant with a lux sensor of your own and the mode *Off*.

**In the code:** `src/runon.h` holds the logic (presence + run-on + mode); the sketch connects it with
`io.RADAR.present()`, `io.RADAR.ok()`, `io.RADAR.hasOut()` and `io.LIGHT.set()`.

Not for ESP8266: SoftwareSerial is too slow for 256000 baud.

Blocks: *ha* is switched on when the device is created.
