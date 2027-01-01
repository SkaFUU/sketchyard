# Block lora

Radio instead of WiFi: the device sends its Home Assistant entities encrypted over LoRa (SX1262) to a gateway, which passes them on to MQTT. Your code stays the same as on a WiFi device – `HaSensor`, `HaSwitch` and the pin table with **HA** work unchanged.

Device panel → tab **Blocks** → *LoRa* (device library 0.9.0 or newer). ESP32 boards with SX1262 only (e.g. Heltec Wireless Tracker). Needs the block *ha*; replaces the block *network* (both together are not possible in this version). *status* and *logs* do not go over the radio – too much airtime.

A second board with the block [lora_gateway](block-lora_gateway.html) brings the values to the broker – without a gateway the device sends into the void.

## Settings

| Setting | Meaning | Default |
|---|---|---|
| `key` | key of the device, 32 hex digits (16 bytes), **always as `!secret`** – one per device | – |
| `network` | instead of `key`: name of the gateway – key and radio values come from there ([derived keys](block-lora_gateway.html), device library 0.17.0 or newer) | – |
| `frequency` | frequency in MHz, must lie completely inside an EU868 sub-band | `869.525` |
| `bandwidth` | bandwidth in kHz: 62.5, 125, 250, 500 | `125` |
| `spreading_factor` | 7–12: higher = farther, but longer on air | `7` |
| `coding_rate` | `4/5` … `4/8` | `4/6` |
| `sync_word` | one byte; gateway and devices need the same | `0x12` |
| `tcxo` | TCXO voltage in volts, `0` = crystal without TCXO | `1.8` |
| `power` | transmit power in dBm, at most what the sub-band allows (869.4–869.65 MHz: 27 dBm, SX1262: 22) | `22` |
| `pins` | `nss`, `sck`, `mosi`, `miso`, `rst`, `busy`, `dio1` – only for other boards | Heltec Wireless Tracker |
| `cmd_reserve_pct` | share of the airtime budget kept for answers to commands from HA, 0–50 % (device library 0.20.0 or newer) | `20` |
| `poll_s` | how often (in s) the device asks for commands when it sends nothing else, 0–3600, `0` = off (1.3.0 or newer) | `5` |
| `assume_state` | `true`: switches in HA do not jump back while a command is on its way (1.3.0 or newer) | `false` |

The limit for `power` applies to the **radiated** power (ERP): transmit power + antenna gain − cable loss. An antenna with gain (in dBd, i.e. over a dipole) counts – with 3 dBd gain in the 14 dBm sub-band at most `power: 11`. The app only checks the transmit power; it does not know the antenna.

```yaml
sketchyard:
  version: 0.9.0
  lora:
    key: !secret lora_key_tracker
  ota: true
  ha: true
```

You don't have to make up the key: if you choose none in the block, the app creates `lora_key_<device>` with a random value when saving (32 characters of 0–9 and a–f; an existing one stays unchanged). **Settings → Secrets → Generate randomly** does the same by hand, also for OTA passwords. For devices in the app the gateway takes the same key by itself. Never write it into the device file – the app refuses plain text. The key is stored in the firmware like the WiFi password: whoever holds the device and reads out the flash can read it.

If the gateway has *Derived keys* switched on, a device can do without its own key: pick "derived from gateway …" under *Key source* (`network: <gateway>`). The app computes the key when building; the device then needs no entry in the gateway's list. A different device name gives a different key – flash it again after renaming. Such a device always gets the HA device ID `sketchyard_<name>` – the gateway enforces it, the field in block *ha* is fixed. Details in the [block lora_gateway](block-lora_gateway.html).

## Airtime (duty cycle)

In EU868 a device may only send part of the time per sub-band – in the default sub-band 869.4–869.65 MHz **10 %** (6 minutes per hour), in the others 1 % or 0.1 % (863–865 MHz: 0.1 %). Sketchyard calculates the airtime of every packet and does not send when the budget of the last hour is used up; the values then wait in the queue (new values of the same entity replace older ones). Outside an EU868 sub-band the app does not even build. The used airtime survives restarts – even a device that keeps crashing and restarting stays within the budget.

Values that come up within 2 s go in one packet. After each packet the device listens 1.5 s for commands from the gateway (switches, numbers from HA).

**So a switch in HA only takes effect with the device's next packet.** From device library 1.3.0 (device **and** gateway) a device that is awake asks by itself every 5 seconds – so the command arrives within seconds. With an older gateway it takes until the device sends something again. Until then HA shows the old state; the new one appears as soon as the device confirms it. If the same switch is switched several times in between, only its last command arrives; commands to different switches all arrive – up to 6 per device, the gateway drops any more. 
**What matters, what doesn't? (1.3.0)** Commands always come first: the changed state goes out at once, measured values wait. This is how you set it:

- **Commands faster or more economical:** *Ask for commands every (s)*. The polls use at most a quarter of the airtime; if that is not enough (high spreading factor, 1 % band, many devices on one gateway), the device asks less often by itself. If the gateway does not answer, it only asks about every 30 s. Devices with deep sleep ask once per wake-up.
- **Switches do not jump back:** checkbox in the block lora. HA shows a command as the new state at once. The device reports the real state again every 5 minutes – if the command never arrived, the display is right again after that. Not for covers (`HaCover`) and locks (`HaLock`): there only the real state counts. In the code per entity with `setOptimistic(true/false)`.
- **Measured values less often:** *Min. interval* and *Deadband* in the pin table, see below.

