# Analog level with calibration

An analog sensor measures the level of a tank (water, rain water, heating oil …). Home Assistant
shows it in percent. The conversion raw value → % is set **in HA**, without flashing again.

**Pin table** (device → tab I/O): row `LEVEL`, type *analog*, pin 32 (ESP32, ADC1 – works with
WiFi) / 1 (C3) / A0 (ESP8266) / 26 (Pico, ADC0). Filter 0.8 (calm value), measure every 500 ms.

**Calibrate** (in HA under *Configuration* of the device)
1. Tank empty (or sensor in the air) → press **Now empty**.
2. Tank full → press **Now full**.

The device averages 32 readings and enters the raw value in *Raw value empty* / *Raw value full*.
The numbers can also be typed in by hand. They are stored at the broker and come back after every
restart. The current raw value is next to them as the diagnostic sensor *Raw value*.

**In the code:** `io.LEVEL.setScale(raw_empty, raw_full, 0, 100)` changes the scaling at run time;
the start scaling comes from the table. `analogRead(LEVEL)` still works – the name is also the GPIO
number.

**Wiring**
- Voltage sensor 0–3.3 V directly to the pin. More than 3.3 V via a voltage divider.
- 4–20 mA sensor: resistor 150 Ω from the pin to GND, sensor in the line → 0.6–3.0 V.
- ESP8266: depending on the board A0 measures 0–1 V (bare chip) or 0–3.2 V (NodeMCU, D1 mini).

Blocks: *ha* is switched on when the device is created.
