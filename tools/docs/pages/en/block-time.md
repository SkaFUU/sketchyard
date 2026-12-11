# Block time

Local time over NTP, with daylight saving time, plus sunrise and sunset for your location. Without internet the app sends the time over MQTT once a minute instead.

Device panel → tab **Blocks** → *Time*. Needs the block *network*.

## Settings

| Setting | Meaning | Default |
|---|---|---|
| *Time zone* | by name, e.g. `Europe/Vienna` – daylight saving time included | the time zone of the app |
| NTP servers | up to two | `pool.ntp.org` |
| *Latitude*, longitude | for the sun times (optional) – **Take location from Home Assistant** fills them in | – |
| `ha` | diagnostic entities *Time valid* and *Last time sync* (with block ha) | on |

## In code

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
const uint8_t LIGHT = 4;

void setup() {
  node.begin();
  pinMode(LIGHT, OUTPUT);
}

void loop() {
  node.loop();
  if (!node.timeValid()) return;  // never switch on an unset clock
  SyTime t = node.time();
  sy::SunTimes s = node.sun();    // minutes after midnight, -1 = unknown
  bool dark = s.set >= 0 && (t.dayMinute >= s.set + 15 || t.dayMinute < 6 * 60);
  digitalWrite(LIGHT, dark);
}
```

| Call | Meaning |
|---|---|
| `node.timeValid()` | the clock has been set since the start (NTP or MQTT) – check before switching by time |
| `node.time()` | `SyTime`: `year`, `month`, `day`, `hour`, `minute`, `second`, `weekday` (1 = Monday … 7 = Sunday), `dayMinute` (0–1439), `epoch` (UTC), `utcOffset` (minutes) |
| `node.sun()` | `rise`, `noon`, `set` today in minutes after midnight (local time); -1 without coordinates or in polar day/night |
| `node.timeSinceSync()` | seconds since the last sync |
| `node.timeSource()` | `"ntp"`, `"mqtt"` or `""` |

The example *Timer switch* (*+ Device → Advanced: project, template, protection → From example*) shows a complete shutter and light control by sun times.
