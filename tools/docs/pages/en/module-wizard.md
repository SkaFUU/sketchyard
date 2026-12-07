# Own module in 10 minutes

The assistant *New module* creates the frame of an [own module](own-modules.html) for an I2C sensor:
`module.json`, a header with the class, `library.properties`, `LICENSE` and `README.md`. The frame is valid
and builds right away – you only fill in the part that reads the sensor.

## 1. Create

*Settings → Own modules → New module …*

- **id:** the name of the type in the pin table, `a-z 0-9 _`, 2–16 characters, starts with a letter. It must
  not belong to a built-in type, a bundled module or an own module you already have.
- **Title** in English and German, at most 32 characters each.
- **I2C addresses:** 1–8 addresses from `0x08` to `0x77` (7 bit), separated by commas. The first one is the
  default in the pin table.
- **Measure every ms:** 100 to 3 600 000, default 10 000.
- **C++ class:** left empty, it is `Sy` + id (e.g. `SyBmp180`). The name must not start with *Sketchyard*.
- **Values:** 1–4 measured values. For each: a key (`a-z`, 1–4 characters, e.g. `t`, `p`), the name in English
  and German, the unit, the Home Assistant device class (e.g. `temperature`, may be empty) and the decimals.
  Every value becomes an entity in Home Assistant and a call in the code (`.t()`).
- **License:** MIT, BSD-2-Clause or BSD-3-Clause.
- **Author:** your name or nickname. Required – it goes into `LICENSE` and `library.properties`. Sketchyard
  puts nothing of its own there.

The module then lives in the folder `modules/<id>` of the data folder and is in the pin table right away. It
has the pins SDA and SCL and shares the I2C bus with other I2C types.

## 2. Fill in the reading part

The class is in `src/<Class>.h`. Two places are marked `TODO`:

- `setup()` – called once after start (and after errors), e.g. to switch the sensor into a measuring mode.
  If the sensor needs nothing, leave `return true;`.
- `readValues(float v[])` – reads the sensor and writes the values into `v[0]`, `v[1]` … in the order from the
  assistant. Return `true` when all values are valid.

Helpers in the class: `writeReg8`, `readReg8`, `readReg16` (big-endian) and `readRegs`. There is an example as
a comment in the code:

```cpp
uint16_t raw;
if (!readReg16(0x00, raw)) return false;
v[0] = raw * 0.01f;
return true;
```

**As long as `readValues()` is not filled in, it returns `false`.** The values stay `NAN` and Home Assistant
shows the entities as *unavailable* – never a 0. The same after three failed measurements in a row. An
invalid value is always `false` or `NAN`, never 0. No `delay()` over 10 ms: the device keeps running while the
sensor measures.

After every change, raise the `version` in `module.json` and `library.properties`, then *Read again* and build
the device. The module's `README.md` has a checklist for before you pass it on. Complete I2C modules to look at: the bundled [sensor modules](sensor-modules.html) BMP180, ADS1115 and MPU-6050 (folder `device-lib/modules` in the repository).

## 3. Where the folder `modules` is

- **Local (Windows, Linux):** in the Sketchyard data folder – on Windows `%LOCALAPPDATA%\Sketchyard\modules`,
  on Linux `~/.local/share/sketchyard/modules`. If `SKETCHYARD_DATA` is set, there. Edit the files directly and
  click *Read again*.
- **Home Assistant app:** in the app's config folder. With the app *Samba share* that is the share
  `addon_configs`, folder `…_sketchyard/modules` (an id of the app repository comes first). In *Studio Code
  Server* it is `/addon_configs/…_sketchyard/modules`. Whether the *File editor* shows it depends on its
  settings. The folder is part of the app's backup. Edit there, then *Read again* – or use the ZIP route.
- **Docker:** in the volume of the data folder. With the example from [Docker](docker.html) (`./data:/data`) it is
  on the host at `./data/modules`. Edit there, then *Read again* – or use the ZIP route.

## 4. The ZIP route

1. In *Settings → Own modules*, click **ZIP** next to the module: you get `<id>-<version>.zip`.
2. Unpack, edit on your PC (e.g. in VS Code or the Arduino IDE), pack it as a ZIP again. One common top
   folder in the ZIP is fine.
3. Choose **Upload module (.zip)**. Sketchyard checks the ZIP exactly like a module folder (see
   [When a module is rejected](own-modules.html)) and also: at most 2 MB, no paths with `..` or a drive, no
   links, no password. A rejected ZIP changes nothing.
4. If the module already exists, Sketchyard asks whether to replace it. Without *Replace* the old module
   stays. An id that belongs to a bundled, built-in or Git module is never replaced.

The same ZIP is how you pass the module on to others.
