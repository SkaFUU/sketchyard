# Sensor modules (bundled)

Four common sensors come as modules with Sketchyard (*Settings → Own modules*: source *bundled*). They use the
same format as an [own module](own-modules.html) – a good example if you write your own.

| Type | Measures | Bus / pins | Values |
|---|---|---|---|
| **BMP180 / GY-68** | temperature, air pressure | I2C, address 0x77 | `t()` °C, `p()` hPa |
| **ADS1115** | 4 analog inputs, 16 bit | I2C, 0x48–0x4B | `a0()` … `a3()` V |
| **MPU-6050 / GY-521** | acceleration, rotation, chip temperature | I2C, 0x68 / 0x69 | `ax()` `ay()` `az()` g, `gx()` `gy()` `gz()` °/s, `t()` °C |
| **HC-SR04** | distance 2–400 cm | TRIG (output), ECHO (input with interrupt) | `cm()` |

None of them needs an extra library. They measure without `delay()`: the loop, buttons and Home Assistant keep
running while the sensor works.

## Boards

ESP32, ESP32-C3, ESP32-S3, ESP8266 and the Pico with RP2040 (e.g. Pico W). Uno and Mega have no pin table with modules.

## In the pin table

Device panel → tab **I/O** → **+ Row** → type, then the pins (SDA/SCL for I2C) and for I2C the address. Several
I2C sensors share the same SDA/SCL pair. One row is **one chip**: two rows with the same address on the same bus
are an error in the pin table. In the device file the address is a number (0x49 = `73`); without it the first address of the type applies.

```json
{ "name": "BARO", "type": "bmp180", "pin": 8, "pin2": 9, "ha": true },
{ "name": "ADC", "type": "ads1115", "pin": 8, "pin2": 9, "gain": "4.096", "ha": true },
{ "name": "IMU", "type": "mpu6050", "pin": 8, "pin2": 9 },
{ "name": "LEVEL", "type": "hc_sr04", "pin": 4, "pin2": 5, "ha": true }
```

## In the sketch

```cpp
if (io.BARO.ok()) node.log(SyLevel::Info, "%.1f °C %.1f hPa", io.BARO.t(), io.BARO.p());
float v = io.ADC.a0();      // NAN without a valid value
float z = io.IMU.az();      // lying flat ≈ 1 g
float d = io.LEVEL.cm();    // NAN when nothing is in range
```

Every value is `NAN` until the first valid measurement and after three errors in a row – never 0. `ok()` says
whether the sensor answers.

## Home Assistant

With **HA** on, each value of the row becomes its own sensor: `baro_t`, `baro_p`, `adc_a0` … `adc_a3`, `imu_ax`
… `imu_t`, `level`. HA is switched per row: the MPU-6050 gives 7 entities – if you only use its values in the
sketch, leave HA off for that row. Without a valid value an entity is *unavailable*.

## Notes per sensor

- **BMP180:** pressure at the sensor, not reduced to sea level. Measures every 10 s by default.
- **ADS1115:** the address is set with the ADDR pin (GND 0x48, VDD 0x49, SDA 0x4A, SCL 0x4B). *Range* is the
  full scale: 4.096 V fits 3.3 V inputs, 6.144 V with a 5 V supply. An input must never go above the supply
  voltage + 0.3 V, whatever the range. A channel at the end of the range gives `NAN`, the others stay valid.
- **MPU-6050:** ±2 g and ±250 °/s. AD0 to 3.3 V → address 0x69. `t()` is the chip temperature, a few degrees
  above the air. Labels on the board: XDA/XCL and INT are not used.
- **HC-SR04:** VCC to **5 V**. ECHO gives 5 V, and ESP32, ESP8266 and Pico are not 5 V tolerant: put a voltage
  divider on ECHO (1 kΩ in series, 2 kΩ to GND) or use the 3.3 V version (HC-SR04P, RCWL-1601). ECHO needs a pin
  with interrupt – on the ESP8266 not GPIO16 (D0); the pin table reports it. At least 60 ms between two
  measurements (default 200 ms). Nothing in range gives `NAN` without an error; no echo at all counts as an error.
