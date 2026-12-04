# Step sequence in PLC style (irrigation)

A sequence like in a sequential function chart (SFC/GRAFCET), in C++:

```
Idle ──start──▶ Pre-run ──3 s──▶ Circuit 1 ──time 1──▶ Circuit 2 ──time 2──▶ Pressure relief ──3 s──▶ Idle
                (valve 1)        (pump + V1)           (pump + V2)           (V2)
Stop: from every step straight back to idle
```

**Structure in `src/irrigation.cpp`**
1. **Transitions** – a `switch` over the active step; if the condition is met, `next(...)`.
2. **Actions** – the outputs depend only on the active step, in one single place (`actions()`).
   No setting/resetting all over the code.
3. **Step time** – a `plc::TON` that restarts when the step is entered.
4. **Start edge** with `plc::R_TRIG` – a held button does not start the sequence again.

**Home Assistant:** buttons *Start*/*Stop*, display *Step* and *Step time remaining*, run times of
the circuits in minutes (under *Configuration*, kept across restarts). Run time 0 = skip circuit 2.

**Hardware:** pump and valves via relays – default **active LOW** like most relay modules
(`OUTPUT_ACTIVE_HIGH = 1` for active HIGH); at start first the idle level, then output. Push
buttons to GND. Pins in `src/config.h` or as parameters.

**Safety:** the stop button is an operating element, **not an emergency stop**. An emergency stop
belongs in the hardware (contactor), independent of the software.
