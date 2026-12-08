# Text LCD 16x2 (I2C)

A 1602 display with an I2C backpack (PCF8574, HW-061/FC-113). The sketch writes the uptime into
line 1; line 2 shows the outdoor temperature from Home Assistant or a counter. In Home Assistant
every line is a **text** (typing there writes the line) and the backlight is a **switch**.

**Pin table** (device → tab I/O) – filled in to match the board when the device is created:

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) | Setting |
|---|---|---|---|
| LCD | Text LCD (I2C) | SDA 21 / 6 / 4 (D2) / 4, SCL 22 / 7 / 5 (D1) / 5 | address 0x27, size 16x2 |

**Wiring:** the backpack needs **5 V** (at 3.3 V there is hardly any contrast). Its PCF8574 then
expects at least 3.5 V as high – more than an ESP/Pico gives. So SDA and SCL go through a 4-channel
level shifter with BSS138: LV to 3.3 V, HV to 5 V, GND common; LV1/LV2 to SDA/SCL of the board,
HV1/HV2 to SDA/SCL of the backpack. On an Arduino Uno/Nano/Mega no shifter is needed.
**Contrast:** turn the blue potentiometer on the backpack until the characters are visible – with
a fresh display often nothing is visible at first.

Address: 0x27 (PCF8574T) or 0x3F (PCF8574AT). If the log says "no answer", try the other one.
If the display stays empty although it answers: field *Backpack wiring* = alt (older mjkdz
backpacks).

**Line 2 from Home Assistant:** in the tab Blocks switch on *Values from Home Assistant* and add an
entity (e.g. `sensor.outdoor_temperature`) with the name `outside`. Without the block line 2 counts.

The display is written without waiting: `print()` only fills a buffer, `node.loop()` sends the
changed characters (about 0.4 ms per character at 100 kHz, a pass up to about 2.9 ms). Printing every pass does not flicker. Umlauts,
`°` and `µ` are converted (field *Character ROM*).

In code: `io.LCD.print(0, "Temp %d", t)`, `io.LCD.print(1, 12, "%4d", n)`, `io.LCD.clear()`,
`io.LCD.backlight(false)`, `io.LCD.online()`.

Blocks: *ha* is switched on when the device is created.