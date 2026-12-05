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
epoch: random 32-bit number (≠ 0), little endian – uplink: the device's epoch; downlink: the gateway's
       downlink epoch for this device
counter: uplink: per epoch, strictly increasing; downlink: the counter of the uplink it answers
```

- AES-128-CCM (RFC 3610), tag 8 bytes, key = 16 bytes per device (`!secret`, 32 hex digits).
- Nonce (13 bytes) = dev id (4) ‖ epoch (4) ‖ counter (4) ‖ direction (1).
- AAD = the 13 header bytes; for a downlink additionally the device's epoch (4 bytes, little endian), so a
  downlink is only valid for the device epoch in which the device sent the answered uplink. A frame with a wrong
  tag is dropped (diagnostic counter "rejected").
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
  restarts.
- Downlink epoch: a random number of the gateway per device (hardware random generator of the ESP32 with WiFi
  on), stored in its flash with the counters. New when the device starts a new epoch and when the gateway has
  none stored (flash erased, gateway replaced) – so a downlink nonce never repeats, also not after the gateway
  was erased while the same uplink counters are answered again. The device accepts a downlink only for a counter
  it has sent, strictly increasing (stored in NVS `sy_lora`/`dn`), and keeps the last 16 gateway epochs it saw
  (`UpGuard`, RAM): a downlink of an earlier gateway epoch (old gateway, recording) is dropped.
- Maximum frame 255 bytes → at most 234 bytes of plaintext.

## Plaintext: records

One frame carries one or more records, each `type (1) ‖ length (1) ‖ data (length)`.

| type | name | data | direction |
|---|---|---|---|
| 0x01 | PUB | flags (1: bit0 retain, bit1 command number) ‖ [command number (2, LE)] ‖ topic ‖ 0x00 ‖ payload | both |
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
pending, it does not send. Every command carries a command number (new for each new command, random start after
a gateway restart). If the gateway cannot be sure a frame went out (late, send error, no "done" from the radio), it
sends the commands again with the same numbers; the device executes a number only once per topic (remembered in
RAM for the last 8 topics) – a button press is not repeated, the newest value of a switch still wins. Availability: the gateway publishes `online` on the device's `avail` topic when it
hears the device and `offline` after 30 minutes without an uplink.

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

## Gateway (block `lora_gateway`, library 0.9.0)

- Core in `loragw.h` (host-tested), radio in `loragw_radio.h`. ESP32 with SX1262 and WiFi; needs `network` and
  `ha`, not together with `lora`. At most 16 devices.
- Device list from the app: name (dev id = FNV-1a of the object id of the name) and key as `!secret`. If the device
  exists in the app with a `lora` block, the app takes its key and HA device id from there and checks that
  frequency, bandwidth, spreading factor, coding rate and sync word match. A key may appear only once.
- Expand topic shortcuts, publish 1:1 on the broker, keep retain flags. Each device becomes its own HA device
  with `via_device` = gateway; the gateway adds per device: RSSI, SNR, packet loss, last seen, restarts without
  counter, rejected packets (state topic `sketchyard/<gateway>/lora/<device>`). On the gateway: airtime used and
  foreign frames.
- State per device in NVS (`sy_lgw`): `UpGuard` (epochs), last accepted counter with the downlink epoch,
  subscriptions. Counter and downlink epoch are saved **before** anything is published or sent.
- Downlink = downlink epoch ‖ counter of the uplink it answers. Every uplink counter is accepted only once per
  epoch and saved, so no downlink nonce repeats without the gateway keeping its own counter. Only **one gateway
  per key** (two would accept the same uplinks).
- Reply 200 ms after the RX interrupt (ISR timestamp), at most one frame, only if it fits into the device's 1.5 s
  window (from SF9 large frames do not – counted as "too long", not sent) and the gateway's own duty-cycle budget
  (persisted like on the device). Pending commands: 6 per device, a newer value for the same topic replaces the
  waiting one; retained command topics arrive on subscribe and wait for the next uplink.
- `homeassistant/status` is **not** forwarded to the devices (a rediscovery of all LoRa devices would cost minutes
  of airtime); the discovery the devices sent is retained on the broker.
- Limitation: if the gateway's flash is erased (or a new gateway takes over the key) it knows no epochs. The first
  frame of any epoch is accepted – also a recorded old one, which then reaches the broker once as an old value.
  A reply to it uses a new downlink epoch (no nonce repeats) and carries only current commands; the device drops
  it if it already accepted a downlink for that counter. Recommendation: give the devices new keys after
  replacing or erasing the gateway.
- Command `discovery` on the device's cmd topic: the device sends its discovery again (costs airtime).