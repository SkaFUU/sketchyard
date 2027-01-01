# Block lora_gateway

The gateway receives the radio packets of the devices with the block [lora](block-lora.html), checks and decrypts them and passes them on 1:1 to the MQTT broker – as if they came over WiFi. Every radio device appears in Home Assistant as its **own device** ("via" the gateway). Commands from Home Assistant (switches, numbers …) go back as soon as the device reports next.

Device panel → tab **Blocks** → *LoRa gateway* (device library 0.9.0 or newer). ESP32 boards with SX1262 and WiFi only (e.g. Heltec Wireless Tracker). Needs the blocks *network* and *ha*; *lora* and *lora_gateway* together on one board are not possible.

## Settings

| Setting | Meaning | Default |
|---|---|---|
| `devices` | list of radio devices, at most 16: `name` (as in the app) and `key` | – |
| `devices[].key` | key of the device as `!secret` – leave empty if the device exists in the app (the app then takes its key) | from the device |
| `frequency`, `bandwidth`, `spreading_factor`, `coding_rate`, `sync_word` | as in the block [lora](block-lora.html) – **must be the same on gateway and devices** | as lora |
| `tcxo`, `power`, `pins` | as in the block lora, for the gateway's board | Heltec Wireless Tracker |
| `net_key` | network key for derived keys (see below) as `!secret` (32 hex digits), device library 0.17.0 or newer | off |
| `net_id` | only without `net_key`: network ID 1–65535, set by the app once (0.20.0) – don't change it by hand | automatic |
| `cmd_valid_min` | how long (in minutes) the gateway repeats a command the device does not confirm, 0–10080, `0` = without limit (1.3.0 or newer) | `60` |

```yaml
sketchyard:
  version: 0.9.0
  network:
    type: wifi
    ssid: !secret wifi_ssid
    password: !secret wifi_password
  lora_gateway:
    devices:
      - name: tracker          # exists in the app: key and radio values from there
      - name: buoy
        key: !secret lora_key_buoy
  ota: true
  ha: true
```

If the radio device exists in the app, the app checks when saving that frequency, spreading factor, bandwidth, coding rate and sync word match. A key may only appear for one device.

## Derived keys

From device library 0.17.0 not every radio device needs an entry in the list. With *Derived keys* the gateway gets a **network key** (`net_key`, automatically `lora_net_<gateway>`). A device then picks "derived from gateway …" under *Key source* in the block lora (`network: <gateway>`). When building, the app computes its own key for this device from the network key and the device name. The device takes frequency, spreading factor, bandwidth, coding rate and sync word from the gateway.

```yaml
# gateway
  lora_gateway:
    net_key: !secret lora_net_roof
# device
  lora:
    network: roof
```

- The network key goes **only** into the gateway, never into a device build. The app redacts the derived device key in logs and error messages and leaves it out of every export and project ZIP.
- A device is **either** in the list (own key) **or** has `network:`, never both. The app also checks that no two devices in the network get the same radio ID (otherwise: rename one).
- A different device name means a different key: flash the device again after renaming it.
- **Replacing the network key** (Settings → Secrets → regenerate): every device with `network:` gets a new key. Flash the gateway and all these devices again – until then they lose the connection.

## Network ID (0.20.0)

From device library 0.20.0 (protocol version 2) every packet carries the **network ID** of its gateway. With a network key the ID is computed from it; without one the app picks a random ID once that no other gateway uses and stores it as `net_id`. Packets with a foreign network ID are dropped before decrypting (diagnostic *LoRa foreign network*), and only devices of the own network are learned.

- **Update order:** first the gateway to 0.20, then the devices. A 0.20 gateway still understands devices with 0.19 or older. The app refuses to build a 0.20 device for an older gateway.
- A device from the list keeps its slot; its first 0.20 packet switches the slot to version 2 for good (older recordings are then dropped).
- A learned device is learned again with the new version and takes over its HA id; for this moment the gateway needs **one free learn slot**. If all are taken, forget an unused device first.
- Sleeping devices start like after power-on after the update (new HELLO) – nothing to do.
- Inside one network every device name must give a different short radio ID. The app checks this over all gateways with the same network ID and refuses to build if two collide – rename one of them.
- Two gateways with the same network key (more coverage) are allowed, but not tested yet.

## Blocking a device

