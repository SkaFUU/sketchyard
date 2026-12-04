# Climate sensors and basement ventilation

The four sensor types of the pin table in one device. Each sensor is a row in the table (device →
tab I/O) – Sketchyard takes care of libraries, bus and HA entities. The code only contains the
values: `io.BASEMENT.humidity()`, `io.FLOW.temperature()`, `io.ROOM.pressure()` …

| Name | Sensor | Pin (ESP32 / C3 / ESP8266 / Pico) | in HA |
|---|---|---|---|
| FLOW | DS18B20, sensor 0 | 4 / 3 / 14 (D5) / 2 | temperature |
| RETURN | DS18B20, sensor 1 | like FLOW | temperature |
| BASEMENT | SHT3x, 0x44 | SDA 21 / 6 / 4 (D2) / 4, SCL 22 / 7 / 5 (D1) / 5 | temperature, humidity |
| ROOM | BME280, 0x76 | same bus | temperature, humidity, pressure |
| OUTDOOR | DHT22 | 27 / 10 / 12 (D6) / 3 | temperature, humidity |
| FAN | relay, active LOW | 26 / 4 / 13 (D7) / 6 | switch |

**Wiring**
- DS18B20: data with 4.7 kΩ to 3.3 V. Several sensors on one pin: "sensor number" 0, 1, … in the
  order of the bus search – or enter the ROM address (then swapping a sensor mixes nothing up).
- SHT3x and BME280 share SDA/SCL. Most boards already have the pull-ups.
- DHT22: data with 10 kΩ to 3.3 V (modules usually have it), can be read at most every 2 s.

**If a sensor is missing**, HA shows it as *unavailable* after three failed attempts; the device
asks again every few seconds and reports it as soon as it answers again. Nothing blocks the loop.

**Basement ventilation:** ventilating only dries the basement if outside there is *absolutely* less
water in the air. So the automatic calculates the absolute humidity (g/m³) from temperature and
relative humidity and switches the fan on when the basement is damper by `DIFF_ON` (1.5 g/m³), and
off below `DIFF_OFF` (0.5). When freezing (below `OUTDOOR_MIN_C`) and without readings it stays
off. Switch *Ventilation automatic* off in HA → fan only by hand.

Blocks: *ha* is switched on when the device is created; the pin table adds the sensor libraries.
