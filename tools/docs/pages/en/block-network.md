# Block network

Connects the device to your network: **WiFi** on ESP32, ESP8266 and Pico W / Pico 2 W, **Ethernet** on RP2040/RP2350 boards with a WIZnet W5500, W5100S or an ENC28J60 and on the WT32-ETH01 (ESP32 with LAN8720). DHCP, the device name as host name, reconnects by itself.

Device panel → tab **Blocks** → *Network*. New devices get it switched on.

## WiFi

| Setting | Meaning | Default |
|---|---|---|
| *WiFi name (secret)*, *WiFi password (secret)* | secrets from *Settings → Secrets* | `wifi_ssid`, `wifi_password` |
| *Set up WiFi via USB* | right after flashing in the browser: *Set up WiFi* sends name and password over the cable (Improv). The device listens for it during the first 30 s after a start, in safe mode and while it has no WiFi | on |
| *WiFi emergency hotspot* | if the device cannot find its WiFi for some minutes, it opens the hotspot **`<device>-setup`** with a setup page – enter the new WiFi on your phone, no recompiling | off |
| *Hotspot after (min without WiFi)* | 1–60 | 3 |
| *Hotspot password (secret, at least 8 characters)* | an open hotspot is not possible – add e.g. `ap_password` | – |
| *Transmit power (ESP32/ESP8266)* | only on WiFi problems: less power can help boards with a poorly matched antenna, but can also make it worse – compare. Board "Nologo ESP32C3 Super Mini": 8.5 dBm by default (antenna), "full" switches back | maximum (C3 SuperMini: 8.5 dBm) |

WiFi entered via USB or the hotspot is stored on the device and tried **before** the compiled-in one. The *status* block reports whether a stored WiFi is in use (never its name or password); *delete stored WiFi* in the workspace goes back to the compiled-in one.

Several access points with the same name (mesh, repeater): the device tries the strongest first, then the others.

**Hotspot as fallback for new devices:** once `ap_password` (8–63 characters) is in *Settings → Secrets*, the *New device* assistant offers *Hotspot as fallback* in step 3 and ticks it (3 minutes, password `ap_password`). Without the hotspot, the device panel recommends it: a changed WiFi password would otherwise mean fetching the device and setting it up again via USB.

## Ethernet (Pico)

| Setting | Meaning | Default |
|---|---|---|
| chip | W5500, W5100S or ENC28J60 | W5500 |
| CS pin | chip select of the SPI bus | 17 (WIZnet W5500-EVB-Pico/-Pico2) |

A fixed MAC address (keeps a DHCP reservation when you swap the board): device panel → tab **Parameters**, `SY_ETH_MAC` = `"02:00:00:00:00:01"`.

## Ethernet on the ESP32 (WT32-ETH01)

Choose the board **WT32-ETH01**: the blocks then suggest *Ethernet* with the chip **LAN8720** (no CS pin, the chip is wired to the ESP32). For now only with the board WT32-ETH01 (other ESP32 boards with a LAN8720 use other, untested pins), and it needs device library 0.19.0 or newer. The pins taken by Ethernet (IO0, 16, 18, 19, 21, 22, 23, 25, 26, 27) are locked in the pin table; free are IO2, 4, 5, 12, 14, 15, 17, 32 and 33, plus 35, 36, 39 as inputs only. IO2, 12 and 15 are strapping pins, IO1/IO3 the serial port. The block *sleep* does not work with Ethernet (the network chip stays powered). The MAC address comes fixed from the ESP32.

**Power:** supply the WT32-ETH01 through its **5 V pin** (5 V from the USB serial adapter or a power supply). The 3.3 V output of a USB serial adapter (e.g. CH340) is not enough for Ethernet: the board starts, but the network never comes up.

The board has no USB: the **first flash** goes through a USB-serial adapter with **3.3 V** (TX→RXD0, RX→TXD0, GND, 3V3) – hold IO0 at GND while powering up, then release IO0. After that you flash via OTA over the network. Flashing from the phone does not work with this board.

**Hangs at power-up:** this can happen – the 50 MHz oscillator (switched on via IO16) drives IO0 during boot, and the ESP32 then does not start properly. Remedy according to user reports: an electrolytic capacitor of about **470 µF** between EN and GND (100 µF is often not enough). No long jumper wires on IO0 – it carries the 50 MHz clock.

**WiFi as fallback** (device library 0.23.0 or newer): switch on *WiFi as fallback* under the chip LAN8720 and choose the WiFi secrets. If the LAN is gone for longer than *WiFi after* (default 20 s, 5–600 s), the device connects via WiFi; once the LAN has been back for 10 s, it switches WiFi off again. MQTT reconnects right away after each change. Only on the WT32-ETH01; the IP address changes with the interface (DHCP).

## Without network for a long time

After **60 s** without a link the device restarts (`restart_s` in the device file). With the hotspot on, this only applies after 30 minutes. The outputs of the pin table keep their state during reconnects; a restart sets them to their *After start* value.

## In the device file

```yaml
sketchyard:
  network:
    type: wifi
    ssid: !secret wifi_ssid
    password: !secret wifi_password
    improv: true
    hotspot:
      after_min: 3
      password: !secret ap_password
```

## In code

| Call | Meaning |
|---|---|
| `node.online()` | network up |
| `node.ip()` | IP address (`IPAddress`) |

The network starts inside `node.begin()`. Your code never has to wait for it – everything that needs the network (MQTT, Home Assistant, time) catches up by itself once it is there.
