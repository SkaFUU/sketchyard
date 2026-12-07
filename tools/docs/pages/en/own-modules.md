# Own modules

An own module adds a new type to the pin table – for example a sensor that Sketchyard does not know yet. It
appears in the type selection with the mark *(own module)* and works like the built-in types: pin check,
constructor in `sketchyard_io.h`, Home Assistant entities.

**An own module is code that runs on your device.** Use only modules whose source you trust. Sketchyard
checks the form of a module, not what its code does.

## Where modules come from

- **Local:** copy the module folder into the folder `modules` in the Sketchyard data folder (the path is in
  *Settings → About → Data folder*), then *Settings → Own modules → Read again*. The folder name must be
  the id of the module. In the Home Assistant app the folder `modules` is in the app's config folder instead
  (Samba share `addon_configs`, see [Own module in 10 minutes](module-wizard.html)).
- **Git:** *Settings → Own modules → Fetch module from Git*: the address (`https://…`) and the **full commit
  hash** (40 characters). A branch or tag is not accepted – the module stays exactly at this commit, also
  when the repository changes later. Tick *I trust this module* first. A newer version is a new fetch with
  the new hash. Public repositories only: an address with user name, password or token is refused. Fetching
  stops after 50 MB or 2 minutes.
- **Assistant:** *New module …* creates an I2C sensor module from a form; any module can be downloaded as ZIP
  and uploaded again – see [Own module in 10 minutes](module-wizard.html).
- **Bundled:** some types come as a module with Sketchyard, for example [Modbus TCP](modbus-tcp.html) and the [sensor modules](sensor-modules.html) (BMP180, ADS1115, MPU-6050, HC-SR04). They are
  listed with the source *bundled*, use the same format and cannot be removed. An own module with the same id
  is refused.

## What a module folder contains

```
my_sensor/
  module.json          manifest: id, pins, constructor, Home Assistant …
  library.properties   Arduino library description (name must not be Sketchyard)
  LICENSE              licence of the module
  src/MySensor.h       the class named in module.json (include)
```

`module.json` has the same fields as the built-in types, plus three required ones:

```json
{
  "id": "my_sensor",
  "format": 1,
  "version": "1.0.0",
  "license": "MIT",
  "text": "My light",
  "title": { "en": "My light sensor", "de": "Mein Lichtsensor" },
  "group": "sensor",
  "class": "MySensor",
  "include": "MySensor.h",
  "check": "kind",
  "pins": [
    { "key": "pin", "role": "SDA", "need": "i2c", "share": "i2c" },
    { "key": "pin2", "role": "SCL", "need": "i2c", "share": "i2c" }
  ],
  "i2c": { "addresses": ["0x23"] },
  "ctor": ["{@wire}", "{@addr}", "{interval_ms=2000}"],
  "ha": { "entities": [{ "v": "l", "suffix": "", "attach": "attach" }] }
}
```

The description of all fields is in the developer documentation *Module manifests* (`docs/modul-manifest.md`
in the source code).

## When a module is refused

A refused module stays in the list with the reason; the other modules load anyway. A device that uses a
refused module cannot be saved or built until the module is fixed. Reasons are for example:

- the id is one of a built-in type or of a bundled module, or two modules have the same id,
- `LICENSE`, `library.properties` or the header from `include` is missing,
- a file has the same name as a file of the Sketchyard device library, or the class already exists there,
- a header has the name of one of the Arduino core or a bundled library (`WiFi.h`, `Wire.h` …),
- links in the folder, file names with other characters than `A-Z a-z 0-9 _ . -`, Windows device names like
  `CON` or `aux.h`, a dot at the end of a name, more than 300 files or more than 1 MB.

## Building and removing

When building, the module folder is used as a library of the device. Every change in the module folder
gives a new firmware id, so the device is built again.

*Remove* deletes the module folder. As long as a device uses the module, Sketchyard refuses – first change
the type in the pin table of these devices.
