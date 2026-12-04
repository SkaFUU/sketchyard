# Two greenhouses (sub-devices in HA)

One board controls two greenhouses. In Home Assistant they show up as **two devices of their own**
"Greenhouse north" and "Greenhouse south", each with *Temperature*, *Window* (switch) and
*Ventilate from* (setpoint). The board itself is the main device; HA shows "connected via …" for
the houses (`via_device`). So the houses can be assigned to areas and used in dashboards
separately.

**Pin table** (device → tab I/O):

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) |
|---|---|---|
| NORTH_TEMP | DS18B20, sensor 0 | 4 / 3 / 14 (D5) / 2 |
| SOUTH_TEMP | DS18B20, sensor 1 | same pin |
| NORTH_WINDOW | relay, active LOW | 26 / 4 / 13 (D7) / 6 |
| SOUTH_WINDOW | relay, active LOW | 25 / 5 / 12 (D6) / 7 |

Which sensor is "0" and which "1" is decided by the bus search. Swapped? Swap the numbers in the
table – or better enter the ROM address (`io.NORTH_TEMP.romText(buf, sizeof(buf))` returns it, e.g.
for a log line).

**In the code:** the HA entities of the table are called `io.ha.<name in lower case>`, e.g.
`io.ha.north_temp`. With `setDevice(subDevice)` they move to the sub-device. The ID of the
sub-device is formed from the one of the main device – so several boards with this example stay
separate in HA.

**Control:** window open from *Ventilate from* + 1 K, closed below *Ventilate from* − 1 K
(`HYSTERESIS` 2 K). Switched by hand in HA it stays that way until the temperature crosses the next
threshold. Without a reading the window closes.

**Window drives** with an open/close motor need two relays with interlock (table: "interlocked
with") – see the example *Roller shutter*. Here it is a drive with spring return (power = open).

Blocks: *ha* is switched on when the device is created.
