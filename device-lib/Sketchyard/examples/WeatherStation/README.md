# Weather station with BME280 and LCD

A BME280 (temperature, humidity, pressure) and a text LCD with an I2C backpack (PCF8574,
HW-061/FC-113) share one I2C bus. The display shows:

| Line | 16x2 | 20x4 |
|---|---|---|
| 1 | `21.4°C  45%` | same |
| 2 | `1013.2hPa +1.4` – pressure and its change over 3 hours | same |
| 3 | – | `Dew point 9.1°C` |
| 4 | – | `Min 12.1 Max 23.4` since midnight, or `Up 0d 03:12` without a valid clock |

The change over 3 hours appears 3 hours after the start (before that only the pressure). Rising
pressure usually means better weather, more than about 3 hPa falling in 3 hours means worse weather.
If the BME280 does not answer, the display says *Sensor missing* – never old numbers.

**Pin table** (device → tab I/O) – filled in to match the board when the device is created:

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) | Setting |
|---|---|---|---|
| WEATHER | BME280 | SDA 21 / 6 / 4 (D2) / 4, SCL 22 / 7 / 5 (D1) / 5 | address 0x76 |
| LCD | Text LCD (I2C) | same SDA/SCL | address 0x27, size 16x2 |

For a 2004 display only change *Size* to 20x4. If the log says "LCD 0x27: no answer", the backpack
probably has the address 0x3F (PCF8574AT) – change the address of the row LCD in the pin table. The
I2C scan in the log shows which addresses answer. A BME280 at 0x77: change the address of WEATHER.

**Wiring:** the button *Wiring* in the tab I/O draws the plan for your board. In short: the LCD
backpack at **5 V**, SDA and SCL through a 4-channel level shifter with BSS138 (LV to 3.3 V, HV to
5 V, GND common; LV1/LV2 to SDA/SCL of the board, HV1/HV2 to SDA/SCL of the backpack). The BME280
stays on the **3.3 V side**: VCC to 3.3 V, SDA/SCL to the same board pins as LV1/LV2. **Contrast:**
turn the blue potentiometer on the backpack until the characters are visible.

Without a level shifter (stopgap only): the backpack at 3.3 V and SDA/SCL directly – often works,
but with weak contrast and outside the PCF8574 specification.

**Home Assistant:** temperature, humidity and pressure come from the pin table; the sketch adds
*Dew point* and *Pressure trend 3 h* (hPa, > 0 = rising). Both are sent every minute and become
*unavailable* at once when the sensor is missing; the trend also during its first 3 hours. The LCD
lines are texts and the backlight a switch, as in the example *Text LCD 16x2*.

**Min/max** needs the block *time* (switched on when the device is created) and a valid clock;
it starts again at midnight. Without a clock line 4 shows the uptime.

Blocks: *ha* and *time* are switched on when the device is created.

ESP32-C3: this example fills about 86 % of the flash, so little room is left for your own additions.
