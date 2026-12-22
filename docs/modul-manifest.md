# Module manifests of the pin table (A22)

Every type of the pin table (input, relay, BME280, display …) is described by one JSON file in
`server/src/modules/<id>.json`. The server reads them at start (`server/src/modules.ts`, `loadModules()`), checks
them and builds everything from them: type lists, pin checks, the constructor in `sketchyard_io.h`, libraries and
Home Assistant entities. The web app gets the part it needs from `GET /api/modules`.

The built-in manifests are bundled with the app. Own modules (format 1b, A23) come from the data folder or from Git, fixed to one commit – see *Own modules (1b)* below. There is no catalogue.

## Adding a module

1. Device library (`device-lib/`): class `Sy<Name>` in its own header (e.g. `SketchyardBH1750.h`), constructor
   arguments in a fixed order, `begin()`/`loop()` like the existing sensors, HA attach methods.
2. `server/src/modules/<id>.json`, see below.
3. `server/src/modules.ts`: one import line and the id in `MANIFESTS` (the order there is the order in the
   type selection and in all lists). Static imports are needed: `tsc` copies only imported JSON to `dist/`.
4. Docs: an entry in `tools/docs/components.ts` (example row, wiring, options, sketch). `tools/test/docs-check.ts`
   fails without it. Titles and help of the existing types live in `web/src/lib/texts.ts`; a new module brings
   its own `title`/`help` in the manifest instead.
5. Golden files: a new type changes the type lists, so regenerate them on purpose and check the diff:
   `$env:UPDATE_GOLDEN=1; npx tsx --import ./test/lang-de.ts --test test/io-golden.test.ts` (in `server/`).
6. Tests: `npm test -w server`, `npm run check -w server`, `npm run check -w web`,
   `npx tsx tools/docs/build.ts` and `npx tsx tools/test/docs-check.ts`.
7. Optional, an example in `device-lib/Sketchyard/examples/<Name>/` with `example.json`. Its `io` rows give
   `pin`, `pin2` and the extra pins `pins.<name>` either as one number or per board family, e.g.
   `"pins": { "busy": { "esp32": 4, "esp32c3": 3, "esp8266": 13, "rp2040": 2 } }` (`rp2350` falls back to
   `rp2040`). A family without `pin`/`pin2` cannot create the example (“has no pins for this board”); a missing extra pin is just left out (extra pins
   are optional). Pins must pass the pin check of every listed family – `npx tsx tools/test/io-build.ts` (and
   the gallery test in `npm test`) catch strapping and UART0 pins.

The web app shows a new module with a generic form: I2C address, extra pins, its own fields (`params`), the
power/button rows (`refs`) and the calls (`calls`) in the palette and the code hint.

## Fields

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Type in the device file (`type:`), `a-z 0-9 _`, 2–16 characters, starts with a letter. |
| `text` | yes | Short German text in the comment of `sketchyard_io.h` (max. 32 characters). |
| `title` | yes | `{ "en": …, "de": … }`, name in the type selection. |
| `help` | no | `{ "en": …, "de": … }`, help line in the row options. |
| `group` | yes | `basic` \| `sensor` \| `hardware`: group in the type selection. |
| `class` | yes | C++ class in the device library. |
| `include` | no | Header of the class (`SketchyardBME280.h`); without it the class is in `SketchyardIO.h`. |
| `libs` | no | `[{ "lib": "Name@x.y.z", "header": "Main.h" }]`. Entered into the device when a row uses the type. `header`: if the user's own code includes it, the library stays when the row is removed. One library name has the same header in all manifests. |
| `esp32Only` | no | `true`: error on other chips. |
| `families` | no | Pin families the type works on (`esp32`, `esp32c3`, `esp32s3`, `esp8266`, `rp2040`, `rp2350`, `avr328`, `avr2560`). Other boards: error in the pin check, the type is greyed out in *+ Row*. Without it: all. |
| `minLib` | no | Smallest Sketchyard device library (`x.y.z`) that has the module's class. A device fixed to an older library gets the error *Module X needs the device library x.y.z or newer* in the pin table instead of a compile error. For built-in modules the library bundled with the app always counts as new enough; an own module whose `minLib` is above the bundled library is blocked there too. The build stops with the same error. Built-in modules: `minLib` = the release version in which the module's library code ships (release step: set it to the new version). `server/test/version.test.ts` checks this against the CHANGELOG and `library.properties`. |
| `check` | yes | Pin check, see below. |
| `features` | no | `switch` (HA switch, interlock/run-time limit), `precision`, `offset`, `keep`, `rom`. Each switches on an existing generator step of the built-in types. Built-in only: `ext` (also allowed on an extension board), `extonly` (only on an extension board – check `kind`, pins `in`/`out`). |
| `refs` | no | `power` and/or `button`: the row may name a power-switch row / button row (`power:`, `button:`). |
| `pins` | yes | Pin list, first entry is always `pin`. See below. |
| `i2c` | for I2C | `{ "addresses": ["0x76", "0x77"] }`, lower case; the first is the default. |
| `uart` | for UART | `{}` or `{ "share": true }`: the row needs a serial port, see *UART* below. |
| `ctor` | yes | Constructor arguments as a template, see below. |
| `maps` | no | `{ "field": { "value": "C++::Name" } }` for the `\|map` filter. |
| `ha` | no | Home Assistant entities, see below. Without `ha` the row has no HA checkbox. |
| `params` | no | Own fields of a new module, see below. |
| `calls` | no | `[{ "code": ".lux()", "text": { "en": …, "de": … }, "action": true }]`: palette and code hint. `code` is the part after `io.NAME`; `action: true` = statement (inserted with `;`). |

