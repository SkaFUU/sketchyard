# Port expander PCF8574

A PCF8574 module adds 8 pins over I2C. Here P0 drives an LED (a switch in Home Assistant) and a
push button on P3 toggles it.

**Pin table** (device → tab I/O) – filled in to match the board when the device is created:

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) | Setting |
|---|---|---|---|
| EXP | PCF8574 | SDA 21 / 6 / 4 (D2) / 4, SCL 22 / 7 / 5 (D1) / 5 | address 0x20, INT optional |
| LED | output | EXP.0 | active LOW, a switch in HA |
| BUTTON | button | EXP.3 | to GND |

**Wiring:** module VCC at **3.3 V** (not 5 V – its pull-ups put SDA/SCL on VCC). LED: 3.3 V → 330 Ω
→ anode, cathode → P0. Push button between P3 and GND, no resistor needed.

The channels can only pull low with force; high gives about 0.1 mA. So connect loads against VCC
and keep *active LOW*. Pull-down, PWM and counters are not possible on expander pins.

**Address:** jumpers A0–A2 all at GND = 0x20. A PCF8574**A** answers at 0x38 – change the address
in the table. Without INT the device polls the module every 20 ms. If the module drops off the bus,
the log says so once; when it is back, the outputs are written again.

Blocks: *ha* is switched on when the device is created.
