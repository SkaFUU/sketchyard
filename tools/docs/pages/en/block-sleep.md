# Block sleep

Deep sleep for battery devices: wake up, connect, report, take commands from Home Assistant, sleep again. In between the chip draws only microamps.

Device panel → tab **Blocks** → *Deep sleep*. Needs the block *network* (or *lora*, see [With LoRa](#with-lora)) and the device library 0.13.0 or newer. Only ESP32 boards (all variants) and the ESP8266 – not the Pico (RP2040/RP2350): its deep sleep loses WiFi and keeps no memory.

## Settings

| Setting | Meaning | Default |
|---|---|---|
| *Sleep time* (`seconds`) | seconds between two wake-ups; 10–86400 (ESP8266: at most 10800 = 3 h); 0 = only wake pin / RST button | 300 |
| *Awake at most* (`awake_s`) | hard limit per wake-up; after that the device sleeps even if not everything is sent | 30 |
| *Wake pin* (`wake_pin`) | ESP32 only: GPIO that wakes the device early (button, reed contact) | – |
| `wake_level` | `low` or `high` – the level that wakes | `low` |

```yaml
sketchyard:
  network: { type: wifi, ssid: !secret wifi_ssid, password: !secret wifi_password }
  ha: true
  sleep:
    seconds: 600
    wake_pin: 3
```

## In code

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSensor battery("battery");

void setup() {
  node.begin();
  battery.setName("Battery");
  battery.setUnit("V");
  battery.setPrecision(2);
}

void loop() {
  node.loop();
  static bool done = false;
  if (!done) {
    battery.setValue(analogReadMilliVolts(0) * 2 / 1000.0);  // voltage divider 1:1
    node.sleepWhenDone();  // sleep as soon as everything is sent
    done = true;
  }
}
```

The example *Battery sensor* (*+ Device → Advanced: project, template, protection → From example*) is ready to use.

| Call | Meaning |
|---|---|
| `node.sleepWhenDone()` | done for this wake-up: sleep as soon as values, logs and HA commands are through. `node.sleepWhenDone(60)` sleeps 60 s this time. Call it again on every wake-up. Longer than *Sleep time*: Home Assistant shows the sensors as unavailable in between (`expire_after` follows *Sleep time*) – set *Sleep time* to the longest value instead; the build log warns. |
| `node.wakeReason()` | `SyWake::Start` (power-on, reset, flashing), `SyWake::Timer`, `SyWake::Pin` – ESP8266: the RST button during sleep also reports `Timer` |
| `node.wakeCount()` | wake-ups since power-on |
| `node.stayAwake()` | *Stay awake* is set – the device does not sleep |

Without `sleepWhenDone()` the device sleeps after *Awake at most* anyway. The build log notes that.

Each wake-up is a fresh start: `setup()` runs again and normal variables are reset. Values that must survive go into [persist variables](block-persist.html) (flash) – but write them rarely, not on every wake-up.

## What the device does on each wake-up

1. Outputs from the pin table go to their idle level right away (ESP32: they were held at that level during sleep).
2. WiFi and broker, then the retained commands from Home Assistant are fetched (switch, number, select). **Last change wins:** if your code changed a value locally (e.g. a button on the device), the device overwrites the old command.
3. Your code reports; `sleepWhenDone()` → sleep.

The Home Assistant discovery is only sent on the first start (and after new firmware); it stays retained at the broker. If the awake time is too short for all entries, the next wake cycles continue it. After a Home Assistant restart HA reads it from there, even while the device sleeps.

After power-on or flashing the device stays awake longer (up to 300 s) if it does not reach the network – time to set up WiFi via hotspot or Improv. After that it sleeps anyway; the restart without network of the block *network* is off with deep sleep (otherwise the waiting time would start over and over and drain the battery).

## Fast reconnect and safe sending over WiFi

From device library 0.17.0. Normally nothing to set; the values below are defines (device panel → tab **Parameters**).

- **Fast reconnect (ESP32):** after deep sleep the device connects straight to the last access point instead of searching (about 1 s instead of several). Channel and access point stay only in the RTC memory – never in flash or the log. If that fails, the next wake-up searches normally; after 2 failures in a row the fast way pauses for 20 wake-ups. `SY_WIFI_FAST` = `0` turns it off, `SY_WIFI_FAST_MS` (3000) is how long it waits before searching.
- **Before sleeping** the device waits up to 2 s (`SY_SLEEP_DRAIN_MS`) until the broker confirms everything sent. Without confirmation it reconnects **once** and sends everything again – not when *Awake at most* is reached.
- On that retry your code keeps running and may publish again: design events (counters, button presses, "door opened") to be idempotent – send a state or a running number instead of "+1".
- The discovery for Home Assistant only counts as delivered after this confirmation; otherwise the next wake-up sends it again.
- `SY_SLEEP_DIAG` = `1` is a measuring aid (ESP32, never in normal builds): one line per wake-up in the RTC memory (times to WiFi, broker and sync, awake time), printed as `[I] diag …` on the next start with the serial monitor open. No network names or addresses in it.

## Updates over the network

The app keeps the device awake for the update: if the firmware **on the device** uses deep sleep (not the current settings – so switching a device to deep sleep works over the network too), it sets *Stay awake* and waits until the device wakes up and confirms (at most sleep time + awake time + 1 min; with sleep time 0 up to 15 min – press the wake button). After the update – or if it fails or is aborted – the app clears the flag again.

*Stay awake* is also a switch in Home Assistant (*Stay awake*), e.g. to look at the live log. It ends by itself after **15 minutes** at the latest, even if nobody clears it.

## In Home Assistant

- **Sensors** get `expire_after` = 2 × sleep time + 60 s. If the device misses two wake-ups, HA shows them as *unavailable*. With sleep time 0 there is no fixed interval and therefore no `expire_after`.
- **Switches, numbers, selects** have no `expire_after` in Home Assistant. For a dead device HA keeps showing the last state – look at the sensors or *Last seen* in this app.
- **Online** stays *online* while the device sleeps (no last will – otherwise it would flicker offline on every sleep). This is deliberate, with a consequence: switches, numbers and selects stay *available* even when the device is dead (battery empty), and this app also shows it as online. Whether it is alive is shown by the sensors (`expire_after`) and *Last seen*.
- **Buttons** (`HaButton`) only arrive while the device is awake; a press during sleep is lost. Over WiFi a command only reaches a sleeping or offline device if it is retained (switch, number, select). Use a `HaSwitch` for commands that must arrive. The build log warns about this. Over LoRa buttons arrive (the gateway keeps them).

## With LoRa

From device library 0.15.0 a LoRa device (block *lora*) can sleep too – not a LoRa gateway, it must listen all the time.

- The radio state (counters, last command values) stays in the RTC memory during sleep. On waking the device sends right away – no restart message, no new discovery, no flash write.
- **Discovery over several wake cycles** (from 1.1.3): if not all entries got through, each further wake cycle first sends the next missing entry and then the values. With SF11 or SF12 in a band with 1 % airtime this can take many wake cycles; values arrive less often during that time. If an entry is still missing afterwards because of heavy radio interference or a gateway restart, restart the device or send the MQTT command `discovery`.
- **Commands:** over LoRa there is no retained command at a broker. The gateway keeps commands from Home Assistant – also button presses – until the device confirms them. They arrive in the receive window after the device's next packet; if the device has nothing to send in a wake cycle, it asks the gateway briefly anyway. Switch, number and select values survive the sleep in the RTC memory.
- The gateway reports the device *offline* after 30 minutes without a packet. Choose *Sleep time* + *Awake at most* below 30 minutes; the build log warns otherwise. If the wake pin wakes it too, choose at most 20 minutes of sleep time with SF11 or SF12 in a band with 1 % and with SF8 or SF9 in a band with 0.1 %: above that the device can show up as offline when the wake pin fires often (about every 1 to 3 minutes) and the airtime is used up. With sleep time 0 (only wake pin) the device is offline in Home Assistant between wake-ups.
- Before sleeping the device finishes a running send and waits for its confirmation; repeats only start within the first 3 s (`SY_LORA_SLEEP_FINISH_MS`) and within the airtime budget. Only a packet still unconfirmed after that is lost, and values still waiting for airtime are dropped – both count in *LoRa lost packets*. The next wake cycle sends fresh values.
- The build log shows the airtime per packet; from SF10 it warns how many values per hour fit.

## ESP8266
The ESP8266 can only wake by reset. For the timer, **connect GPIO16 (D0) to RST** – the app then refuses GPIO16 in the pin table.

- On some boards (e.g. some NodeMCU/D1 mini clones) **USB flashing does not work while the bridge is in place**. Remove it for flashing, put it back afterwards.
- A button between RST and GND wakes the device at any time. The ESP8266 cannot tell this apart from the timer – both count as `SyWake::Timer`.
- At most 3 hours of sleep (chip limit).

## ESP32

- Wake pins: ESP32 GPIO 0, 2, 4, 12–15, 25–27, 32–39; ESP32-S2/S3 GPIO 0–21; ESP32-C3 GPIO 0–5; ESP32-C6 GPIO 0–7. The app checks the pin.
- The wake pin needs a **defined level**: a pull-up (wake on low) or pull-down (wake on high). Do not rely on the internal pull resistors in deep sleep – use an **external** resistor (e.g. 10 kΩ to the idle level), plus a button or contact to the other level.
- Tested on the ESP32-C3 (wake by pin and by timer). ESP32 and ESP32-S2/S3 use the same path but are not tested yet.
- Outputs keep their level during sleep (pin hold), so a relay does not click.

## Battery life

The power drawn during sleep depends mainly on the board: USB-serial chip, voltage regulator and power LED often draw more than the chip itself (milliamps instead of microamps). For long battery life use a bare module or a board made for battery operation.
