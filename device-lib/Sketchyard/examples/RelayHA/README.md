# Relay / switch in Home Assistant

A relay shows up in Home Assistant as a switch. A push button on site toggles it, HA sees the new
state right away.

**Pin table** (device → tab I/O) – filled in to match the board when the device is created:

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) | Setting |
|---|---|---|---|
| RELAY | relay | 26 / 4 / 13 (D7) / 6 | active LOW, after start: last value from HA, a switch in HA |
| BUTTON | button | 27 / 5 / 12 (D6) / 7 | to GND, internal pull-up |

Other pins or a relay that pulls in at HIGH: just change the table – the code stays the same.
At start the device first writes the idle level, then switches the pin to output – no twitching.

**After a restart** the device fetches the last state from the broker. Until then – and without
network – the relay stays off.

**Caution:** whatever the relay switches must tolerate a restart and a network outage. For pumps,
heaters and motors mark the device as *protected* in Sketchyard and set a run-time limit ("max. on")
in the table.

Blocks: *ha* is switched on when the device is created.
