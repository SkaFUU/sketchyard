# Sketchyard LoRa protocol (version 1)

Block `lora` (device library) and the gateway (A12 stage 4). A LoRa device keeps using the `ha` block unchanged:
the radio link takes the place of the MQTT connection, the gateway repeats everything on the broker. Home Assistant
sees the same entities as over Wi-Fi, only later.

## Radio

EU868 only. Default = 869.525 MHz, BW 125 kHz, SF7, CR 4/6, sync word 0x12 (private), TCXO 1.8 V, 22 dBm.
The whole channel (centre ± BW/2) must lie inside one sub-band of ERC/REC 70-03 annex 1; the device refuses to
send otherwise. Duty-cycle guard: a sliding window of 61 one-minute slots; a packet is only sent if the airtime of
the last hour plus this packet stays within the sub-band limit (869.4–869.65 MHz: 10 % = 360 s/h, 27 dBm ERP;
other sub-bands 1 % or 0.1 %, 14 dBm). Gateway downlinks count against the gateway's own budget.

## Frame

```
 0      1        5         9                    9+n      9+n+8
+------+--------+---------+--------------------+--------+
| hdr  | dev id | counter | ciphertext (n)     | tag 8  |
+------+--------+---------+--------------------+--------+
hdr: bits 7–4 version (1), bit 0 direction (0 = device → gateway, 1 = gateway → device)
dev id: FNV-1a 32 of the device name (SKETCHYARD_ID), little endian
counter: per direction, little endian, strictly increasing
```

- AES-128-CCM (RFC 3610), tag 8 bytes, key = 16 bytes per device (`!secret`, 32 hex digits).
- Nonce (13 bytes) = dev id (4) ‖ counter (4) ‖ direction (1) ‖ "SYLR".
- AAD = the 9 header bytes. A frame with a wrong tag is dropped (diagnostic counter "rejected").
- Replay: the receiver accepts a counter only if it is greater than the last accepted one of that device and
  direction. The device reserves its counter in steps of 64 in flash (one write per 64 packets); after a restart it
  continues from the reservation, so a counter is never used twice.
- Maximum frame 255 bytes → at most 238 bytes of plaintext.

## Plaintext: records

One frame carries one or more records, each `type (1) ‖ length (1) ‖ data (length)`.

| type | name | data | direction |
|---|---|---|---|
| 0x01 | PUB | flags (1: bit0 retain) ‖ topic ‖ 0x00 ‖ payload | both |
| 0x02 | FRAG | msg id (1) ‖ index (1) ‖ count (1) ‖ part of a PUB record | both |
| 0x03 | SUB | topic | device → gateway |
| 0x04 | HELLO | library version ‖ 0x00 ‖ firmware version | device → gateway |
| 0x05 | DIAG | rssi of last downlink (int8) ‖ snr ×4 (int8) ‖ airtime used ‰ of budget (uint16 LE) | device → gateway |

Topics are shortened: a leading byte 0x01 stands for `sketchyard/<device>/`, 0x02 for the discovery prefix
(`homeassistant/`). The gateway expands them with the name it has for the dev id.

## Timing

After each uplink the device listens for 1.5 s (receive window). The gateway answers in that window with
pending commands (PUB records for topics the device subscribed to) – at most one frame per uplink. If nothing is
pending, it does not send. Availability: the gateway publishes `online` on the device's `avail` topic when it
hears the device and `offline` after 3 missed report intervals.
