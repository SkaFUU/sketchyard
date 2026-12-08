# Scale with HX711

An HX711 module reads a load cell (24 bit). The weight goes to Home Assistant; there you also find
the buttons **Tare** and **Calibrate** and the **Calibration factor** as a number.

**Pin table** (device → tab I/O) – filled in to match the board when the device is created:

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) | Setting |
|---|---|---|---|
| SCALE | HX711 | DOUT 32 / 4 / 12 (D6) / 2, SCK 33 / 5 / 14 (D5) / 3 | calibration weight 500, unit g |

**Wiring:** module VCC (and VDD, if the board has both) at **3.3 V**, GND at GND, DT/DOUT and
SCK at the pins above. Load cell: red E+, black E−, white A−, green A+ (colours vary – if the
weight goes negative when loaded, swap A+ and A−, or keep it: a negative factor works too).

**Calibrating:** empty scale → *Tare*. Put the calibration weight (500 g, set in the pin table) on
it → *Calibrate*. Tare and factor are saved on the device and survive restart and update. The factor
can also be typed in HA (raw counts per unit).

The device reads without waiting: `node.loop()` only checks whether a value is ready (10 per
second) and then clocks it out in a few microseconds. Values are averaged over 10 readings
(*Average over* in the pin table). If the HX711 stops sending, or the value sits at the limit
(load cell wrongly wired or overloaded), the log says so once.

In code: `io.SCALE.weight()`, `io.SCALE.raw()`, `io.SCALE.ok()`, `io.SCALE.tare()`,
`io.SCALE.calibrate(500)`.

Blocks: *ha* is switched on when the device is created.