If a radio device is lost or stolen, it can be blocked at the gateway (device library 0.17.0 or newer): tab **Blocks** of the gateway → *Radio devices of this gateway* → **Block**. Blocking works by radio ID (8 hex digits, lowercase). The gateway drops packets of a blocked radio ID at once. The block list (at most 32 entries) survives a restart.

**Unblocking** only works from the app and only with the network key. The gateway reports an unlock code for this that changes after every try; at most one try per minute. A recorded unblock therefore cannot be replayed. After sending, the app shows “waiting for the answer”. If the try came less than a minute after the last one, the gateway ignores it; the app says so (at the latest after one minute without an answer) – then try again after 1 min.

| Topic | Direction | Content |
|---|---|---|
| `sketchyard/<gateway>/lora/block/set` | to the gateway | radio ID, e.g. `1a2b3c4d` |
| `sketchyard/<gateway>/lora/blocked` | from the gateway, retained | JSON list of the blocked radio IDs |
| `sketchyard/<gateway>/lora/unblock/nonce` | from the gateway, retained | unlock code (32 hex digits) |
| `sketchyard/<gateway>/lora/unblock/set` | to the gateway | radio ID, code and checksum (app only) |
| `sketchyard/<gateway>/lora/forget/set` | to the gateway | radio ID: forget a learned device |

App and gateway reject radio IDs with uppercase letters.

**Without a network key** unblocking is impossible. Then only the build option *Clear block list* helps (tab **Blocks** of the gateway): it takes effect when you flash a build with it – the gateway then empties the block list once at its first start (warning in the log). The option stays on until such a build is flashed (OTA, USB, browser) or downloaded; then the app switches it off. Tab **Firmware** marks these builds with *clears block list*. If you flash such an older firmware again later, it empties the block list once more.

## Learned devices

