# Board checklist (definition of done)

A new board or a new USB converter counts as **supported** in Sketchyard only when all points are met:

1. **Build:** board template/FQBN in Sketchyard, the build with the Sketchyard library passes.
2. **Flash from a computer** (Web Serial, or the drive for the Pico) – tested on real hardware.
3. **Flash from the phone** (Chrome for Android, WebUSB over OTG) – tested on real hardware.
   The USB chip (VID/PID) is mapped in `web/src/lib/usb/webusb.ts` (`USB_FILTERS`, `usbKind`), with a unit test in `server/test/webusb.test.ts`.
4. **Set up WiFi** (Improv over USB) on the phone and on the computer, if the board has WiFi.
5. **OTA** after the first flash, if the board has a network.
6. **Docs:** table in `tools/docs/pages/{de,en}/phone-flash.md` and the board list updated, CHANGELOG entry.

Anything that only works from a computer is listed in the docs as an explicit exception – with the hint “flash from a computer or download the firmware”.

## Known exceptions

| Board | Reason | Status |
|---|---|---|
| Arduino Leonardo, Micro (ATmega32U4) | avr109 bootloader (Caterina) with 1200 baud reset and a new USB ID – not implemented on the phone yet | backlog |
| Nano with the old bootloader (before Optiboot) | 57600 baud, old bootloader – burn Optiboot once | not planned |
