# Push buttons with HA button events

Two push buttons show up in Home Assistant as **event entities of type button**. This makes the
triggers of HA 2026.12 work directly:

| In the automation | What happens at the button |
|---|---|
| *Button pressed* | once short – or 2×/3×/4× short in a row (number selectable) |
| *Button held* | pressed longer than `LONG_MS` (500 ms); HA repeats at the set interval |
| *Hold released* | released after holding |

**Hardware:** push buttons between `BUTTON1_PIN` (4) or `BUTTON2_PIN` (5) and GND. The board LED is
lit while a button is pressed.

**Button 2** counts no multi-press (`setMaxPresses(1)`) – then *pressed* comes right on release,
without waiting for a second press. Good for buttons that do only one thing.

**Important:** the device itself switches nothing – the effect lives in HA. Whatever must also work
without network (e.g. the staircase light) is better switched on site, as in the example
*Relay / switch in Home Assistant*.

Older HA versions show the events too (event entity), just without the new triggers.
