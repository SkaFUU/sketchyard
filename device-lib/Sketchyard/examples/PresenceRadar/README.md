# Presence with LD2410C radar

An HLK-LD2410C is a 24 GHz radar module: unlike a PIR it also notices people who sit or lie still
(breathing is enough). The device talks to it over a UART at 256000 baud with its own protocol (no
extra library) and never waits for an answer.

**Pin table** (device → tab I/O) – filled in to match the board when the device is created:

| Name | Type | Pin (ESP32 / C3 / Pico) | Setting |
|---|---|---|---|
| RADAR | LD2410C | RX 26 / 6 / 1, TX 25 / 7 / 0, OUT 27 / 5 / 2 | interval 1 s |
| LED | output | 4 / 10 / 25 | active high |

**Wiring:**

- Radar VCC at **5 V** (USB/VIN), GND at GND. At 3.3 V the module does not run reliably.
- Radar TX → board RX, radar RX → board TX (crossed). TX and OUT of the radar are 3.3 V – no divider.
- Radar OUT → OUT pin (optional; HIGH while someone is there, a little faster than the serial data).
- Flat side of the module into the room, nothing metal in front of it.

Not for ESP8266: SoftwareSerial is too slow for 256000 baud.

**Home Assistant:** the presence sensor (occupancy), *Moving* and *Still*, *Moving distance* and
*Still distance* in cm, and two settings of the radar: *Hold time* (0–3600 s, how long presence stays
on after the last detection) and *Max. gate* (2–8, one gate = 0.75 m). The radar stores both; the
device reads them about 1.5 s after start. Command 0060 sets moving gate = still gate: different values set in
the HLK app are aligned. A hold time above 3600 s from the HLK app shows as 3600 in Home Assistant.

**In code:** `io.RADAR.present()`, `io.RADAR.moving()`, `io.RADAR.still()`, `io.RADAR.movingCm()`,
`io.RADAR.stillCm()`, `io.RADAR.setHold(10)`, `io.RADAR.setMaxGate(4)`, `io.RADAR.ok()`.

If no data arrive for 3 s (TX/RX swapped, no 5 V), or the radar does not confirm a setting, the log
says so once.

Blocks: *ha* is switched on when the device is created.