# All features (every HA entity)

One Home Assistant entity of every type – no hardware, all values simulated, commands from HA show
up in the live log:

sensor, text sensor, binary sensor, switch, button, number, select, text, light (brightness, color
temperature, RGB), shutter with position and tilt, fan, climate, lock, scene, event, wall button
with HA button events (simulated: a double press and a 1 s hold every minute), device trigger,
tag reader.

To copy from: `setup()` shows how to set up each type. For real devices better start with one of
the other examples – they are split into modules.
