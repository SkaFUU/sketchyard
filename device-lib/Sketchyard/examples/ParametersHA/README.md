# Parameters from Home Assistant (kept across restarts)

An on/off controller (heating) with three settings in HA: **setpoint**, **hysteresis**, **mode**
(off / auto / manual on). Plus temperature and "heating" as display.

**Kept across restarts – how it works:**
- `setRestore(true)`: after a restart the device fetches the last reported value from the broker
  and calls the callback with it – like a retentive memory bit.
- `setCurrentState(x)`: only the **start value**, if nothing is stored at the broker yet (first
  start).
- The controller switches only once the values have arrived (3 s after connecting to the broker).
  Without broker it works with the start values from `config.h` after 60 s. Until then: output off.

So a restart can never run off with a wrong setpoint.

**Hardware:** none needed – the temperature is simulated (rises while heating, falls otherwise).
For a real sensor: transmitter 0–3.3 V at `MEASURE_PIN`, parameter `SIMULATION = 0`, measuring
range `MEASURE_MIN`/`MEASURE_MAX`. Output at `OUTPUT_PIN` (5), default **active LOW** like most
relay modules (`OUTPUT_ACTIVE_HIGH = 1` for active HIGH).

The settings are in HA under *Configuration* of the device (`setEntityCategory(Config)`).
