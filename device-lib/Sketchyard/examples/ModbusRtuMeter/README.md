# Energy meter over Modbus RTU (RS485)

Reads two values from an energy meter on the RS485 bus and sends them to Home Assistant. Both rows
use the same RX/TX pins and share one RS485 converter: they ask one after the other, never at the
same time, and `loop()` never waits for the answer. Only sending the request holds it briefly: on the
ESP8266 (SoftwareSerial) and on the Pico with a DE pin about 9 ms per request at 9600 baud, not on the ESP32.

**Pin table** (device → tab I/O) – filled in to match the board when the device is created:

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) | Setting |
|---|---|---|---|
| LEISTUNG | Modbus RTU | RX 26 / 6 / 14 (D5) / 1, TX 25 / 7 / 12 (D6) / 0, DE 27 / 3 / 13 (D7) / 2 | input 12, f32, W |
| ENERGIE | Modbus RTU | same pins | input 342, f32, kWh, every 10 s |

Baud rate 9600, frame 8N1 and unit ID 1 are the defaults – set them as in the meter.

**Wiring:**

- Converter *RO* → RX pin, *DI* → TX pin, *DE* and *RE* bridged → DE pin.
- Blue MAX485 modules need 5 V: then RO through a voltage divider (1 kΩ from RO, 2 kΩ to GND) to the
  RX pin. DI and DE work with 3.3 V directly.
- *A* to A, *B* to B of the meter (twisted pair). Long lines: 120 Ω between A and B at both ends.

**Home Assistant:** *Leistung* (W) and *Energie* (kWh). They become *unavailable* only after 3
failed queries in a row; the log says why (no answer, CRC errors, exception, bus busy/noise).

**In code:** `io.LEISTUNG.value()`, `io.LEISTUNG.ok()`, `io.LEISTUNG.exception()`, `io.LEISTUNG.errors()`.

Blocks: *ha* is switched on when the device is created.