### Pins

```json
{ "key": "pins.dc", "role": "DC", "need": "out", "required": true }
```

- `key`: `pin` (always first), `pin2`, or `pins.<name>` (extra pins, stored in the row as `pins: { name: gpio }`).
- `need`: `in`, `out`, `adc`, or `i2c` (input and output with pull-up: buses).
- `share`: `i2c` (`pin` = SDA and `pin2` = SCL, both with `share: "i2c"`; rows on the same pair share the bus)
  or `ow` (1-Wire: several rows on one pin).
- `cap`: `pwm` or `irq` with `check: "basic"`; with `check: "kind"` only `irq` on an input (`need: "in"`), for example ECHO of the HC-SR04. The pin table then shows an error on a pin without interrupt and lists the pins that have one.
- `role`: name in messages and in the board picture (English, translated). UART pins use `RX` (`need: "in"`) and `TX` (`need: "out"`), seen from the board; the board picture then shows the direction and the module pin: `← NAME TX` / `→ NAME RX`.
- `peer`: only on `pin`/`pin2` with `role` `RX`/`TX` (on `pins.*` the manifest is rejected): name of the module pin when it is not TX/RX (A-Z, a-z, 0-9, max. 8), e.g. `RO`/`DI` on an RS485 converter (MAX485).
- `required`: only for `pins.*`; a missing pin is an error.

### Pin check (`check`)

- `basic`: exactly one pin (`in`/`out`/`adc`, optionally `cap`), like input, relay, PWM, analog, pulse.
- `sensor`: data pin needs input, output and pull-up (DS18B20, DHT22, I2C sensors), bus sharing by `share`.
- `kind`: every pin by its `need`; `required` extra pins must be set (power switch, battery, GPS, displays).
- `net`: no pin at all (`pins: []`), the value comes over the network (Modbus TCP). The device needs the block
  `network`, otherwise error. Not together with `features`, `refs`, `i2c` or `esp32Only`; `ctor` must not use
  `{pin…}`. The row has no `pin` (a row with `pin` is refused), the web app shows *network, no pin*.

### Constructor (`ctor`)

Each entry is one argument. Placeholders in `{}` are replaced; text outside placeholders may only contain
C++ names, numbers, `.`, `:`, `&`, `-` and spaces.

