# MP3 player with DFPlayer Mini

A DFPlayer Mini plays MP3 files from a micro SD card and drives a small speaker directly. The device
talks to it over a UART (9600 baud) with its own short protocol and never waits for an answer.

**Pin table** (device → tab I/O) – filled in to match the board when the device is created:

| Name | Type | Pin (ESP32 / C3 / ESP8266 / Pico) | Setting |
|---|---|---|---|
| MP3 | DFPlayer | RX 26 / 6 / 14 (D5) / 1, TX 25 / 7 / 12 (D6) / 0, BUSY 4 / 3 / 13 (D7) / 2 | start volume 15 |
| TASTER | button | 27 / 10 / 5 (D1) / 14 | |

**Wiring:**

- DFPlayer VCC at **5 V**, GND at GND, 100–470 µF between VCC and GND close to the module.
- Board TX → **1 kΩ** → DFPlayer RX. Without the resistor there is often a hum and the 5-V module is
  driven from a 3.3-V pin.
- DFPlayer TX → board RX directly (3.3 V level).
- DFPlayer BUSY → BUSY pin (optional; LOW while it plays).
- Speaker (4–8 Ω, max. 3 W) at SPK1 and SPK2 – never one of them at GND.
- Button between the button pin and GND.

**SD card:** FAT32, files `/mp3/0001.mp3`, `/mp3/0002.mp3` … for `play(n)`; or folders
`/01/001.mp3` … for `playFolder(1, 1)`. The number in the file name counts, the rest of the name may
follow (`0001-doorbell.mp3`).

**Home Assistant:** set *Track* (and *Folder*, 0 = /mp3), then press *Play*. *Volume* (0–30) and *EQ*
are saved on the device. *MP3* is on while it plays. In an automation: `number.set_value` on Track,
then `button.press` on Play.

**In code:** `io.MP3.play(3)`, `io.MP3.playFolder(2, 15)`, `io.MP3.stop()`, `io.MP3.toggle()`,
`io.MP3.next()`, `io.MP3.volume(20)`, `io.MP3.playing()`, `io.MP3.doneCount()`, `io.MP3.error()`.

If the module does not answer after switching on (TX/RX swapped, no SD card, no 5 V), or a file is
missing, the log says so once.

Blocks: *ha* is switched on when the device is created.
