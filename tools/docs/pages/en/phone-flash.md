# Flashing from the phone

With **Chrome for Android** you can flash a board right from the phone – no computer needed. The board is connected to the phone with a USB OTG cable (or a USB-C to USB-A adapter). Chrome on Android shows no serial ports (Web Serial), so Sketchyard talks to the board over **WebUSB**. This happens by itself as soon as the page is open on an Android phone.

## What you need {#voraussetzungen}

- Chrome for Android (other browsers on the phone cannot do WebUSB).
- Sketchyard over **HTTPS**: open Home Assistant via its HTTPS address (Nabu Casa, own certificate or Tailscale `https://…ts.net`). With [Docker](docker.html#usb): a reverse proxy with HTTPS (e.g. Caddy) in front of Sketchyard. It does not work over `http://`.
- A USB OTG cable or adapter and a USB **data** cable.
- Keep the screen on: Sketchyard keeps it awake while flashing. Do not switch to another app until “done” appears.

## Which boards {#boards}

| Board | USB on the board | From the phone |
|---|---|---|
| ESP32-C3, ESP32-S3 | USB directly on the chip | works (tested) |
| ESP8266 (NodeMCU, D1 mini) | CH340 | works (tested) |
| Raspberry Pi Pico 2 / Pico 2 W | USB directly on the chip | works (tested) |
| ESP32-C6 | USB directly on the chip | same way as C3/S3, untested |
| Classic ESP32 | CH340 | same way as ESP8266, untested |
| Raspberry Pi Pico / Pico W (RP2040) | USB directly on the chip | works (tested) |
| Boards with CH343/CH9102 (e.g. newer ESP32 DevKits) | USB-serial converter that shows up as USB CDC | same path as C3/S3, untested. If the automatic reset fails: BOOT button (see below) |
| Boards with CP2102/CP210x, FTDI | USB-serial converter | does not work – the browser has no driver for it. Flash from a computer |
| Arduino Uno, Mega, Nano (AVR) | – | not supported. Flash from a computer or download the firmware |

Which converter the board has is usually printed on the small chip next to the USB socket.

## How it works {#ablauf}

1. Plug the board into the phone with the OTG cable.
2. Device panel → tab **Firmware** → **Flash via USB** (if asked: *Via the browser*) → **Start flashing**.
3. Chrome asks for the board – pick it. Chrome remembers the permission for this board.
4. ESP: Sketchyard writes the firmware and checks it (MD5). If the first connection fails because the board is just re-connecting, Sketchyard tries a second time by itself.
   It only takes the board by itself if it is clearly the same one. If several boards of the same kind are plugged in, **Choose the board** appears.
   Before writing, Sketchyard compares the chip and its ID with the first connection. If they differ, it stops without writing.
5. Afterwards *Set up WiFi* (Improv) works over the same cable, as on the computer.

## Pico on the phone {#pico}

On the computer the Pico is written as a drive. That is not possible on the phone – there Sketchyard writes the firmware directly through the Pico's BOOTSEL interface (PICOBOOT):

1. **Start flashing** and pick the Pico. It restarts in BOOTSEL mode (1200 baud reset).
2. In BOOTSEL mode the Pico is a different device for Chrome. **Only the first time** (or when more than one Pico in BOOTSEL mode is plugged in) the button **Choose the board** appears – tap it and choose **RP2 Boot** (Pico) or **RP2350 Boot** (Pico 2).
3. Sketchyard writes the firmware, **reads it back to check it** and restarts the Pico.

New Pico, or a program without arduino-pico on it? Hold *BOOTSEL*, plug in USB, then **Start flashing** and choose “RP2 Boot” / “RP2350 Boot” right away.

Sketchyard erases and writes only the 4 KB sectors of the flash that occur in the firmware file; parts of them the file does not cover are filled with 0xFF. All other sectors stay untouched. If the read-back differs, Sketchyard stops with the address and does **not** restart the Pico – it stays in BOOTSEL mode, just flash again.

## If it does not work {#probleme}

- *This browser cannot flash via USB*: not Chrome, or not an HTTPS address (see above).
- Board missing from the list: check the data cable and the OTG adapter; some phones only enable OTG in the settings.
- *This USB chip … cannot be used from the phone*: CP210x or FTDI – flash from a computer.
- ESP32 without auto reset (also with CH343/CH9102 if *No ESP chip found* appears): hold *BOOT*, press *RESET*, release *BOOT*, then flash.
- The log of a CH340 board shows *Flash ID: 0* and *WARNING: Failed to communicate with the flash chip*: harmless. What counts is the MD5 check at the end (*Hash of data verified*).
- Stopped in the middle (screen off, app switched): just flash again. An ESP starts with the old firmware or none, a Pico stays in BOOTSEL mode – both can simply be written again.
