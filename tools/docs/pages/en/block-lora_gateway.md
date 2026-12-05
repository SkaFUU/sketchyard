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

## One gateway per device

Only **one** gateway per device key. The gateway remembers the last counter of every device (permanently in flash, saved before every reply) – two gateways with the same key could use the same number twice, and that weakens the encryption. Several gateways are fine if each serves other devices – so **one gateway per radio device**. Several gateways for the same device (more range, redundancy) are not possible yet.

If the gateway's flash is erased or the gateway is replaced, it no longer knows the counters and accepts the devices again with their next packet. The encryption stays safe (the gateway picks a new random number for its replies), but an old recording of a radio packet could reach the broker once as an old value – in that case best give the devices new keys.

## Commands from Home Assistant

A radio device only listens briefly after each of its own packets (1.5 s). A command from Home Assistant therefore waits in the gateway until the device sends next – if it only sends once a minute, that takes up to a minute. Several commands for the same entity: the newest wins. If a reply does not go out (window already closed, send error), the command stays in the gateway and goes with the next packet of the device – the diagnostic *LoRa commands waiting* shows how many are still waiting. If it is unclear whether a reply went out, it is sent again – every command carries a number and the device executes the same number only once. A button press (e.g. a gate pulse) therefore never fires twice.

From spreading factor 9 large replies no longer fit into the device's receive window; the gateway then skips them. For devices with commands SF7 or SF8 is the better choice.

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

Without a packet for 30 minutes Home Assistant shows the radio device as **unavailable**. On the gateway itself: *LoRa airtime used* (own airtime in % of the budget) and *LoRa foreign frames* (packets of other LoRa devices on the same frequency).

## Limits

- If the gateway fails, the values of the radio devices are lost during that time – the devices keep sending, but nobody listens.
- No LoRaWAN: the gateway only understands Sketchyard devices.
