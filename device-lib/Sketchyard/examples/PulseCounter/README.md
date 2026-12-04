# Pulse counter S0 → energy dashboard

Counts the pulses of an electricity meter with S0 output (DIN-rail sub-meter) and reports to Home
Assistant:

| Entity | Content |
|---|---|
| Energy | kWh, `total_increasing` → selectable in the **energy dashboard** |
| Power | current power in W, from the interval between pulses |
| Pulses per kWh | setting (under *Configuration*), kept across restarts |

**Pin table** (device → tab I/O): row `S0`, type *pulse*, pin 25 (ESP32) / 3 (C3) / 14 = D5
(ESP8266) / 3 (Pico). Lockout 50 ms (an S0 pulse is ≥ 30 ms long).

**Wiring:** S0+ to the pin, S0− to GND. The internal pull-up is enough for short lines; for long
lines add an external 4.7 kΩ pull-up to 3.3 V.

**Pulses per kWh** are printed on the meter (e.g. "1000 imp/kWh"). Start value as parameter
`PULSES_PER_KWH`, changeable in HA later.

**Keep the counter value:** the value survives restart (reset-proof RAM), OTA update and power loss
(flash). The device writes to flash every 10 min if something changed, and always before OTA and
restart – so after a power loss at most the pulses of the last 10 min are missing. Adjustable in
the table ("to flash every … min"). At start the log shows where the value came from.

**Power:** from the interval of the last two pulses. When no more pulses come, the value drops
slowly and is 0 after 5 min. With small loads the display is therefore slow (at 1000 imp/kWh and
100 W only one pulse comes every 36 s).
