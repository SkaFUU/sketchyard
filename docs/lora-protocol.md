# Sketchyard LoRa protocol (versions 1 and 2)

Version 2 (library 0.20.0) only changes the dev id and the key derivation – see [Version 2](#version-2-0200).
Everything else below holds for both versions.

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
| 0x04 | HELLO | library version ‖ 0x00 ‖ firmware version; derived key (0.17.0): additionally ‖ 0x00 ‖ name ‖ 0x00 ‖ label ‖ 0x00 ‖ HA id | device → gateway |
| 0x05 | DIAG | rssi of last downlink (int8) ‖ snr ×4 (int8) ‖ airtime used ‰ of budget (uint16 LE) | device → gateway |
| 0x06 | ACK | uplink: last accepted downlink counter of the device (uint32 LE) = "please confirm", in a pure poll also the low 16 bits of the gateway epoch of that downlink (1.3.0); downlink: "uplink confirmed", empty or 1 byte = shortest poll interval in s (1.3.0) | both (0.15.0) |
| 0x07 | HELLO_REQ | empty = "send HELLO and your subscriptions again" | gateway → device (0.17.0) |

Unknown record types are skipped, so a 0.14 gateway or device ignores ACK and works as before (no
confirmation, no repeat). The same holds for HELLO_REQ on a device with library ≤ 0.16 (`Core::receive` only acts
on PUB, FRAG and ACK; host-checked against the 0.16.0 sources: frame accepted, commands in the same frame
delivered, no restart).

A record whose data does not fit into one frame (e.g. the HA discovery of an entity) is sent as a FRAG sequence:
one fragment per frame, never mixed with other records, at most 32 parts (7328 bytes). The receiver joins the parts
of one msg id and handles the result like a PUB record; a sequence with a gap is dropped. Since 1.1.3 a device with
deep sleep may continue a sequence in a later wake-up, with the same msg id and from the first part not yet sent.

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

## Confirmation and repeat (0.15.0)

Stop-and-wait, one frame at a time:

- Every uplink of a 0.15 device carries an ACK record. The gateway always answers such an uplink (empty ACK
  record, plus pending commands if any) – within the airtime rules above.
- No confirmation in the receive window: the device sends **the same bytes** (same counter, same nonce – no new
  encryption) again right after the window, at most 3 sends per frame. A repeat counts fully against the
  airtime budget; if it does not fit, the frame is given up at once (not postponed). Given-up frames: diagnosis
  *LoRa lost packets*; repeats: *LoRa repeated packets*.
- The device only repeats after this gateway has confirmed at least once (a 0.14 gateway never confirms: send
  once as before, not counted as lost). After a lost frame it waits for the next confirmation before repeating
  again.
- Gateway: a repeat (valid tag, same counter as the last uplink, with ACK) means the answer got lost. It is not
  published again; the gateway answers again with a **new downlink epoch** (saved before sending), so no
  downlink nonce repeats. At most 3 answers per uplink counter – more is a recording.
- Commands (0.15 devices): a command stays pending until an uplink reports a downlink counter at or above the
  one that last carried it – then it counts as delivered. Otherwise it is sent again in the next window; before 1.3.0
  it was dropped after 5 sends without confirmation, since then see *Fast commands* (diagnosis *LoRa commands lost* at
  the gateway). 0.14 devices: as before, a sent command counts as delivered.
- The device writes the downlink counter to flash only for frames with commands (before executing them); a pure
  confirmation may be forgotten by a restart, a command must never be accepted twice.
- The answer count per uplink counter is RAM only; after a gateway restart a recording of the last uplink could
  get up to 3 more answers (new downlink epoch each, no nonce repeats, no commands executed twice).
- Counters are 32 bit. At one frame per second this lasts 136 years; an overflow is not handled.

## Fast commands (1.3.0)

- The gateway writes the shortest poll interval it allows (1–255 s) into every confirmation: at most 40 % of its airtime
  budget for the answers to all devices that are online. An empty confirmation means an older gateway: the device then
  does not poll cyclically.
- A device that stays awake and has subscriptions polls every `SY_LORA_POLL_S` (default 5 s, 0 = off) after its last
  uplink, plus up to 0.5 s at random. The interval is never shorter than the gateway allows, nor shorter than what uses a
  quarter of its own budget; no cyclic polls while only the command reserve is left. After 3 polls without an
  answer, or after a lost frame, the interval is 6 times as long (at least 30 s).
- A cyclic poll is not repeated and not counted as lost – the next one comes anyway.
- The device closes its receive window as soon as its uplink is confirmed (there is only one answer). A state that
  a command changed waits 200 ms for others instead of 2 s, and goes ahead of a full queue.
- Commands: 5 sends in a row, then at most every 30 s until the device confirms or the command is older than
  `SY_LORA_GW_CMD_TTL_S` (default 3600 s, 0 = no limit, block `lora_gateway`: `cmd_valid_min`). Then it counts as
  lost and is never sent again, no matter how often it was sent before. After a HELLO (restart of the device) commands
  that were never sent stay; commands that were sent are dropped, because the device may have executed them, and count
  as lost unless the HELLO confirms them. Waiting commands are in RAM only: a restart of the gateway loses them.
- Flash: the gateway does not save the counter of a pure poll (it would be a write every few seconds). After a restart
  of the gateway a recorded poll could therefore be accepted once more. So: the first accepted frame of each device after a
  gateway start gets a **new downlink epoch**, saved before the answer – no downlink nonce repeats. And a poll only
  gets commands, and only confirms some, if it carries the gateway epoch the device last heard **after** that start. A
  recorded poll therefore gets at most an empty confirmation. The answer to a **repeated** frame (same counter) only
  carries commands that the first answer already carried – a newer one waits for the next uplink, because the device may
  have heard the first answer and would confirm the newer command unseen. The first command after a gateway restart needs one poll more.
- Diagnosis values of a device are published for polls at most every 30 s, or when a command is done.

## Deep sleep (0.15.0)

Block `lora` together with block `sleep` (ESP32 only, device library 0.15.0). Not on the gateway – it must listen
all the time.

- Before sleeping the device saves its radio state to RTC memory (`lorasleep.h`, `SleepBlock`, FNV-1a checksum):
  counters, gateway epochs, command numbers, diagnostic counters, duty-cycle window with an RTC timestamp (the
  sleep time is deducted), time of the last DIAG and the last command values from HA (`SY_LORA_SLEEP_STATE`,
  256 bytes – over LoRa there is no retained message to fetch after waking). Since 1.1.3 also a started FRAG
  sequence (hash, length, msg id, position) and the times of the last uplink and of the last poll sent from the command reserve.
- Waking: the state is used **only** after a deep-sleep wake, only with the same firmware, and **only once** –
  it is invalidated as soon as it is read. A crash or reset later in the same wake cycle finds no old counter
  and falls back to the flash reservation, so no counter (= nonce) is ever used twice. The state must also match
  the flash (same epoch and reservation), otherwise the device starts as after power-on (HELLO).
- Quiet wake: no HELLO, no SUB (the gateway keeps the subscriptions), no new flash reservation, no discovery;
  old states are not sent again. Values and attributes the sketch sets in this wake cycle are sent (attributes
  set in `setup()` therefore once per wake – keep them out of `setup()` on sleeping LoRa devices if airtime
  matters). Command values come back
  from RTC memory; the sketch's own value set before that wins.
- Unfinished discovery (1.1.3): the next wake-ups continue it. Each sends the next missing entry (after the last one:
  the entity list) before any other value, otherwise the values would fill every short awake time. An entry that
  does not fit into one wake-up or its airtime continues at the first part not yet sent. In the host simulation
  (wake-up every 5 min, 1 % band) 5 entities at SF12 took 70–85 wake-ups, 15 entities at SF11 137–153.
- Limits: an entry counts as sent even if its frame was given up after 3 tries, if the gateway never confirms
  (SF12 with the default RX window) or if the gateway restarts in the middle of a sequence spread over wake-ups.
  Such an entry stays missing until the command `discovery` or a restart of the device.
- If nothing was sent in a wake cycle, the device sends a poll frame (ACK only) so the gateway can deliver
  waiting commands – the gateway keeps commands until the device confirms, so HA buttons pressed during sleep
  arrive too.
- Before sleeping the device finishes a running stop-and-wait (like the WiFi drain): a running send and its RX
  window always complete; a due repeat is only started within `SY_LORA_SLEEP_FINISH_MS` (default 3000 ms) and
  within the airtime budget. No new frames start in that time; commands in the window are delivered normally.
- Only a frame still unconfirmed after that counts as lost (its values would be old after the sleep; the next
  wake cycle sends fresh ones). Values still waiting for airtime are dropped and count once in *LoRa lost
  packets*; a pure poll frame does not count.
- Availability: the gateway reports `offline` after 30 min without an uplink. The app warns when sleep time plus
  awake time reaches that, and when only the wake pin wakes the device.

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
  (persisted like on the device). Exception since 1.3.0: pure polls are not saved, see *Fast commands*. Pending commands: 6 per device, a newer value for the same topic replaces the
  waiting one; retained command topics arrive on subscribe and wait for the next uplink.
- `homeassistant/status` is **not** forwarded to the devices (a rediscovery of all LoRa devices would cost minutes
  of airtime); the discovery the devices sent is retained on the broker.
- Limitation: if the gateway's flash is erased (or a new gateway takes over the key) it knows no epochs. The first
  frame of any epoch is accepted – also a recorded old one, which then reaches the broker once as an old value.
  A reply to it uses a new downlink epoch (no nonce repeats) and carries only current commands; the device drops
  it if it already accepted a downlink for that counter. Recommendation: give the devices new keys after
  replacing or erasing the gateway.
- Command `discovery` on the device's cmd topic: the device sends its discovery again (costs airtime). Since 1.1.1 a
  device with deep sleep that runs out of awake time continues at its next wake-up (before: rest only after a restart).
- Broker outage (1.1.1): the gateway confirms uplinks also while its broker is gone, so the device regards them as
  delivered. If a discovery message (`…/config`) or the entity list (`dev/ents`) could not be passed on, or arrived
  within 60 s before the gateway noticed the outage, the gateway keeps a flag for the device (NVS key `m…`, ignored
  by older versions). After reconnecting it sends the command `discovery` as soon as the device is heard again:
  one device at a time (the next after 60 s without discovery from it, at the latest after 10 min), at least 30 min
  between two requests to the same device, always after waiting commands from the broker and never in place of one.
  The 30 min start when the request is sent. If it is still open when the gateway restarts, they start again at the
  restart (1.1.2); after a confirmed request the restart forgets them.
  The flag is cleared when the device confirms the command and nothing got lost since. Devices that did not subscribe
  their cmd topic are never asked. States sent during the outage are not kept; the next change or restart brings them.
- After every reconnect the gateway publishes the current `online`/`offline` of each device it has heard since its own
  start (1.1.1); for the others it sends nothing.
## Derived keys, learning, blocking (0.17.0)

Optional network key on the gateway (`SY_LORA_GW_NETKEY`, 32 hex digits, `!secret`). It never goes into a device
build. With it the gateway accepts devices that are not in its list ("learning").

- Device key: `K_dev = HMAC-SHA256(netkey, "sy-lora-kdf-v1" ‖ devId (4, LE))[0..15]` (`sha256.h`, `lora::kdf`).
  The app computes it at build time; the device uses it like a listed key.
- Learning: a frame with an unknown dev id is checked against the derived key into a free learn slot
  (`SY_LORA_GW_DYN`, default per chip `SY_LORA_GW_DYN_DEFAULT`). Wrong tag → slot released at once, counted as
  foreign. Replay or old epoch of a forgotten device (also a recording of its last frame) → slot released.
- Slots are reserved statically. Per chip `SY_LORA_GW_SLOTS_MAX` slots (list + learn) fit; the build fails with a
  clear message otherwise (measured with core 3.3.12, about 6.4 KB per slot):

  | Chip | `SLOTS_MAX` | `DYN_DEFAULT` | list devices with / without net key |
  |---|---|---|---|
  | ESP32-S3, ESP32-C3 | 18 | 8 | 10 / 16 (list limit) |
  | ESP32 | 9 | 4 | 5 / 9 |
  | ESP32-S2 | 6 | 3 | 3 / 6 |

  ESP32 and ESP32-S2 are only built, not tested on hardware.
- Until the gateway knows the device's name it publishes nothing for it and answers with HELLO_REQ, at most every
  2 min per slot. The device sends HELLO with name, label and HA id plus its subscriptions again. The gateway checks:
  devId = FNV-1a(name), name not the gateway's, printable label, HA id empty or exactly `sketchyard_<name>`
  (namespace enforced – a learned device can never claim another HA id), not taken by another slot, not the
  gateway's. Then it saves name, label and HA id (NVS `sy_lgw`, `n<devId>`, list `dyn`) and treats the device like a
  listed one. Stored entries are checked by the same rule at start (`restoreDyn`); an entry with a different HA id
  is not loaded.
- An unbound slot (no valid HELLO yet) is released after 3 rejected HELLOs or 10 min without binding (nothing
  stored). The device's replay guard stays; it is learned again when it sends a valid HELLO.
- Flash writes only when learning, blocking, unblocking and forgetting – never per packet. Counters and epochs are
  stored as before.
- A dev id from the list is never learned; a list device cannot be forgotten (logged).

Topics (all under `sketchyard/<gateway>/lora/`):

| Topic | Direction | Content |
|---|---|---|
| `block/set` | to gateway | dev id, 8 lowercase hex digits. Always works, also without network key. |
| `blocked` | from gateway, retained | JSON array of blocked dev ids (at most 32, NVS `blk`) |
| `unblock/nonce` | from gateway, retained | 32 hex digits; empty without network key |
| `unblock/set` | to gateway | 104 lowercase hex: devId (8) ‖ nonce (32) ‖ `HMAC-SHA256(netkey, "sy-lora-unblock-v1" ‖ devId (4, LE) ‖ nonce (16))` (64) |
| `forget/set` | to gateway | dev id: frees a learn slot, deletes name, label, HA id. The replay guard of that dev id stays. |

- Blocked: every frame of that dev id is dropped before decryption; a learn slot is freed.
- Unblock: needs the network key. The gateway makes a new random nonce at start (with WiFi on) and after each
  computed try, successful or not. Tries closer than 60 s to the previous one are ignored **without** a new nonce
  (no nonce burning). A recorded unblock does not work again (nonce changed). Comparison in constant time.
- Without network key unblocking is impossible. The build flag "clear block list" (`SY_LORA_GW_CLEAR_BLOCKS`) empties
  the list once per firmware image (NVS `clr` = first 8 bytes of the image SHA-256) and logs a warning.
- Trust boundary: whoever may write to the broker can block and forget (only unblocking needs the network key).
  Secure the broker with login/ACL.

## Version 2 (0.20.0)

Goal: a gateway drops frames of other LoRa networks before any cryptography, and two networks in range of each
other no longer compete for learn slots.

- Header version (bits 7–4 of byte 0) = 2. The header is AAD, so the version is protected by the tag.
- Network id (16 bit): with a network key `netId = HMAC-SHA256(netkey, "sy-lora-netid-v1")[0..1]` (little endian),
  a result of 0 becomes 1. A gateway without network key gets a random network id from the app once
  (`lora_gateway.net_id`, 1 … 65535, stored in the device file; the app never hands out one that another gateway
  already uses). 0 = list device that is in no gateway list yet.
- Short id: `fnv16 = (h >> 16) XOR (h & 0xFFFF)` with `h` = FNV-1a 32 of the object id of the name (as in version 1).
- Dev id: `devId2 = netId << 16 | fnv16` (little endian in the frame like before). Nonce, AAD, counters and records
  are unchanged.
- Derived key: `K_dev = HMAC-SHA256(netkey, "sy-lora-kdf-v2" ‖ devId2 (4, LE))[0..15]`. The own label keeps a v1
  dev id from ever giving the same key as an equal v2 dev id. Test vectors: `device-lib/Sketchyard/test/lora_v2_vectors.json`.
- A device with library 0.20 speaks only version 2 and needs `SY_LORA_NET_ID` – the app sets it; a build without
  the app stops with `#error`. Downlinks are accepted only in version 2.
- Gateway (0.20): accepts version 1 and 2 and answers in the version of the uplink.
  - v2 with a foreign network id (not own, not 0): dropped before decryption, counted as *foreign network*. v1
    frames without a matching key count there too (they cannot be assigned to a network).
  - v2 with the own network id but unknown device or wrong tag: counted as *own network, unknown*. Both counters
    are parts of the existing *foreign frames* counter, which stays as it was.
  - Learning only with the own network id (never with 0).
- Uniqueness: inside one network the short id must be unique. The app blocks the build if two devices (list or
  `network:`) or a device and the gateway name have the same short id – across **all** gateways with the same
  network id (same network key or same `net_id`). Renaming one of them solves it.
- Several gateways with the same network key (more coverage) are allowed by the app but not tested.

Migration (update the gateway first – the app blocks a 0.20 device on an older gateway):

- List device: its slot accepts v1 and v2 (also with network id 0). The first valid v2 frame fixes the slot to
  version 2 (stored); afterwards v1 frames to that slot are dropped as replay, so a recording of the old version
  cannot be played back. Replay guard, counter and subscriptions continue under the v2 dev id.
- Learned device (`network:`): the v2 device is learned again into a free learn slot. When its HELLO carries the
  name of a bound v1 slot, the new slot takes over the HA id and the v1 slot is freed (event *upgraded*). This
  needs one free learn slot for the moment of the change; if all are used the device gets no slot (*no free slot*)
  – forget an unused device first or raise `SY_LORA_GW_DYN`.
- Sleeping devices: the radio state in RTC memory carries the dev id; after the update it does not match and the
  device starts like after power-on (counters from flash, HELLO) – no counter is used twice.
- HA: the HA ids stay the same (`sketchyard_<name>`), history and automations are kept.

Airtime (device, 0.20):

- Command reserve `SY_LORA_CMD_RESERVE_PCT` (block `lora`, `cmd_reserve_pct`, 0–50, default 20): measured values
  use at most 100 − reserve % of the airtime budget. The rest is kept for the states a command from HA changes
  and for polls, so a switch still answers when the budget is nearly used up. While values wait, the device sends a
  poll so commands waiting at the gateway still arrive: polls use at most half of the reserve, at least
  `SY_LORA_RESERVE_POLL_MS` (default 60 s) apart (SF7/10 % band: 60 s, SF12/10 %: about 3.2 min, SF12/1 %: about 63 min).
  From 1.1.3 a poll also goes out earlier if the gateway would otherwise report the device `offline`: last uplink plus
  the next sleep time (+5 %) and awake time must stay below 30 min. This also holds when a wake pin wakes the device in
  between. Such polls are at least 60 s apart, and at least 5 min within one wake-up. At SF11/SF12 and 1 % polls can then
  use more than half of the reserve. Limits (host simulation, budget always used up): `cmd_reserve_pct` below 12 %, or a
  sleep time above 20 min with a wake pin firing every 1 to 3 min, is not enough airtime – the device goes
  `offline` at times. In a 0.1 % band a discovery entry does not fit from SF10 on.
- Pin table / `HaSensor`: `setDeadband(d)` sends a new number only if it differs by at least `d` from the last
  sent one; `setMinInterval(s)` sends at most every `s` seconds. Held values are not lost: the newest is sent
  when the minimum interval has passed (with deadband only: after 5 minutes) and before deep sleep. Both are off by default and work on WiFi too.