# Block ota

Updates over the network – and the safety net that keeps a device reachable when new firmware misbehaves.

Device panel → tab **Blocks** → *OTA + safe mode*. New devices get it switched on.

## What happens at every start

1. `node.begin()` sets all outputs of the pin table to their idle level.
2. **OTA window:** for the first **30 s** only network and OTA run – your `setup()` code after `node.begin()` has not started yet. So you can flash a fix even if your own code hangs right at the start. Nothing from your code switches during this time: a presence switch or thermostat reacts only about 30 s after a start, and the outputs stay at their idle level until then. Set `window_s` for a shorter window.
3. Then your code runs.

| Setting | Meaning | Default |
|---|---|---|
| `window_s` | length of the OTA window in seconds | 30 |
| `watchdog_s` | restart when `loop()` does not come back for this long | 8 |
| `safe_boots` | failed starts in a row until safe mode | 3 |

A restart counts as a **failed start** if the device had not run for 60 s with network before. After `safe_boots` failed starts it stays in **safe mode**: your code does not run, all outputs stay at their idle level; network, status and OTA work. Flash a fixed version – or click **Start normally** in the workspace to try again. Unplugging and plugging in again (power on) also ends safe mode.

Safe mode switches **all** outputs off – including the supply from the hardware profile (Vext), and with it display and GPS. This is intended: a dark display can mean safe mode; *Last restart* and the problem sensor in [status](block-status.html) show it.

Which restart counts:

| Reason | Counts as failed start? |
|---|---|
| Power on | no – resets the counter |
| Crash, watchdog, brownout (voltage drop) | yes |
| `ESP.restart()` / `rp2040.reboot()` from your code | yes – use `node.restart()` for an intended restart |
| `node.restart()`, restart command, after OTA, after new Wi-Fi | no – resets the counter |
| Restart after a long time without network | no – the counter stays; safe mode stays (it ends with **Start normally**, the restart command, power on or new firmware) |
| Opening the monitor (USB) and reset button | per chip, see below |

Monitor and reset button only don't count where the chip reports the reason reliably:

| Chip | Opening the monitor (USB) | Reset button |
|---|---|---|
| ESP32-S3, -C3, -C6 (USB directly on the chip) | does not count (reason "USB") | does not count |
| ESP32, ESP32-S2 with USB-serial converter | does not count (the chip reports it like power on) | does not count |
| ESP8266 | counts (reason not reliably distinguishable) | counts |
| RP2040, RP2350 (Pico) | opening the monitor does not restart | counts (reason not reliably distinguishable) |

This does not change the rollback after OTA (below): new firmware stays unverified until it has had network – even if the monitor or reset button restart it in between.

**ESP32:** if new firmware crashes before it has been up with network for 60 s, the bootloader starts the previous firmware again (rollback).

**LoRa gateway (ESP32):** new firmware only counts as good once WiFi, the MQTT broker and the radio chip are all up at the same time. If that does not happen within 5 minutes (`SY_LORA_GW_VERIFY_S`, default 300), it logs the reason and starts the previous firmware again. Until then the gateway accepts no further OTA and is not visible via mDNS either – flashing then reports “Gateway is still checking the last update, please wait up to 5 min”; try again after at most 5 minutes. So if the broker is gone for more than 5 minutes during an update, the gateway falls back to the previous firmware on purpose; just flash again afterwards. A restart (command, safe mode) or power loss during this time also leads back to the previous firmware.

## Flashing

- In the app: **Build**, then **Flash**. Address and password: device panel → tab **Definition** → OTA (`<device>.local` works on most networks).
- From Home Assistant: the **Firmware** entity offers *Install* when the last build is newer than the running version – same checks as in the app.
- **Protected** devices (shutters, heating …): flashing only in the app after typing the device name; Home Assistant shows the version but offers no *Install*.

The OTA password comes from the device definition (`ota: password: !secret ota_password`); the sketch gets it automatically as `SKETCHYARD_OTA_PASSWORD`.

**Changing the password works over the air:** change the secret, **Build**, **Flash**. The device only accepts the password inside its running firmware – so Sketchyard remembers which password is in which build, logs in with the previous one and transfers the new firmware carrying the new one. Until the device reports back with the new firmware, the overview shows **Password change pending**; if a password is rejected, Sketchyard tries the other known one. If Sketchyard does not know the password on the device (e.g. flashed with the Arduino IDE before), enter it in the flash dialog under **Previous OTA password (only if changed)** – it is only used for logging in. After restoring a backup only the password from the definition applies again (the mapping is not part of the backup).

During an update all outputs of the pin table go to their idle level and pulse counters are saved to flash. After the update the device restarts with the new firmware.

## In code

| Call | Meaning |
|---|---|
| `SY_MARK("filling")` | remember a position – after a watchdog reset, *Last restart* shows it, e.g. `watchdog (filling)` |
| `node.feed()` | feed the watchdog when something takes long once |
| `node.safeMode()` | true in safe mode (your code does not run then – useful only in modules shared with other sketches) |
| `node.resetReason()`, `node.lastMark()` | reason of the last restart and the last mark |