| Placeholder | Result |
|---|---|
| `{pin}`, `{pin2}`, `{pins.rst}` | Field of the row (GPIO). |
| `{field=default}` | Field of the row, otherwise the default (the default must equal the one in the C++ class; docs-check compares). |
| `{field=default\|f}` | Number: whole numbers as they are (`2`), others with `f` (`0.5f`). |
| `{field=default\|map}` | Looked up in `maps.field`, e.g. `{start=off\|map}` → `SyStart::Off`. |
| `{field=default\|is:high}` | `true` if the field equals `high`, else `false`. |
| `{field=\|str}` | C++ string `"…"`. Only for `text`/`host` params, `label` and `unit` (their values never contain `"` or `\`). |
| `{@invert}` | Inversion of an input (field `invert`, default by `pull`). |
| `{@power}` | `&ROW` of the power switch row or `nullptr` (needs `refs: ["power"]`). |
| `{@rom}` | ROM address array of a DS18B20 or `nullptr`. |
| `{@wire}` | I2C bus object (`Wire`, `Wire1`) chosen by the pin pair. |
| `{@addr}` | I2C address `0x..` (needs `i2c`). |
| `{@scale}` | Four scaling numbers of an analog input, default `0, Class::RAW_MAX, 0, Class::RAW_MAX`. |
| `{@uart}` | `SyUart` object the app assigned to the row (`sy_uart0` …, needs `uart`). |

Example (relay): `["{pin}", "{active=low|is:high}", "{start=off|map}"]` →
`SyRelay RELAY1{5, false, SyStart::Off};`

### UART (`uart`)

Modules on a serial port (GPS, later Modbus RTU, DFPlayer) set `uart` and use `{@uart}` in `ctor`.
Needs `check: "kind"`; `pin` = RX (the board receives, `need: "in"`), `pin2` = TX (optional, `need: "out"`).
The class takes a `SyUart&` (`sy/uart.h`) and calls `begin(baud, cfg, rxBuf)` / `end()`; read only in `update()`
(loop), never in an interrupt.

The app assigns one UART per RX/TX pair (`uartBuses()` in `io.ts`) and writes it into `sketchyard_io.h` before the rows:

| Family | UARTs for rows | Way |
|---|---|---|
| ESP32, ESP32-S3 | 2 | `Serial1`, `Serial2` (any pins) |
| ESP32-C3 | 1 | `Serial1` |
| ESP8266 | 2 | `SoftwareSerial` (RX not GPIO16; note above 19200 baud) |
| RP2040, RP2350 | 2 HW + 2 PIO | `Serial1`/`Serial2` if RX/TX fit one hardware UART, otherwise `SerialPIO` (note “runs via PIO”) |
| AVR | – | error |

`Serial1`/`Serial2` used by the project code are taken last (note). Too many UART rows: error on each row.
`share: true`: rows on the same RX/TX pair share one UART (a bus, e.g. Modbus RTU) and must have the same
`baud` (and `parity`/`stop`, if the module has them); without `share` the same pins are *used twice*.

ESP8266: the SoftwareSerial interrupt buffer is sized from the baud rate (edges for about 50 ms between
two `loop()` runs: 9600 baud ≈ 1.9 KB, 19200 baud ≈ 3.8 KB heap) instead of the library default (≈ 10 KB
with a 256-byte buffer).

RP2040/RP2350: if the core option *Debug port* is set to `Serial1`/`Serial2` in the Arduino IDE, the core
writes its debug output to that UART. Sketchyard does not see this option: leave the debug port off (or on
`Serial`) when a row uses that UART.

```cpp
SyUart sy_uart0{SyUart::HW, 1, 16, 17};  // GPS
SyGnss GPS{sy_uart0, 9600, nullptr, SyGnss::NO_PIN, true, 10000};
```

### Home Assistant (`ha`)

One entity:

```json
"ha": { "entity": "HaNumber", "variants": [{ "if": { "ha_as": "light" }, "entity": "HaLight", "extra": "HaLight::Brightness" }] }
```

`unit: true`, `precision: true` and `stateClass: "measurement"` pass the row's unit/precision/state class on.

Several entities (sensors, battery, GPS):

```json
"ha": { "entities": [
  { "v": "t", "suffix": "_t", "name": "Temperature", "attach": "attachT", "icon": true },
  { "v": "h", "suffix": "_h", "name": "Humidity", "attach": "attachH" }
] }
```

- `suffix`: end of the HA key, `a-z 0-9 _`, **at most 8 characters**, unique within the module.
- `name`: English text (translated with the server dictionary, `server/src/i18n/de.ts`; `server/test/modules.test.ts`
  checks the entry exists) or `{ "en": …, "de": … }`.
- `cls`: HA class, default `HaSensor`. `attach`: method of the module class. `icon: true`: the row's icon applies
  to this entity. `v`: value id for the sensors (`t`, `h`, `p`).
- `if` (optional, A23c LCD): the entity exists only when all named fields have these values, e.g.
  `{ "suffix": "_l3", …, "if": { "size": "20x4" } }`. Only own `enum` fields (`params`) with one of their
  `values`; plain string comparison, no expression. Without a value in the row the default from `ctor`
  (`{size=16x2|map}`) applies, else the first enum value (`entityActive()` in `modules.ts`).

**Key length:** the device library keeps HA keys in buffers of 42 characters. The key is the row name
(max. 32 characters: `[A-Z][A-Z0-9_]{0,31}`, in lower case) plus the suffix (max. 8), so at most 40.
The loader refuses longer suffixes.

### Own fields (`params`)

```json
"params": { "gain": { "type": "enum", "values": ["low", "high"], "title": { "en": "Gain", "de": "Verstärkung" } } }
```

- Name: `a-z 0-9 _`, max. 24 characters, not one of the core fields of a row (`name`, `pin`, `interval_ms` …;
  list `CORE_KEYS` in `modules.ts`). Core fields can be used in `ctor` directly.
- `type`: `int`, `number`, `enum` (with `values`), `bool`, `text`, `host`; `min`/`max` for numbers.
  `host` = IPv4 address or host name (no `http://`, port, user or password; `isHost()` in `modules.ts`).
- `required: true`: a row without the field is an error; the form marks it with `*`.
- The server checks the values of a row (`validateIo`); the web app shows one form field per entry.
- Use the field in `ctor` with its default: `{gain=low|map}`.
- Core fields `interval_ms`, `unit`, `precision` used in `ctor` (or `ha.unit`/`ha.precision`) get a form field
  in the web app as well.

## Checks of the loader

`loadModules()` stops the server start with `module manifest <id>: <field>: <message>` on any error: unknown or
duplicate id, missing texts, library format or header differing between modules, wrong pin keys/needs, basic
module with more than one pin, I2C without the SDA/SCL pair or without addresses, unknown placeholder or helper,
`|map` without `maps`, `pins.*` in `ctor` that is not in `pins`, `@addr` without `i2c`, `@power` without `refs`,
`@uart` without `uart`, `uart` without `check: "kind"`/RX on `pin`/`{@uart}` in `ctor`,
too long or duplicate suffix, entity `if` with a field that is no own `enum` field or with an unknown value,
`params` named like a core field, malformed `calls`.

## Own modules (1b, A23)

An own module is a folder outside the app: `DATA/modules/<id>/` (local) or `DATA/modules/git/<repo>@<commit>/`
(fetched from Git). `SKETCHYARD_MODULES_DIR` replaces `DATA/modules`: the HA app sets it to `/config/modules`
(`map: addon_config:rw` in config.yaml, for the user the Samba share `addon_configs`); Docker and local leave it
unset. `server/src/ownmodules.ts` reads them at start, on *Settings → Own modules → Read again* and
after adding/removing (`scanOwnModules()`), and adds them behind the built-in ones (`setOwnModules()`): the
type lists in `io.ts`/`iotable.ts` are refilled in place, so the built-in order and the golden files stay the
same. User documentation: page *Own modules* (`tools/docs/pages/*/own-modules.md`).

**Folder:** `module.json`, `library.properties` (name not `Sketchyard`), `LICENSE`, `src/<include>`. When
building, the folder becomes a `dir:` line in `sketch.yaml`; a hash over its files goes into the firmware id.

**Additional required fields in `module.json`:**

| Field | Meaning |
| --- | --- |
| `format` | `1` |
| `version` | `x.y.z` of the module |
| `license` | SPDX name, e.g. `MIT` (`A-Z a-z 0-9 . + - ( )` and space, max. 64) |

The field `own` must not be in `module.json` (the server sets it). All other fields and checks are the same as
for the built-in manifests.

**Refused** (the module stays in the list with the reason in en/de, the others load; a device using it gets
*own module “…” is not available: …* when saving or building):

- id of a built-in module, folder name ≠ id (local), the same id twice,
- `module.json` missing/not JSON/not an object, `format`/`version`/`license` missing or wrong,
- `library.properties`, `LICENSE` or `src/<include>` missing,
- a `.h/.hpp/.c/.cpp` file with the name of a file of the device library, `class` that exists in the device
  library,
- a `.h/.hpp` file with the name of a header of the Arduino core or of a library a built-in module uses
  (`WiFi.h`, `Wire.h`, … – list `CORE_HEADERS` in `ownmodules.ts`, not complete), case ignored,
- links, names other than `A-Z a-z 0-9 _ . -`, Windows device names (`CON`, `aux.h`, `COM1` …), a name ending
  in `.`, more than 300 files, more than 1 MB,
- any check of `loadModules()` together with the built-in and the already accepted modules.

**Git:** only `https://` without `#`/`?` and without user name/password in the address (private repositories
are not supported – a token would end up in the job title, the list and `.sketchyard.json`; old entries are
shown without it), only the full 40-character commit hash (no branch, no tag), and the request must confirm
`trust: true`. The clone is limited to 50 MB and 120 s (`CLONE_LIMITS`). Addresses in the LAN or on localhost
are allowed on purpose (own Git server at home); the trust tick is the safeguard. The server clones without checkout and writes the files of exactly this
commit's tree (only file modes 100644/100755; links and submodules refused, same limits as above). On any
error nothing stays in `DATA/modules`. API: `GET /api/modules/own`, `POST /api/modules/own/rescan`,
`POST /api/modules/own/git {url, commit, trust}`, `DELETE /api/modules/own?folder=…` (refused while a device uses
the module).

**Bundled modules** use the same format, only the location differs: `device-lib/modules/<id>/` in the repo
(`BUNDLED_MODULES_DIR`), shipped with the app. They are read with the own modules, listed with source
`bundled`, cannot be removed, and a local or Git module with the same id is refused. First one: `modbus_tcp`
(read only; host test `device-lib/modules/modbus_tcp/test/`, build check `tools/test/modbus-build.ts`, test slave
`tools/test/modbus-slave.ts`).
**Assistant "New module" (A23 step 2):** `server/src/modulewizard.ts` checks the input (`checkWizard()`) and writes
an I2C sensor frame (`wizardFiles()`): `module.json` (pins SDA/SCL with `share: i2c`, `i2c.addresses`, ctor
`["{@wire}","{pin}","{pin2}","{@addr}","{interval_ms=N}"]`, one HA entity and one call per value, plus `.ok()`),
`src/<Class>.h` (derives from `sy::IoItem`, starts the shared bus with `sy::i2cBegin`, entities stay
*unavailable* until the first valid `readValues()`; after 3 failures NAN + unavailable), `library.properties`,
`LICENSE` (MIT/BSD-2/BSD-3 with the author from the form – required, no default) and `README.md` in the language of
the request (German text in `server/src/i18n/wizard-readme-de.ts`). `createOwnModule()` in `ownmodules.ts` refuses
ids of built-in, bundled and existing own modules, an existing folder and classes/includes of other own modules,
writes to a `.tmp` folder, runs the same checks as a scanned module and only then renames it.
API: `POST /api/modules/own/new`.

**ZIP:** `GET /api/modules/own/zip?folder=…` packs any listed module (also bundled/Git) with the top folder
`<id>/`. `POST /api/modules/own/zip[?overwrite=1]` (multipart, max. 2 MB, `MAX_ZIP_BYTES`) unpacks with an own
parser before anything is written: no `\`, absolute paths, drive letters, `..`, names failing the folder name
rule, links (Unix mode), encrypted entries, more than 300 files or more than 1 MB (declared and actually inflated,
size and CRC compared); `__MACOSX/` and `.DS_Store` are skipped, one common top folder is stripped. Then the
same checks as a local folder. An id owned by a built-in, bundled or Git module, or by an accepted local module
in another folder, is refused; an existing local module returns `{exists}` and is only replaced with
`overwrite=1` (old folder kept until the new one is in place). User documentation: page *Own module in 10
minutes* (`tools/docs/pages/*/module-wizard.md`). Tests: `server/test/modulewizard.test.ts`; build check
`tools/test/wizard-build.ts`.
Tests: `server/test/ownmodules.test.ts` with a small Git server on 127.0.0.1 (`server/test/git-server-helper.ts`).