With a network key the gateway accepts devices with a derived key without a list entry: at their first packet it asks the device for name, label and HA id and stores them in flash. The HA id of a learned device is always `sketchyard_<name>` – the gateway rejects any other (so it can neither write nor delete another device's discovery). If a device does not report properly within 10 minutes (or 3 times with invalid data), the gateway frees its slot again.

All slots are reserved in memory; how many fit depends on the chip. The app checks this when saving, otherwise the build stops with a clear message. Too many devices in the list: switch them to `network: <gateway>`.

| Chip | Slots in total | Learn slots (default) | List devices with / without network key |
|---|---|---|---|
| ESP32-S3, ESP32-C3 | 18 | 8 | 10 / 16 |
| ESP32 | 9 | 4 | 5 / 9 |
| ESP32-S2 | 6 | 3 | 3 / 6 |

ESP32 and ESP32-S2 are only built, not tested on hardware. If all learn slots are taken, further devices are dropped (log).

**Forget device** (button **Forget** in *Radio devices of this gateway*, topic `forget/set`) frees a learn slot and deletes name, label and HA id. Old recordings of the device are still not accepted; if the device itself reports again, the gateway learns it again. Devices from the list cannot be forgotten. A device with library 0.16 or older does not understand the request and ignores it – keep it in the list.

**Blocking** needs no checksum: anyone allowed to write to the broker can block and forget devices. MQTT access = full control over gateway and devices (including blocking). Secure the broker with its own login/ACL.

## One gateway per device

Only **one** gateway per device key. The gateway remembers the last counter of every device (permanently in flash, saved before every reply) – two gateways with the same key could use the same number twice, and that weakens the encryption. Several gateways are fine if each serves other devices – so **one gateway per radio device**. Several gateways for the same device (more range, redundancy) are not possible yet.

If the gateway's flash is erased or the gateway is replaced, it no longer knows the counters and accepts the devices again with their next packet. The encryption stays safe (the gateway picks a new random number for its replies), but an old recording of a radio packet could reach the broker once as an old value – in that case best give the devices new keys.

## Commands from Home Assistant

A radio device only listens briefly after each of its own packets (1.5 s). A command from Home Assistant therefore waits in the gateway until the device sends next. From device library 1.3.0 on gateway and device, a device that is awake asks every 5 seconds ([adjustable](block-lora.html)); the more devices are online, the less often. Several commands for the same entity: the newest wins. If a reply does not go out (window already closed, send error), the command stays in the gateway and goes with the next packet of the device – the diagnostic *LoRa commands waiting* shows how many are still waiting. If it is unclear whether a reply went out, it is sent again – every command carries a number and the device executes the same number only once. A button press (e.g. a gate pulse) therefore never fires twice.

**Until it works (1.3.0):** the gateway repeats a command until the device confirms it – first 5 times quickly, then every 30 s, 60 minutes at most (*Commands valid for (min)*, `cmd_valid_min`). Only then it counts as lost. **A late command still acts:** if the device was out of reach for 40 minutes, it switches after that. Where this could be dangerous (gate, motor), set a short time. Waiting commands are only in RAM; if the gateway restarts, they are gone. If the device restarts while a command that was already sent is not confirmed yet, it is not repeated (it may already have been executed) and counts as lost.

**Devices with deep sleep:** the validity must be longer than the sleep time, otherwise the command expires before the device wakes up. If a device sleeps for 2 hours, for example, enter 180 minutes or more.

From spreading factor 9 large replies no longer fit into the device's receive window; the gateway then skips them. From spreading factor 11 no commands arrive at all, at 12 no confirmations either. For devices with commands SF7 or SF8 is the better choice.

The gateway also keeps to the EU868 rules: it only replies inside the allowed sub-band and only while its own airtime of the last hour allows.

## Only its own space

A radio device may only speak about itself: the gateway only passes on topics under `sketchyard/<name>/…` and its own discovery (`<prefix>/<type>/<HA id>/…/config`, id from the app, the same id in the JSON and all topics in its own space). Subscriptions only in its own space and `sketchyard/time`. The gateway drops everything else and counts it under *LoRa rejected packets* – so a device with a known key can neither switch another device nor overwrite its discovery.

## In Home Assistant

One device per radio device with its entities, plus as diagnostics:

| Entity | Meaning |
|---|---|
| *LoRa RSSI at gateway*, *LoRa SNR at gateway* | reception of the last packet |
| *LoRa packet loss* | share of lost packets in % (from gaps in the counter) |
| *LoRa last seen* | time of the last packet |
| *LoRa restarts without counter* | device started anew with a new epoch (e.g. flash erased) |
| *LoRa rejected packets* | wrong key, replay or topic outside its own space |

Without a packet for 30 minutes Home Assistant shows the radio device as **unavailable**. On the gateway itself: *LoRa airtime used* (own airtime in % of the budget) and *LoRa foreign frames* (packets of other LoRa devices on the same frequency). From 0.20.0 two parts of it: *LoRa foreign network* (other network ID, or an old device without a matching key) and *LoRa own network, unknown* (own network ID, but unknown device or wrong key).

## In your own sketch

If the gateway has a display, your sketch can show what it heard last (from device library 1.2.0). `node.loraGateway()` is read-only:

```cpp
auto& gw = node.loraGateway();
int i = gw.lastDevice();              // last device heard, -1 = none yet
if (i >= 0) Serial.printf("%s: %d dBm, %.1f dB, %lu s\n", gw.deviceName(i), gw.deviceRssi(i),
                          (double)gw.deviceSnr(i), (unsigned long)gw.deviceAge(i));
```

| Call | Result |
|---|---|
| `frames()` | radio packets received since the start, including foreign ones |
| `lastDevice()` | number of the last device heard, -1 = none yet |
| `devices()` | number of slots – for a list of all devices from 0 to `devices() - 1` |
| `deviceName(i)` | name as in Home Assistant, empty = free slot |
| `deviceRssi(i)`, `deviceSnr(i)` | reception of the last packet in dBm and dB |
| `deviceAge(i)` | seconds since the last packet, 0xFFFFFFFF = not heard since the start |

## Limits

- If only the broker is gone, the measured values of that time are lost. New entries are not: if a radio device sent its Home Assistant entries meanwhile (e.g. after flashing), the gateway requests them again after reconnecting (device library 1.1.1 on the gateway, the radio devices need no update). This happens with the next packet of the device, one device after the other, and can take some minutes with several devices. For devices with deep sleep and many entities also update the radio device to 1.1.1, otherwise the list can stay incomplete.
- If the gateway fails, the values of the radio devices are lost during that time – the devices keep sending, but nobody listens.
- No LoRaWAN: the gateway only understands Sketchyard devices.
- MQTT access = full control over gateway and devices (including blocking). Secure the broker with its own login/ACL.
