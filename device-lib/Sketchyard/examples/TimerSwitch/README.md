# Timer switch with sun times

Shutter and outdoor light by time of day and position of the sun – with the block **Time** (`time`).

| What | When |
|---|---|
| shutter up | sunrise, on weekdays not before 6:30, Sat/Sun not before 8:00 |
| shutter down | 15 min after sunset |
| outdoor light on | sunset |
| outdoor light off | 23:00 |

The times are in `src/config.h`.

## Setup

1. Device → **Blocks** → switch on *Time*: choose the time zone (empty = like the app) and enter
   latitude/longitude for the sun times (*take the location from Home Assistant*). Without
   coordinates the fallback times from `config.h` apply.
2. Device → **I/O**: check the pins of the two shutter relays, the light relay and the push button.

## Safe without a valid time too

- Until the clock is set (`node.timeValid()`), **nothing switches by time**. This applies after a
  start without network and as long as no NTP server is reachable (fallback: the Sketchyard app
  sends the time via MQTT).
- A switching time only fires in the **first 5 minutes** after it and at most once a day
  (`src/switchtime.h`). A restart at 14:00 does not catch up on the run of 6:30.
- The block switches daylight saving time by itself.
- HA switches, the push button and the switch **Automatic** (off = by hand only) always work.

## Interlock

`SHUTTER_UP` and `SHUTTER_DOWN` are interlocked in the pin table: when one direction is switched
on, the other goes off at once, the new one follows after a 500 ms pause. Each direction runs at
most `RUN_TIME_MS` (sketch) or 60 s (pin table, emergency brake), even if it was switched on in HA.

## In Home Assistant

- *Shutter up*, *Shutter down*, *Outdoor light* (switches from the pin table)
- *Automatic* (switch, state kept after a restart)
- *Sun times today* – "up 07:12, down 16:20"
- Diagnostics: *Time valid*, *Last time sync*
