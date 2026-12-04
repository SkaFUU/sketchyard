# Block ota

Updates over the network – and the safety net that keeps a device reachable when new firmware misbehaves.

Device panel → tab **Blocks** → *OTA + safe mode*. New devices get it switched on.

## What happens at every start

1. `node.begin()` sets all outputs of the pin table to their idle level.
2. **OTA window:** for the first **30 s** only network and OTA run – your `setup()` code after `node.begin()` has not started yet. So you can flash a fix even if your own code hangs right at the start.
3. Then your code runs.

| Setting | Meaning | Default |
|---|---|---|
| `window_s` | length of the OTA window in seconds | 30 |
| `watchdog_s` | restart when `loop()` does not come back for this long | 8 |
| `safe_boots` | failed starts in a row until safe mode | 3 |

A start counts as **failed** until the device has run for 60 s with network. After `safe_boots` failed starts it stays in **safe mode**: your code does not run, all outputs stay at their idle level; network, status and OTA work. Flash a fixed version – or click **Start normally** in the workspace to try again.

The restart after a long time without network does not count as a failed start – a router outage does not put the device into safe mode. It does not end an existing safe mode either – that only ends with **Start normally**, the restart command, unplugging and plugging in again, or new firmware.

**ESP32:** if new firmware crashes before it has been up with network for 60 s, the bootloader starts the previous firmware again (rollback).

## Flashing

- In the app: **Build**, then **Flash**. Address and password: device panel → tab **Definition** → OTA (`<device>.local` works on most networks).
- From Home Assistant: the **Firmware** entity offers *Install* when the last build is newer than the running version – same checks as in the app.
- **Protected** devices (shutters, heating …): flashing only in the app after typing the device name; Home Assistant shows the version but offers no *Install*.

The OTA password comes from the device definition (`ota: password: !secret ota_password`); the sketch gets it automatically as `SKETCHYARD_OTA_PASSWORD`.

During an update all outputs of the pin table go to their idle level and pulse counters are saved to flash. After the update the device restarts with the new firmware.

## In code

| Call | Meaning |
|---|---|
| `SY_MARK("filling")` | remember a position – after a watchdog reset, *Last restart* shows it, e.g. `watchdog (filling)` |
| `node.feed()` | feed the watchdog when something takes long once |
| `node.safeMode()` | true in safe mode (your code does not run then – useful only in modules shared with other sketches) |
| `node.resetReason()`, `node.lastMark()` | reason of the last restart and the last mark |
