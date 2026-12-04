# Roller shutter / blind with run time and tilt

A roller shutter or blind in Home Assistant: **open, close, stop, position (0–100 %)** and – for
blinds – **slat tilt**. The position is calculated from the run time, no sensor needed.

**Hardware**
- Two relays: `UP_PIN` (5) and `DOWN_PIN` (4). Default **active LOW** (pulls in at LOW, like most
  ready-made modules); for active HIGH set the parameter `MOTOR_ACTIVE_HIGH = 1`. At start first the
  idle level, then output – no twitching. **Interlock them electrically as well** (direction relay
  as change-over), so that both windings never get power – not even with a software fault.
- Optionally two push buttons to GND: `BUTTON_UP_PIN`, `BUTTON_DOWN_PIN`. A press moves, another
  press stops.

**Settings (parameters in the device definition)**
| Parameter | Meaning |
|---|---|
| `RUN_TIME_MS` | time from fully closed to fully open – measure it with a stopwatch |
| `TILT_TIME_MS` | time until the slats have turned from closed to open; `0` = shutter without slats |
| `CHANGEOVER_MS` | pause when changing direction (default 500 ms) |

**How the module calculates:** as with real blinds, the slats turn first when starting (tilt
time), then the curtain moves. After power-on the position is unknown: the first run goes to an
end (for an intermediate value first fully closed, then to the target). At the ends it runs 5 %
longer – this compensates small deviations again and again.

**Safety:** never both relays at once, pause when changing direction, switch-off after at most
130 % of the run time. Mark the device as **protected** in Sketchyard.

Tilt angles in HA 2026.12: optionally `cover.setTiltAngles(-90, 90)` – then HA knows which
position is "open".
