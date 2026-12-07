# Modbus TCP (read)

The type **Modbus TCP** reads one value per row of the pin table from a device in the network: inverter,
energy meter, heat pump, PLC. It needs no pin – the device fetches the value over WiFi or Ethernet.
It comes with Sketchyard (*Settings → Own modules*: source *bundled*) and uses the same format as an
[own module](own-modules.html).

**Read only.** Writing (setting registers or coils) comes later.

## Boards

ESP32, ESP32-C3, ESP32-S3, ESP8266 and the Pico with a network (Pico W over WiFi, WIZnet W5500-EVB-Pico over
Ethernet). The device needs the block [network](block-network.html). Without a network, on AVR boards and on
the Pico 2 the pin table reports an error.

## In the pin table

Device panel → tab **I/O** → **+ Row** → type *Modbus TCP*. Instead of the pin selection it shows *network,
no pin*. The fields:

| Field in the app | Default | Meaning |
|---|---|---|
| Device address | – (required) | IPv4 address (recommended, e.g. `192.0.2.50`) or host name |
| Port | 502 | TCP port of the device |
| Unit ID | 1 | slave address 0–255; with a gateway, the device behind it |
| Table | holding | `holding` (FC3), `input` (FC4), `coil` (FC1), `discrete` (FC2) |
| Register | 0 | address as sent, starts at 0 – *40001* in a manual is often 0 |
| Data type | u16 | `u16`, `s16` (one register), `u32`, `s32`, `f32` (two registers) |
| Word order | abcd | two registers only: `abcd` = high word first, `cdab` = low word first |
| Factor | 1 | value = raw value × factor, e.g. 0.1 |
| Measure every ms | 1000 | how often it is read, at least 100 |
| Unit, Decimals | – | for Home Assistant |

With `coil` and `discrete` exactly one bit is read; the data type does not matter there.

In the device file a row looks like this:

```json
{ "name": "POWER", "type": "modbus_tcp", "host": "192.0.2.50", "table": "holding", "reg": 4,
  "datatype": "f32", "unit": "W", "precision": 1, "ha": true, "device_class": "power" }
```

## Home Assistant

With **HA** a register becomes a *sensor*, `coil`/`discrete` a *binary sensor*. Until the first valid value and
after three errors in a row the entity is **unavailable** – Sketchyard never sends a 0 then.

## In the sketch

```cpp
if (io.POWER.ok()) node.log(SyLevel::Info, "%.1f W", io.POWER.value());
if (io.PUMP.isOn()) { /* … */ }
```

- `value()` – last valid value, `NAN` without a valid value
- `ok()` – `true` while the device answers (`false` after three errors in a row)
- `isOn()` – coil or discrete input is on
- `exception()` – code of the last Modbus exception of this row (2 = register does not exist …), 0 = none

## Behaviour in the network

- All rows with the same address and port share **one** connection and are read one after the other – never
  two requests to one device at the same time.
- A request waits at most 1 second for the answer. Waiting for the answer does not block: `loop()`, buttons and
  Home Assistant keep running.
- **Opening the connection** can block briefly (up to 0.5 s, at most one per cycle). If a device cannot be
  reached, a pause follows before the next attempt – so it does not block every round.
- If a device does not answer or answers wrongly, the connection is closed and opened again after a pause:
  1 s, 2 s, 4 s … at most 30 s. A Modbus exception (e.g. wrong register) does not close the connection.
- A **host name** is resolved when connecting; that can block longer (on the ESP32 without its own time limit). A fixed IP address (DHCP reservation in
  the router) is better.

## When no value comes

- Check address, port and unit ID – many devices only allow Modbus TCP after enabling it in their menu.
- Shift the register by one: some manuals count from 1 (*40001* = register 0).
- Nonsense values with 32 bits: try the other word order.
- `exception()` in the sketch shows what the device reports (1 = function not supported, 2 = register does not
  exist).
