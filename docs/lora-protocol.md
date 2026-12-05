# Sketchyard LoRa protocol (version 1)

Block `lora` (device library) and the gateway (A12 stage 4). A LoRa device keeps using the `ha` block unchanged:
the radio link takes the place of the MQTT connection, the gateway repeats everything on the broker. Home Assistant
sees the same entities as over Wi-Fi, only later.

## Radio

EU868 only. Default = 869.525 MHz, BW 125 kHz, SF7, CR 4/6, sync word 0x12 (private), TCXO 1.8 V, 22 dBm.
The whole channel (centre ± BW/2) must lie inside one sub-band of ERC/REC 70-03 annex 1; the device refuses to
send otherwise. Duty-cycle guard: a sliding window of 61 one-minute slots; a packet is only sent if the airtime of
the last hour plus this packet stays within the sub-band limit (869.4–869.65 MHz: 10 % = 360 s/h, 27 dBm ERP;
other sub-bands 1 % or 0.1 % (863–865 MHz: 0.1 %), 14 dBm). Gateway downlinks count against the gateway's own budget.

## Frame

```
 0      1        5         9         13                   13+n     13+n+8
+------+--------+---------+---------+--------------------+--------+
| hdr  | dev id | epoch   | counter | ciphertext (n)     | tag 8  |
+------+--------+---------+---------+--------------------+--------+
hdr: bits 7–4 version (1), bit 0 direction (0 = device → gateway, 1 = gateway → device)
dev id: FNV-1a 32 of the device name (SKETCHYARD_ID), little endian
epoch: random 32-bit number of the device (≠ 0), little endian; downlinks carry the device's epoch
counter: per direction and epoch, little endian, strictly increasing
```

- AES-128-CCM (RFC 3610), tag 8 bytes, key = 16 bytes per device (`!secret`, 32 hex digits).
- Nonce (13 bytes) = dev id (4) ‖ epoch (4) ‖ counter (4) ‖ direction (1).
- AAD = the 13 header bytes. A frame with a wrong tag is dropped (diagnostic counter "rejected").
- Replay: the receiver accepts a counter only if it is greater than the last accepted one of that device,
  epoch and direction. The device reserves its counter in steps of 64 in flash (one write per 64 packets); after a
  restart it continues from the reservation, so a counter is never used twice.
- Epoch: made once from the hardware random generator of the ESP32 (noise source on) mixed with the wideband noise
  of the SX1262, stored in flash next to the counters (NVS `sy_lora`/`ep`). If the flash is erased, the counters
  start at 1 again – with a new epoch, so no nonce repeats (the same key with a repeated nonce would break CCM).
  The probability that two epochs of one device collide is 2⁻³² per erase.
- Gateway (`UpGuard` in `lorawire.h`): keeps the current epoch with its last counter and the last 16 earlier
  epochs of each device. Current epoch with a higher counter → accepted; a frame of an earlier epoch (recording from
  before the erase) → dropped ("old epoch"); an unknown epoch → accepted as the device's new epoch and shown as
  diagnosis "device restarted without its counter (flash erased)". The gateway must keep this state across its own
  restarts. A downlink with another epoch than the device's is dropped as a replay.
- Maximum frame 255 bytes → at most 234 bytes of plaintext.

## Plaintext: records

One frame carries one or more records, each `type (1) ‖ length (1) ‖ data (length)`.

| type | name | data | direction |
|---|---|---|---|
| 0x01 | PUB | flags (1: bit0 retain) ‖ topic ‖ 0x00 ‖ payload | both |
| 0x02 | FRAG | msg id (1) ‖ index (1) ‖ count (1) ‖ part of the data of a PUB record (229 bytes, last part shorter) | both |
| 0x03 | SUB | topic | device → gateway |
| 0x04 | HELLO | library version ‖ 0x00 ‖ firmware version | device → gateway |
| 0x05 | DIAG | rssi of last downlink (int8) ‖ snr ×4 (int8) ‖ airtime used ‰ of budget (uint16 LE) | device → gateway |

A record whose data does not fit into one frame (e.g. the HA discovery of an entity) is sent as a FRAG sequence:
one fragment per frame, never mixed with other records, at most 32 parts (7328 bytes). The receiver joins the parts
of one msg id and handles the result like a PUB record; a sequence with a gap is dropped.

Topics are shortened: a leading byte 0x01 stands for `sketchyard/<device>/`, 0x02 for the discovery prefix
(`homeassistant/`). The gateway expands them with the name it has for the dev id.

## Timing

After each uplink the device listens for 1.5 s (receive window). The gateway answers in that window with
pending commands (PUB records for topics the device subscribed to) – at most one frame per uplink. If nothing is
pending, it does not send. Availability: the gateway publishes `online` on the device's `avail` topic when it
hears the device and `offline` after 3 missed report intervals.

## Device (block `lora`, library 0.9.0)

- Radio: RadioLib 8.0.0 (MIT), SX1262; default pins = Heltec Wireless Tracker (NSS 8, SCK 9, MOSI 10, MISO 11,
  RST 12, BUSY 13, DIO1 14). The key is only in the generated `sketchyard_config.h`, never in logs.
- Queue (4 KB): a new value for the same topic replaces the waiting one; records that come up within 2 s go into
  one frame. If the queue is full, the new message is dropped (counter "dropped").
- HELLO when the link starts, DIAG every 10 minutes (replaces a waiting DIAG).
- If the airtime budget is used up, nothing is sent until the window frees enough airtime for the next frame;
  the values wait (coalesced). HA diagnostics on the device: *LoRa airtime used* (% of the budget) and *LoRa
  rejected downlinks*, every 5 minutes. Last seen, RSSI, SNR and packet loss come from the gateway.
- Without network the device counts as stable after 60 s without crash (safe-mode counter reset, OTA rollback
  confirmed). OTA over the network does not exist on a LoRa-only device – flash over USB.
- Failed-start counter and safe mode also work without the `ota` block. In safe mode the radio is reset and put to
  sleep: nothing is sent or received. It ends with power off/on or new firmware over USB.
- The duty-cycle window survives restarts (RTC memory, checksum): a crash loop that sends HELLO/discovery on every
  start stays within the airtime limit. The time between saving and the restart is not deducted (stricter).
- First connect: the HA discovery of a typical device needs about 13 frames and 4–5 s airtime at SF7.

## Notes for the gateway (stage 4)

- Keys per device as `!secret`; the gateway knows the device names (dev id = FNV-1a of the name).
- Expand topic shortcuts, publish 1:1 on the broker, keep retain flags. Downlinks only in the receive window
  after an uplink, at most one frame, within the gateway's own duty-cycle budget.
- `homeassistant/status` = online must **not** be forwarded to the devices (a rediscovery of all LoRa devices
  would cost minutes of airtime); the gateway repeats the retained discovery itself.
- After an HA restart the device does not restore its switch/number states from the broker over LoRa (restore
  wait 2.5 s is too short for the radio round trip) – the gateway may answer with retained command topics in the
  receive window instead.
- Command `discovery` on the device's cmd topic: the device sends its discovery again (costs airtime).