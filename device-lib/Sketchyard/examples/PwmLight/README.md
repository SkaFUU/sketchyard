# Dimmable light (PWM) with push button

An LED strip is connected to the PWM pin via a MOSFET. In Home Assistant it is a **light with
brightness**; on site it is operated with a push button:

| Button | Effect |
|---|---|
| short | on/off – "on" with the last set brightness |
| double | full brightness |
| hold | brighter or darker, the next hold the other way round (off → up from 5 %) |

**Pin table** (device → tab I/O):

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) | Setting |
|---|---|---|---|
| LIGHT | PWM | 25 / 4 / 13 (D7) / 6 | active HIGH, 1000 Hz, after start: last value from HA, a light in HA |
| BUTTON | button | 26 / 5 / 12 (D6) / 7 | to GND, internal pull-up |

**Wiring:** logic-level MOSFET (fully on already with 3.3 V at the gate, e.g. IRLZ44N, or a
ready-made MOSFET module). Gate via 100 Ω to the pin, 10 kΩ from gate to GND – then the strip stays
dark while booting too. Connect GND of the power supply and the board.

**Frequency:** 1000 Hz does not flicker visibly. If you see stripes in a phone video, set it higher
in the table (ESP32 up to 20 kHz).

Dimming steps as parameters: `STEP_PCT`, `STEP_MS`, `MIN_PCT`.

Blocks: *ha* is switched on when the device is created.
