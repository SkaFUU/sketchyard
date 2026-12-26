# Block logs

`node.log(...)` goes to the serial port **and** over MQTT to the app – live, without a cable.

Device panel → tab **Blocks** → *Logs*. New devices get it switched on. Needs the broker (*Settings → Default credentials*).

## Writing

```cpp
node.log(SyLevel::Info, "Pump on, level %.1f %%", level);
node.log(SyLevel::Warn, "Sensor %s missing", "TEMP");
```

printf format, up to about 150 characters per line. Levels: `Debug`, `Info`, `Warn`, `Error`. The minimum level is a setting of the block (`logs: { level: debug }` in the device file; default `info`) – lines below it are skipped right away and cost almost nothing.

## Reading

Workspace → **Log** at the bottom → **Device live**. The library and the blocks write there too: start reason, network, OTA, time sync, warnings.

## Limits – so logging never stalls the device

- at most 10 lines per second (bursts up to 20); more are dropped and counted
- up to 16 lines are buffered while the broker is not reachable
- dropped lines are reported as `… lines dropped`

The serial port always gets every line (115200 baud).

## When the network was down

The newest 16 lines wait on the device and arrive once the broker is reachable again. The library writes what went wrong, so you can see it without a cable:

- `Network lost` / `Network back after 95 s`
- `Network up only 42 s after start` (WiFi took long at boot)
- `MQTT 192.0.2.10:1883 not reachable` (or `refused (rc 5)` = login rejected) – once per outage – and later `MQTT connected after 120 s (7 attempts failed)`
- hotspot on/off (block network, *Hotspot*)

The buffer lives in RAM: lines from before a restart are gone; the start line shows the reset reason.