**Confirmation (device library 0.15.0 on device and gateway):** the gateway confirms every packet. If the confirmation is missing, the device sends the same packet again right away – at most 3 times in all, and only within the airtime budget. Commands stay at the gateway until the device confirms them: 5 quick tries, then every 30 s, 60 minutes at most (adjustable in the [block lora_gateway](block-lora_gateway.html#commands-from-home-assistant); before 1.3.0 only 5 tries). A repeat costs as much airtime as the first packet. With an older gateway or device everything works as before, without confirmation.

**Command reserve (0.20.0):** measured values use at most 80 % of the budget (`cmd_reserve_pct`, default 20 %). The rest stays free, so a switch from HA still gets its answer when the budget is nearly used up. The short polls that keep the device online at the gateway while the budget is used up also come out of this reserve. So with SF11 or SF12 in a band with 1 %, **leave it at 20 %**: below 12 % Home Assistant shows the device offline again and again as soon as the measured values use up the budget. With `0` this can happen at any spreading factor.

**Bands with 0.1 % (e.g. 863–865 MHz):** with the block *ha* use only SF7 to SF9. From SF10 a Home Assistant entry does not fit into the airtime of one hour (3.6 s) – the entries never get finished and no values arrive. Even with SF9 it takes long until all entries are there.

**Fewer packets (0.20.0):** in the pin table, rows with **HA** and a number value have the fields *Deadband* and *Min. interval (s)*. Deadband: a new value is only sent when it differs by at least that much from the last one sent. Min. interval: at most every so many seconds. Held values are not lost – the newest goes out later (after the interval, with deadband only after 5 minutes, and before deep sleep). Both are empty by default; on LoRa devices the field shows a suggestion. In your own code: `setDeadband()` and `setMinInterval()` on `HaSensor`.

**Deep sleep:** from 0.15.0 a LoRa device can sleep with the block *sleep* – see [Block sleep](block-sleep.html#with-lora).

## Security

Every packet is encrypted and signed with AES-CCM and carries a counter. The gateway drops packets with a wrong key or an old counter (replay), and the device does the same with commands. The counter survives restarts (in flash, written only every 64 packets). If the flash is erased, the counter starts again – with a new random number (epoch), so nothing repeats that would weaken the encryption. The gateway then accepts the device again, shows the restart as a diagnosis and drops old recordings.

**Protocol version 2 (0.20.0):** every packet carries the network ID of its gateway. The gateway drops packets of other LoRa networks before decrypting them, so neighbouring networks no longer get in the way. The app computes the network ID when building – a device with 0.20.0 can only be built in the app. **Update the gateway first**, then the devices; the app refuses a 0.20 device on an older gateway. Home Assistant keeps the devices and their history. Details in the [block lora_gateway](block-lora_gateway.html#network-id-0-20-0).

## Failed starts and safe mode

Without network there is no OTA window and no flashing over the network (USB only). Watchdog, failed-start counter and safe mode still run – even without the block *ota*. After 3 failed starts in a row the device starts in **safe mode**: your code does not run and the radio **stays silent** (the chip sleeps, nothing is sent). Safe mode ends with power off/on or new firmware over USB. 60 s without a crash reset the counter.

## In Home Assistant

The same entities as over WiFi, plus as diagnostics:

| Entity | Meaning |
|---|---|
| *LoRa airtime used* | airtime used in the last hour in % of the budget – at 100 % the device waits |
| *LoRa rejected downlinks* | dropped commands (wrong key, replay) |
| *LoRa repeated packets* | packets sent again because the confirmation was missing (0.15.0) |
| *LoRa lost packets* | packets given up – no confirmation after 3 sends, or no airtime for a repeat; with deep sleep also values not sent before sleeping (0.15.0) |

Last seen, RSSI, SNR and packet loss are reported by the gateway, from 0.15.0 also *LoRa repeated packets* (answers sent again) and *LoRa commands lost* (dropped without confirmation because their time was over).

## In your code

Nothing special – the same code as over WiFi. A GPS tracker with a *GPS* row (checkbox **HA**) in the pin table:

```ino io=gnss
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSensor speed("speed");

uint32_t last = 0;

void setup() {
  node.begin();
  speed.setName("Speed");
  speed.setUnitOfMeasurement("km/h");
}

void loop() {
  node.loop();  // also sends the position (pin table, HA checkbox)
  if (millis() - last > 60000 && io.GPS.valid()) {  // once a minute is enough – airtime
    last = millis();
    speed.setValue(io.GPS.speedKmh());
  }
}
```

Only send what is needed: one value per minute is a lot for LoRa. On the first connect the device sends the description of all entities (a few seconds of airtime).

| Call | Meaning |
|---|---|
| `node.lora().airtimePermille()` | airtime used in ‰ of the budget |
| `node.lora().waiting()` | true while the budget is used up |
| `node.lora().lastRssi()`, `lastSnr()` | reception of the last command from the gateway |
