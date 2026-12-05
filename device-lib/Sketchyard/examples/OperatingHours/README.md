# Operating hours counter

Counts how long a machine runs and how often it starts, and reminds of the next service. Reports
to Home Assistant:

| Entity | Content |
|---|---|
| Operating hours | hours, `total_increasing` |
| Starts | number of starts (rising edge of RUNNING) |
| Service in | hours until the next service (negative = overdue) |
| Service due | problem sensor, on when the service is due |
| Service done | button: next service in `SERVICE_EVERY_H` hours (default 250) |
| Machine running | binary sensor from the pin table |

**Pin table** (device → tab I/O): row `RUNNING`, type *input*, pin 25 (ESP32) / 3 (C3) /
14 = D5 (ESP8266) / 3 (Pico). Contact to GND, internal pull-up.

## Persist variables

The counters are ordinary variables with `Persist<…>` in front:

```cpp
Persist<uint32_t> runMinutes("op_minutes", 0);
Persist<Service> service("op_service", {SERVICE_EVERY_H * 60UL, 0});
```

- The first argument is the **key** in flash. Keep it, otherwise the value starts again.
- At start, `node.begin()` reads the stored value. If there is none or it does not fit (other type,
  damaged), the start value applies; the log shows where the value came from.
- Changes are saved **together, at most once per interval**: device → Blocks → *Persist variables*,
  default 60 s. They are always saved before a planned restart and before an OTA update. A power cut
  loses at most the last interval.
- The sketch counts the seconds in RAM and only adds whole minutes to `runMinutes`. So the value
  changes at most once a minute – flash memory wears out with every write.

More: documentation page *Persist variables*.
