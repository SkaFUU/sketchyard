# sy-ext – extension board over UART

An Arduino Nano, Uno, Pro Mini or Mega 2560 running the **sy-ext** firmware gives an ESP32/ESP8266/RP2040
more pins: inputs, buttons, outputs, relays, PWM, analog, plus servo, DS18B20, stepper and LED strip (WS2812).
Add a row **extension board** to the pin table (e.g. `EXT1`) and pick `EXT1.D5` or `EXT1.A0` as the pin in
the other rows.

## Installing the firmware

**In Sketchyard:** open the device → Flash → USB → "On the server computer" → Search ports →
section **Extension board (sy-ext)** → choose the board → **Flash extension board**.
Without USB on the server (e.g. Home Assistant): **Download HEX** and flash it with the Arduino IDE or avrdude.

- **Optiboot bootloader required.** Nano: "ATmega328P" in the Arduino IDE, not "ATmega328P (Old Bootloader)".
  The old bootloader loops after a watchdog reset – not supported. Pro Mini clones often ship the old
  bootloader: burn Optiboot once via ISP (e.g. "Burn Bootloader" with board "Arduino Uno").
  The Mega 2560 is not affected.
- Unplug the wire at **D0 (RX)** while flashing, otherwise the ESP disturbs the upload. Still "not in sync"?
  Disconnect the main controller from power while flashing (seen on an ESP32-C3).
- Sketchyard refuses ports that are not connected and the port where a **protected** device was last
  flashed over USB. It only knows ports used for flashing from Sketchyard – a controller flashed elsewhere
  (e.g. with the Arduino IDE) is not recognised: check the port before flashing.

## Wiring

| Extension board | ESP |
|---|---|
| TX (D1) | via voltage divider to RX |
| RX (D0) | via 220 Ω to TX |
| GND | GND (common ground, required) |

- **Divider 5 V → 3.3 V:** 1 kΩ from the Nano TX to the ESP RX, from there 2 kΩ to GND
  (2 kΩ = two 1 kΩ in series). Not needed on the Pro Mini 3.3 V.
- **220 Ω in ESP TX → D0:** on the Nano/Uno the USB converter (CH340/16U2) sits on D0 through 1 kΩ; the
  resistor protects both sides while USB is plugged in as well.
- Baud: 115200, Pro Mini 3.3 V / 8 MHz: 57600 (Sketchyard sets it).
- Power servos, steppers and LED strips **from their own supply**, not from the board's 5 V pin – connect
  ground only.

## Limits per board

| | Nano / Uno / Pro Mini | Mega 2560 |
|---|---|---|
| Servos | 4 | 8 |
| DS18B20 | 4 | 8 |
| Steppers | 2 | 2 |
| LED strips | 2, at most 100 LEDs together | 2, at most 500 LEDs together |
| PWM while a servo runs | not on D9/D10 | not on D44–D46 |
| Analog only | A6, A7 (Nano/Pro Mini) | – |

Sketchyard checks these limits in the pin table.

## Safety

- If the extension board loses the connection for 2 s, outputs go to their safe level (normally off), PWM to 0,
  steppers stop (EN switched off) and LED strips go dark. Servos get no more pulses and go limp – a load on a
  servo needs its own brake or self-locking gear.
- In Home Assistant the extension board row shows two diagnostic entities: **online** and **firmware**.
- The extension board is not a safety component: emergency stop and interlocks belong in hardware.
