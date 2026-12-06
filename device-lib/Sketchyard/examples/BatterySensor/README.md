# Battery sensor

Battery device with deep sleep (block *sleep*). Wakes every 5 minutes, measures the battery,
reports to Home Assistant and sleeps again:

| Entity | Content |
|---|---|
| Battery | battery voltage in V |
| Wake reason | `start` (power-on, reset, flashing), `timer`, `pin` |
| Wake-ups | wake-ups since power-on |
| Stay awake | switch (Config): keeps the device awake, at most 15 min |

**Wiring:** voltage divider 1:1 (e.g. 2 × 100 kΩ) from battery + to GND, middle to `BAT_PIN`
(default GPIO34 on ESP32, 0 on C3/C6, 1 on S2/S3, A0 on ESP8266). Other dividers: `BAT_FACTOR`.

**ESP8266:** connect GPIO16 (D0) to RST, otherwise the timer cannot wake it. On some boards USB
flashing does not work while this bridge is in place – remove it for flashing. A0 measures
0–1 V on a bare module and 0–3.2 V on NodeMCU/D1 mini: set `BAT_ADC_FULL_MV` accordingly.

## Deep sleep

Device → Blocks → *Deep sleep*: sleep time (default 300 s), awake at most (30 s), wake pin (ESP32).

```cpp
void loop() {
  node.loop();
  static bool done = false;
  if (done) return;
  done = true;
  battery.setValue(readBatteryV());
  node.sleepWhenDone();  // sleep as soon as everything is sent
}
```

- Every wake-up is a fresh start: `setup()` runs again, normal variables are reset.
- `node.sleepWhenDone()` waits until values, logs and the retained HA commands are through.
- Updates over the network: the app keeps the device awake by itself and waits for the next
  wake-up.
- In Home Assistant the sensors become *unavailable* if the device misses two wake-ups.

More: documentation page *Block sleep*.
