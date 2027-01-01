# Changelog

## 1.3.0 – Faster LoRa commands

<!-- minLib: LORA_POLL_MIN_LIB -->
- **New: commands from Home Assistant reach LoRa devices within seconds.** Before, a command waited for the next packet of
  the device, often half a minute. A device that stays awake now asks the gateway every 5 seconds (block *lora*, *Ask for
  commands every (s)*), as long as it uses at most a quarter of its airtime for that. The gateway tells its devices how
  often they may ask. **Update gateway and devices**; with an older gateway everything stays as before.
- **New: the gateway does not give up after 5 tries.** It repeats a command until the device confirms it, 60 minutes at
  most (block *lora_gateway*, *Commands valid for (min)*; 0 = without limit). The newest command for an entity replaces
  the older one. A command that was never sent also survives a restart of the device. An expired command is never sent.
  **If a device sleeps longer than 60 minutes, increase this time**, otherwise commands expire before it wakes up.
- **New: switches that do not jump back.** With *Switches do not jump back* in the block *lora*, Home Assistant shows a
  command as the new state at once, while it is still on its way. The device reports the real state again every 5
  minutes. Not for covers and locks.
- A LoRa device answers a command right away instead of collecting values for 2 seconds.
- **Fix: missing Home Assistant entries of LoRa devices that were running before their gateway.** When a gateway learned
  such a device, it only asked for its name and subscriptions. It now also asks for the entries. Update the gateway.

## 1.2.0 – Switch from ESPHome over the air

- **New: replace ESPHome on an ESP32 over WiFi.** Tick *ESPHome is still running on the device* in the flash dialog and
  enter the OTA password of ESPHome. Sketchyard sends the firmware with the OTA protocol of ESPHome, waits until the new
  firmware stays online without interruption (a good 2 min, LoRa gateway 6 min) and tells you if the device switched back to
  ESPHome, runs in safe mode (block status) or does not report in. Devices with the block sleep are kept awake
  meanwhile. The ESP8266 still needs USB once. Tested on an ESP32-S3 (Heltec
  Wireless Tracker) as LoRa gateway, including the way back to ESPHome with a wrong WiFi; other ESP32 types are not tested.
- **New: show the radio devices on the gateway.** `node.loraGateway()` tells the sketch of a LoRa gateway which device was
  heard last, with name, RSSI, SNR and age, e.g. for a display.

## 1.1.3 – Library updates and LoRa deep sleep

- **New device library:** if a new app version brings a device library with changes for a device, its card now shows
  this and what is new. The app compares with the library running on the device. There is no notice if the changes do not
  concern the device.
- **Fix: *Update* now really brings the new device library.** Before, *Update* and *Update all* built with the version
  set for the device again, and the notice stayed. Now *Install* and *Update all* have the option *Take the new device
  library* (on by default). The new version is only set if the build succeeds.
- **Fix: missing Home Assistant entries of LoRa devices with deep sleep.** With more than about seven entities, the
  device went to sleep before all entries were sent and still took them as done, so the rest never appeared in Home
  Assistant. Now it stays awake long enough after a start, and if a wake-up is too short, the next ones continue: first
  the next missing entry, then the values. This also works if a single entry does not fit into one wake-up (SF11/SF12 in
  a band with 1 % airtime), but then it takes many wake-ups. The device also no longer polls the gateway at every wake-up
  while values wait for airtime, only as often as it needs to stay online. In a band with 0.1 % airtime this
  works up to SF9 only. **Update the LoRa device itself;** the gateway can stay on its version.
- **Fix: LoRa devices without deep sleep wrongly shown as offline.** With a slow radio setting in a band with little
  airtime (SF12 with 1 %, SF8 and SF9 with 0.1 %), a device whose values were waiting for airtime contacted the gateway less than
  every 30 minutes, so Home Assistant showed it as offline again and again. Now it contacts the gateway in time. Update
  the LoRa device itself. Covered by a host simulation only.
- **History:** repairing a damaged project history now also works after another Git program cleaned up the folder
  (`git gc`). Before, an empty branch file went unnoticed and the history silently showed an old entry. Entries fetched
  from another repository (`git fetch`) no longer replace your own ones in a repair.
- **Tested on hardware:** an earlier state of the deep sleep fix over radio with two ESP32-S3 LoRa boards (start, two
  broker outages, 30 minutes between two requests); continuing within an entry and the new order are covered by a host
  simulation only. And flashing an Arduino Due through its native USB port on a PC.

## 1.1.2 – Live table and LoRa gateway

- **LoRa gateway:** the 30-minute minimum between two requests for missing Home Assistant entries now also holds when a
  command from Home Assistant is sent at the same time. An unanswered request keeps it across a restart of the gateway
  (counted from the restart). Update the gateway.
- **`SY_WATCH`:** the device now listens for the app's first request before it reports itself online. Before, that request
  could get lost and the live table started late.
- **History:** repairing a damaged project history no longer jumps back to an old entry if another Git program was used
  in the folder before, and it also works in histories with more than 20,000 objects. Before, a new history was started
  there. Known limit: if that program also packed the branches (`git gc`) and the branch file is empty afterwards, the
  history still shows the older entry.
- **Tested on hardware:** the `SY_WATCH` change on an ESP32-C3 (restart and reconnects, compared with 1.1.1). The
  LoRa change is covered by host tests only.

## 1.1.1 – LoRa gateway: nothing missing after a broker outage

- **Fix: missing Home Assistant entries of LoRa devices.** If a LoRa device sent its entries while the gateway had no
  broker (e.g. flashed during an outage), they never reached Home Assistant until the device restarted. The gateway now
  remembers this, also across its own restart, and requests the entries again after reconnecting. Commands from Home
  Assistant always go first. **Update the gateway;** the LoRa devices can stay on their version.
- **Availability:** after reconnecting, the gateway sends the current online/offline state of its LoRa devices. Before, a
  change during the outage only showed up later.
- **Deep sleep:** the command `discovery` (MQTT, also sent by the gateway) continues at the next wake-up if the awake
  time was too short.
  Update the device itself for this.
- Measured values sent during an outage are still lost; the next one arrives as usual.
- **Tested on hardware** over radio with two ESP32-S3 LoRa boards: broker outage, gateway restart during the outage,
  update from 1.1.0 and back. Deep sleep is covered by host tests only.

## 1.1.0 – The loop keeps running without the broker

- **ESP32: `loop()` no longer stops while the broker is gone.** Name lookup, TCP connect and login now run in small
  steps. Before, every attempt could block for several seconds. ESP8266, Pico and ESP32 devices with deep sleep connect
  as before (use `node.onMqttWait` for protection logic there).
- **Rename devices:** ⋯ → *Rename …* sets a display name (`friendly_name` in the YAML). The device name stays, so
  MQTT topics, Home Assistant and the firmware do not change.
- **Clear build files:** ⋯ → *Clear build files …* frees the space of one device; saved firmware versions stay.
- **Persist:** a variable created only after `node.begin()` with a key already in use is now caught too: it keeps its
  start value, is never saved and `node.loop()` logs the error. Before, both variables overwrote each other.
- **LoRa: orphaned Home Assistant entries** (e.g. deleted pin rows) are now removed for LoRa devices too, up to 24 h after
  flashing or with ⋯ → *Remove orphaned entries*. A device with deep sleep sends its entity list before it sleeps.
- **Fix:** this cleanup could remove the diagnostics a gateway adds to its LoRa devices (RSSI, SNR, last seen …), or
  entries of a LoRa device when run for the gateway. They came back when the gateway reconnected. After flashing, the
  app now waits for the list of the new firmware.
- **Tested on hardware:** the new broker connection on an ESP32-C3 (WiFi) and, after the release, on a WT32-ETH01
  (Ethernet and WiFi). The LoRa cleanup over radio with two ESP32-S3 LoRa boards (gateway and node).
- Internal: the release package contains only files from the commit and known build output; packing stops on anything
  else. Releases 0.26.0–1.0.0 also contained 11 compiled test programs of the library (harmless, no private data).

## 1.0.1 – Deep sleep builds again

- **Fix:** devices with the block *sleep* over WiFi could not be built since 0.20.0 (compile error
  `redeclaration of netSeen_`). Only new builds were affected; devices already running are not.
- **Fix:** the ST7735 display block now builds on the ESP8266 (it uses the fixed hardware SPI pins there: SCK GPIO14, MOSI GPIO13).
- Internal: a build matrix (`tools/test/lib-matrix.mjs`) now compiles every block and switch of the device library
  before each release.

## 1.0.0 – Stable

- **MQTT per device:** device panel → **Blocks** → *MQTT* → *other*: own broker, user and password for one device
  (`sketchyard.mqtt` in the YAML). The password is stored only as secret `<device>_mqtt_password`, never shown;
  a plain password in the YAML is refused (interface, import, AI interface). On another broker than the default
  the panel says that status and logs do not reach the app. Devices without the block build exactly as before.
- **Persist format fixed for 1.0:** stored values stay readable in later versions (golden test). Two persist
  variables with the same key: the later one keeps its start value and is never saved, `node.begin()` logs an
  error – no more mutual overwriting. NVS namespaces `sy`/`sy_…` and the folder `/sy` are reserved.
- **Fix:** devices named `a-b` and `a_b` no longer share their own WiFi, OTA or MQTT secrets. Secrets already
  shared by two such devices stay as they are – give one of them new values in the device panel if needed.
- **Fix:** “Choose again” in USB flashing only lists boot ports that fit the board (SAM, AVR, ESP).
- Phone flashing over http: the HTTPS hint now shows before building, not after.
- Docs: Arduino Due – choose the right board first (the 1200 baud reset already erases the chip).

## 0.26.2 – Secret hiding only for real secrets

- **Fix:** a secret whose value is an app keyword (e.g. `mqtt_user: sketchyard`) no longer hides `sketchyard:` and
  `sketchyard_config.h` in the AI interface, and writing device definitions or files containing them is no longer
  refused. Before, reading and writing a definition back could lose all its blocks.
- Hidden and refused are now only values of secrets that are really secret (passwords, keys, tokens, OTA, WLAN name,
  unknown names) with at least 5 characters – never user names, hosts, ports or Sketchyard keywords.
- Writing text with the placeholder •••• over the AI interface is refused with a clear message.
- **Settings → Secrets** warns when a value is a Sketchyard keyword.

## 0.26.1 – Change the OTA password over the air

- **OTA password change via OTA:** change the secret, build, flash – Sketchyard logs in with the password still on
  the device and the new firmware brings the new one. The overview shows *Password change pending* until the device
  reports back. A rejected login automatically tries the other known password.
- **Previous OTA password** (optional field in the OTA flash dialog) for devices whose password Sketchyard does not
  know yet. Used only for logging in, never shown or logged; the mapping is never part of API, AI interface or backup.

## 0.26.0 – Every board from the phone

- **Arduino from the phone:** Nano (Optiboot), Uno and Mega 2560 (original with ATmega16U2 and CH340 clones) can
  now be flashed from Chrome for Android over USB OTG.
- **Leonardo/Micro (ATmega32U4):** new avr109 flasher (Caterina bootloader, 1200 baud reset) – from the phone and
  from the computer (before, the browser used the wrong protocol for these boards). The bootloader shows up as a new
  USB device for 8 seconds; the first time, choose it again in the browser dialog (too slow → the board
  restarts into the bootloader again by itself).
- **Arduino Due (SAM3X8E):** new SAM-BA flasher – from the phone and from the computer. Programming Port tested;
  Native USB Port built in (bootloader shows up as a new device). Writes, verifies and sets the boot-from-flash bit.
- **CP210x and FTDI on the phone:** own WebUSB drivers for Silicon Labs CP210x (e.g. ESP32 DevKit V1) and FTDI
  FT232R/FT231X/FT2232 – ESP and AVR boards with these converters flash from the phone like CH340 boards.
- **"Open in Chrome":** in the Home Assistant app (and other browsers without WebUSB) the USB dialog shows a
  button that opens the same page in Chrome. Needs the HTTPS address of Home Assistant; log in once in Chrome.
- **OTA password secret missing:** if the YAML references an OTA password secret that does not exist, the build
  log shows a clear warning (the firmware would have no OTA password). Protected devices are not built.
- Docs: phone flashing table updated; new board checklist – a board counts as supported only when phone flashing
  works and was tested on hardware.

## 0.25.1 – Default credentials, WiFi per device, MQTT errors on "Set up WiFi"

- **Settings → Default credentials** (new card at the top): WiFi (name, password) and MQTT for devices (broker,
  port, user, password) in one place, stored as secrets. Every new device takes them. Passwords are never shown
  or logged, only "set / not set"; an empty password field keeps the stored one. Not readable or writable via
  the AI interface. Missing values: red card, hint in the overview and when creating a device. Replaces the
  card "MQTT for devices".
- **WiFi per device:** "Default WiFi | other" when creating a device and under Blocks → Network. "Other" stores
  the WiFi as the device's own secrets, the default stays unchanged. Overview badge "own WiFi". Existing
  devices with their own secret names keep running unchanged ("custom").
- **MQTT login missing:** warning in the build log and tag "MQTT without login" on the device card when status/
  logs/HA are on and user or password are missing.
- **"Set up WiFi" over USB** now waits for the MQTT result: refused (rc 4/5 = user/password), other rc or broker
  not reachable are shown in the dialog instead of "will show up in the app".
- **C3 SuperMini:** listed under "Common"; the Dev Modules of C3/C6/H2/S3 with "USB CDC On Boot" off show a hint
  with "Switch on" / "Choose C3 SuperMini" – without it Improv over USB stays silent.
- **C3 SuperMini transmit power 8.5 dBm by default** (library, board "Nologo ESP32C3 Super Mini"): the poorly
  matched antenna often failed to connect at full power. "Transmit power → full" in the network block switches back.
- Docs (AI interface): Git libraries only via https on GitHub/GitLab/Codeberg.

## 0.25.0 – Migration helpers for ArduinoHA sketches, AI interface creates devices

- **Legacy restore:** `haLegacyRestore("<prefix>/<device>")` takes over the retained ArduinoHA states once
  (switch, number, select, light incl. brightness/colour, fan, HVAC …); new topics and `setState()` win, a start
  value from `setCurrentState()` does not. Number commands and HVAC target temperature commands (`cmd_t`, ArduinoHA ×10^precision) are scaled back.
- **App: ⋯ → "Remove old topics …"** deletes the retained messages of the old firmware (e.g. `aha/<device>/#`)
  after the migration – with preview, only while the device is online, protected devices need the name; the
  last level of the prefix must be the device ID or the device name.
- **No optimistic echo:** `setFollowCommand(false)` on command entities.
- **Safe connecting:** `onMqttWait(fn)` during the broker wait, TCP connect on RP2040 limited to 2.5 s (stays
  below the 8 s watchdog), `onMqttWait` also right before the TCP connect (W5100 with `Ethernet.h`: 1 s), `mqttReconnect()`,
  `onOtaStart(fn)`, `onOtaError(fn)`.
- **HaSensor:** `setHoldTime(s)` – deadband values held at most `s` seconds (default 300), large jumps at once.
- **Configurable MQTT:** `SY_MQTT_KEEPALIVE`, `SY_MQTT_BUF`, `SY_MQTT_CONNACK_MS`, `SY_MQTT_CONNECT_MS`;
  `SY_MAX_SUBS` 32 (AVR 12) with a log on overflow.
- **W5500 on RP2040:** `SY_ETH_RST` hardware reset at start, `ethReset()` / `ethResets()` at run time.
- **Second core:** `loop1Free()`.
- **Mega / `SketchyardHA`:** `subscribe()`, `onMessage()`, `onConnected()`, `onDisconnected()`,
  `legacyRestore()`, `onMqttWait()`.
- **Test clones:** `SY_HA_CLONE` ignores `setExtendedUniqueIds(false)` and the legacy restore.
- Fix: a restore of several attributes (e.g. light state + brightness) no longer marks the entity as set by
  the sketch after the first attribute.
- README: section "Switching from ArduinoHA".
- **AI interface: create devices** (new switch "Allow creating devices", default off): `import_project`
  (ZIP or files), `set_definition` (device YAML), `assign_discovered` (writes only the OTA address),
  `import_library`, `list_secrets` (names only), `list_discovered`. Refused: secrets.yaml/secrets.h, secret
  values and keys, plain passwords in secret fields, `dir:` libraries and unknown package indexes in sketch.yaml,
  removing the protection. No deleting, no flashing. The settings page also shows a `.mcp.json` snippet.

## 0.24.1 – Look: logo turquoise, compact cards, network bar at the bottom

- **Accent colour from the logo.** Buttons, links, active tabs, focus ring and the online dot use the Sketchyard
  turquoise, in light and dark mode with readable contrast.
- **Compact device cards.** More air, softer shadow, hover effect. Name large, project · board · version small and
  grey below. Status as a small icon next to the name: turquoise dot = online, crossed-out WiFi or plug = offline
  (tooltip "offline · last seen …"). Offline cards are slightly greyed out; their buttons keep full contrast.
- **"Found on the network" as a bar at the bottom.** Collapsible, with a count badge; expanded it shows the list
  with **Take over**. **+ New device** sits in the same bar. On the phone the bar covers nothing.
- Empty overview shows an icon.
## 0.24.0 – New overview, simple delete

- **New overview.** Each device is a card: status icon, name, project, board, version and online state. Below it are
  the buttons **Update** (only when a new build or library version is due), **Install** (never installed yet),
  **Edit** and **Logs**. Logs opens the device messages in a window over the overview. The **⋯** menu has icons:
  open, build only, install …, flash over WiFi, live values (SY_WATCH), firmware versions and USB …, remove
  orphaned entries, restart and, at the bottom in red, **Delete …**. New device: the **+ New device** button bottom
  right.
- **Delete a device in one step.** **⋯** → *Delete …* removes the device, its update entry in Home Assistant and its
  project. If another device uses the same project, the project stays, and the dialog says so. The firmware on
  the controller stays and keeps sending its own values to Home Assistant.
- **No more typing names to delete.** Deleting devices and projects asks only *Cancel / Delete*. Protected devices
  get an extra warning sentence. Flashing a protected device still needs its name typed.
- API: `DELETE /api/devices/:name` takes `{ "withProject": true }`; `confirm` is no longer needed for devices or
  projects. Deleted project files are written to the log.
## 0.23.2 – Delete project from the overview, ext board reset reason with Optiboot

- **Delete project** is now also in the **⋯** menu of every device card in the overview, with the same dialog as in
  the workspace. Before leaving the workspace to delete a project, unsaved changes are asked about first.
- **Expansion board firmware 0.22.1:** the reset reason (e.g. "restarted by watchdog" on the Mega) is now read
  correctly with the Optiboot bootloader too (Optiboot clears MCUSR and hands the value over in r2). No functional
  change on Nano/Uno/Pro Mini; reflashing is not required.

## 0.23.1 – Delete project from every ⋯ menu

- **Delete project** is now always in the **⋯** menu: in the workspace (code view of a project or device) and in the
  project list. If a device still uses the project, a note shows the way: device → tab *Definition* → *Delete
  device*, tick *Also delete project*. In 0.23.0 the entry was only in the project list and only for projects
  without a device.

## 0.23.0 – Cleanup: orphaned HA entries, LAN → WiFi fallback, delete projects

<!-- minLib: ETH_FALLBACK_MIN_LIB -->

- **Orphaned Home Assistant entries.** After a pin was renamed or removed, the old entity stayed in HA. Device panel
  → **⋯** → *Remove orphaned entries …* shows them and removes them; after a flash the app does it on its own. Only
  entries of this device (for a LoRa gateway also its nodes) and only known HA types are touched; protected devices
  need the device name. Needs device library 0.23.0 (the device reports its own list of entities).
- **WiFi as fallback for the WT32-ETH01.** Block *network* → chip LAN8720 → *WiFi as fallback*: if the LAN is gone
  longer than *WiFi after* (default 20 s), the device goes online via WiFi, and back to LAN once the cable is back.
- **Delete projects.** *Delete device* offers *Also delete project* if no other device uses it; the project list has
  **⋯** → *Delete project …* for projects without a device. Both need the project name.
- Sensor modules: short calls `t()`, `h()`, `p()` for temperature, humidity and pressure (the long names still work).
- The release archive is reproducible (same content → same file).

## 0.22.0 – Extension board over UART (sy-ext)

<!-- minLib: sy_ext, servo, ext_ds18b20, stepper, ledstrip -->

- **Extension board (sy-ext).** An Arduino Nano, Uno, Pro Mini or Mega 2560 adds pins to an ESP32, ESP8266 or
  Pico over UART. Pin table: add a row *Extension board*, then pick `EXT1.D5` or `EXT1.A0` as the pin.
  - Inputs, buttons, outputs, relays, PWM and analog work as on the main board (debouncing, long/multi press).
  - New types only on the extension board: **servo**, **DS18B20**, **stepper** (STEP/DIR/EN, acceleration) and
    **LED strip** (WS2812, light with brightness and colour in HA).
  - The pin table checks the limits per board (servos, DS18B20, steppers, LED count, PWM lost to the servo timer,
    the link pins D0/D1, analog-only A6/A7).
  - If the link is lost for 2 s, the extension board goes to the safe state. HA shows *online* and *firmware*
    as diagnostic entities.
  - Firmware from the app: Flash → USB → *Extension board (sy-ext)*, or *Download HEX*. Needs the Optiboot
    bootloader (Nano: "ATmega328P", not "Old Bootloader"). Wiring and limits: `firmware/sy-ext/README.md`.
- **SY_WATCH:** if the first request right after connecting gets no answer, the app asks again after 5 s instead
  of 30 s.

## 0.21.0 – Watch variables live (SY_WATCH)

- **Watch variables live (SY_WATCH).** Mark variables in the sketch with `SY_WATCH(var, "Name")` (read only) or
  `SY_WATCH_RW(var, "Name", min, max)` (writable). Workspace → **Log** → **Watch** shows them live, like a watch
  table in a PLC tool – only while the table is open, changed values only, at most twice a second.
  - Writing: **Enable control** (warning, once per session), then write a value. The device checks the limits,
    answers and logs every change (`Watch: Setpoint 50 -> 70 (by Anna)`). Changes are not saved.
  - Who may write: Home Assistant users of the app, or after signing in (Docker). Without a password only from the
    same computer (127.0.0.1). Switch off: app option *watch_write* or `SKETCHYARD_WATCH_WRITE=0`.
  - AI interface: new read-only tool `get_watch`.
  - ESP32, ESP8266, Pico W with WiFi/Ethernet and one of the blocks logs, status or ha. Not on LoRa, not on AVR.
    At most 32 variables, names up to 39 characters, text up to 32 characters.
  - **Never passwords or keys in SY_WATCH** – the values go over MQTT in plain text.
  - New example *WatchValues*, new documentation page *Watch variables*.

## 0.20.0 – LoRa network ID, logs after outages, hotspot as fallback

<!-- minLib: HA_SEND_LIMIT_MIN_LIB, LORA_V2_MIN_LIB -->

- **LoRa: network ID (protocol version 2).** Every packet now carries the network ID of its gateway (computed
  from the network key, or picked once by the app and stored as `net_id`). The gateway drops packets of other LoRa
  networks before decrypting them and only learns devices of its own network – neighbouring networks no longer get
  in the way. New key derivation for version 2 (with test vectors).
  - **Update order: gateway first, then the devices.** A 0.20 gateway still understands devices with 0.19 or
    older and answers each in its own version. The app refuses to build a 0.20 device for an older gateway.
  - Home Assistant keeps the devices and their history. A learned device is learned again once and needs **one
    free learn slot** on the gateway for that moment; sleeping devices need nothing.
  - Inside one network every device name must give its own short radio ID. The app checks this over all gateways
    with the same network ID and refuses to build on a collision – rename one device.
  - Gateway diagnostics: *LoRa foreign frames* is split into *LoRa foreign network* and *LoRa own network,
    unknown*.
  - Two gateways with the same network key are allowed but not tested yet.
- **LoRa: command reserve.** Measured values use at most 80 % of the airtime budget (`cmd_reserve_pct`, default
  20 %), so a switch from HA still gets its answer when the budget is nearly used up.
- **Fewer packets: deadband and minimum interval.** Pin table rows with **HA** and a number value have the new
  fields *Deadband* and *Min. interval (s)* (empty by default, suggestion shown on LoRa devices). Held values are
  not lost – the newest one goes out later. In your own code: `setDeadband()` / `setMinInterval()` on `HaSensor`.
- **Libraries: update hint.** Device → tab *Libraries* → **Check for updates** marks registry libraries with a
  newer version in the Arduino index; **Update** sets it (takes effect with the next build). Only on click, without
  network against the local index.
- **Build without network: clear error.** If a library version can not be downloaded (offline), arduino-cli went on
  compiling – the build said “done” without the library or failed with “xyz.h: No such file”. Now the build stops
  with “library … not downloaded”. Builds with libraries already downloaded work offline (tested).
- **Logs after a network outage.** The device now logs `Network lost` / `Network back after … s`, a slow first
  connect, `MQTT … not reachable` and `MQTT connected after … s`, plus hotspot on/off. These lines wait in the
  existing 16-line buffer and reach the app once the broker is back – no cable needed to see what happened.
  Needs a new build.
- **Hotspot as fallback in the assistant.** With `ap_password` (8–63 characters) in secrets.yaml, *New device*
  ticks *Hotspot as fallback* for WiFi boards (3 minutes, password `ap_password`). Devices without the hotspot show
  a recommendation in the *Blocks* tab – a new WiFi password then needs no USB.

## 0.19.0 – New modules, pin suggestions, wiring plans, example gallery

<!-- minLib: dfplayer, gnss, hx711, lcd, ld2410, modbus_rtu, pcf8574, ETH_ESP32_MIN_LIB -->

- **ESP-01 profile: power note.** Tested on a real ESP-01S (build, USB flash, boot, WiFi via Improv, MQTT).
  The flash note now says that the WiFi start needs a stable 3.3 V supply with at least 300 mA (USB adapter
  sticks often are not enough). Old ESP-01 with 512 KB flash (also tested) run with limits: USB flash only,
  no OTA, small sketch, bridge CH_PD to 3.3 V; recommended is the ESP-01S with 1 MB.
- **GPS: log when no NMEA data arrives.** If no valid NMEA sentence arrives for 5 s, the device logs once
  *GNSS: no NMEA data - wiring (module TX to RX?), power, baud?*, or *GNSS: bytes but no valid NMEA - wrong
  baud?* when bytes arrive but no valid sentence. When sentences come again it logs *GNSS: NMEA data again*.
  Without a fix the module still sends sentences, so this tells wiring faults apart from "no satellites".

- **OTA without an entered address.** If a device has no OTA address but reports its IP over MQTT while online,
  flashing from the app offers that IP as *Address from status*. The question says that the device reports
  this address itself; you confirm exactly this IP, or save it as the fixed address with one click. If the
  device reports a different IP when the flash starts, nothing is flashed. An entered address always wins; the
  reported IP is never stored on its own. Home Assistant, the AI interface and *Update all* still need an
  entered address (Home Assistant shows "address missing"). Not offered for devices with the block sleep.
  *Found in the network* now also matches devices by the reported IP.
- **Setup list: app without MQTT.** For devices with the block ha, the setup list now warns when Sketchyard
  itself has no MQTT connection, or has not connected yet: then Home Assistant gets no update/diagnostic
  entries and the app sees no online status (the device's own entities still arrive).
- **Board picture: UART pins show the direction.** Radar, GPS, MP3 player and Modbus RTU pins are labelled
  with the direction and the module pin, e.g. *← LD2410_1 TX* on the board's RX pin and *→ LD2410_1 RX* on its
  TX pin (before: *LD24101 RX*, easy to read the wrong way round). Modbus RTU names the RS485 converter's pins:
  *← MODBUS_RTU1 RO* / *→ MODBUS_RTU1 DI* (new manifest field `peer`).
- New rows of a type whose name ends in a digit get a separator: *LD2410_1* instead of *LD24101*. Existing
  names stay as they are.
- A newly created device without Home Assistant no longer asks about *Unsaved changes* in the pin table when
  you switch tabs for the first time. Displaying the HA checkbox wrote `ha: false` into the rows.
- Build and OTA logs no longer show a few German messages in the English interface (compiling, OTA login,
  Git fetch). The documentation names the full click path for examples:
  *+ Device → Advanced: project, template, protection → From example → Next → choose the board*.

- **New device: pick modules, get pins.** With *New project* and *With template* you can tick what you connect
  (relay, button, DS18B20, BME280, GPS, display …, with a count). Sketchyard suggests free pins that pass the
  pin check (no strapping or ADC2 pins with WiFi, I2C on the board's bus, hardware UART pairs on the Pico) and
  fills the pin table on *Create*. Whatever cannot be placed safely is listed with a reason instead of being
  forced. Existing devices are never rearranged. The suggestions only use pins that are on the board's header.

- **Wiring plan from the pin table.** The button *Wiring* in the I/O tab (and *View wiring* in the setup list)
  opens a plan of the saved pin table in a new tab, in German or English: the board picture with numbered,
  coloured wires and a list to tick off, for plugging in step by step or printing. It works offline and through
  Home Assistant Ingress. Outputs are drawn as LED + resistor, relays as a relay module (IN/VCC/GND, with a hint
  about 5 V modules on 3.3 V pins); parts not yet checked on hardware have a dashed frame. If the pin table has
  errors, the plan lists only those. Boards without a picture get the wires as a list; analog rows and types
  without a drawing are named in the notes. An unknown device gives a short error page instead of raw JSON.

- **New example: weather station** with a BME280 and a text LCD 1602 or 2004 on one I2C bus. It shows
  temperature, humidity and pressure, plus the 3-hour pressure trend; on 4 rows also the dew point and the
  min/max since midnight (with a valid time) or the uptime. The dew point and the trend go to Home Assistant.
  If the sensor drops out, the display says so instead of showing old values, and Home Assistant shows
  the dew point and the trend as unavailable at once. The README explains the wiring
  with a BSS138 level shifter for the 5 V display.
- **New example: presence switch** with the LD2410C radar and a relay (light, fan). The relay is on while
  someone is there, also sitting still, and goes off after a run-on time. Run-on time (5–1800 s) and mode
  (Auto/On/Off) are set in Home Assistant and kept across restarts; *Light* shows the relay. If only the
  radar's serial data fail, Auto keeps switching via the OUT pin; without any presence data the relay goes
  off after the run-on time. Both cases are logged once. After a restart Auto waits up to 10 s for the
  stored mode, so a light set to Off stays off. Device library: `hasOut()` for the LD2410C row; the OUT pin
  now uses the internal pull-down (ESP32 family, RP2040/RP2350), so a loose OUT wire no longer floats.
  Presence counts as gone only after 1 s without a signal, so a flickering radar no longer toggles the
  relay; the first run-on time from HA is logged.

- **Example gallery on the website** (Docs → Examples, English and German): one page per example with its
  hardware, pin table per board family and static wiring plans drawn by the same generator as the app.
  *Open in Sketchyard* takes you straight to *Add device* with the example chosen: you enter the address of your
  Sketchyard once and it stays in your browser only – the page never contacts it and loads nothing from third
  parties. For the Home Assistant app there is a link to open the app and the clicks to copy.

- **WT32-ETH01:** Ethernet with the LAN8720 is for now only offered for this board; the docs explain the
  occasional hang at power-up and its remedy. Supply it through its 5 V pin: the 3.3 V of a USB serial
  adapter starts the board, but Ethernet never comes up. With Ethernet the device no longer reports a WiFi
  signal (no *WiFi signal* entity), and the restart after a long network loss logs *Network:* instead of
  *WiFi:*.

- **Docs: OTA window.** The page *OTA + safe mode* now says that nothing from your own code switches in the
  first ~30 s after a start (outputs stay idle), and that `window_s` shortens this.

- **Flashing from the phone: boards with CH343/CH9102** (many newer ESP32 DevKits) are no longer refused. They
  show up as USB CDC and use the same path as the ESP32-C3/S3 (tested from an Android phone with a CH9102 board). If the automatic
  reset fails, the error message explains the BOOT button.

- **Presence radar HLK-LD2410C:** a new row type on RX/TX (256000 baud, serial port assigned like GPS) with an
  optional OUT pin. It notices people even when they sit still. In Home Assistant: presence (occupancy),
  *Moving* and *Still*, *Moving distance* and *Still distance* in cm, and the radar's own settings *Hold time*
  (0–3600 s) and *Max. gate* (2–8, 0.75 m each): the device reads them after start and writes changes into the
  radar. Sketchyard speaks the protocol itself (no extra library); `loop()` never waits. If no data arrive for
  3 s, or the radar does not confirm a setting, the log says so once. If data stop, the device keeps sending
  *config mode off* (every 60 s after 5 quick tries) and Home Assistant shows the radar values as *unavailable*
  until data return. ESP32, ESP32-C3/S3, Raspberry Pi
  Pico/Pico 2 – not ESP8266 (SoftwareSerial is too slow). New example *Presence with LD2410C radar*. Needs the
  device library from this version.
- **Ethernet on the WT32-ETH01 (ESP32 with LAN8720):** the block *network* gets the chip *LAN8720* (no CS
  pin). For the board WT32-ETH01 the blocks suggest Ethernet instead of WiFi. The pin table locks the pins
  wired to the Ethernet chip (IO0, 16, 18, 19, 21, 22, 23, 25, 26, 27) and shows the printed names (CFG,
  485_EN, RXD/TXD, RXD0/TXD0); SPI on 12/14/15 and I2C on 33/32 as in the board core. Only on the classic
  ESP32; a W5500/W5100S/ENC28J60 on an ESP32, a LAN8720 on the Pico, Ethernet on the ESP8266 and *sleep*
  together with Ethernet are now clear errors when saving instead of compile errors. First flash via a 3.3 V
  USB-serial adapter, then OTA. Needs the device library from this version. No board picture yet.
- **Board picture WEMOS D1 MINI ESP32:** both double rows (inner rows = D1 mini layout, outer rows = extra
  GPIOs). GPIO16/17 no longer show the PSRAM note there (WROOM-32 without PSRAM).
- **Pin picture:** the flash pins GPIO6–11 of the ESP32 family no longer list *PWM* in the function column.
- **Modbus RTU (RS485, read):** a new row type reads one value per row from a device on the RS485 bus –
  holding/input registers (u16, s16, u32, s32, f32, word order, factor) and coils/discrete inputs, like Modbus
  TCP. Rows on the same RX/TX pins share one RS485 converter and ask one after the other; `loop()` never
  waits for the answer. Only sending the request holds it briefly: on the ESP8266 (SoftwareSerial) and on
  the Pico with a DE pin about 9 ms per request at 9600 baud, not on the ESP32. Baud rate, frame (8N1/8E1/8O1/8N2), unit ID 1–247, timeout (default 200 ms) and an optional DE pin
  for the direction (ESP32 by hardware, ESP8266 and Pico in the library). Rows on one bus with a different
  baud rate, frame or DE pin are an error. A value becomes *unavailable* only after 3 failed queries in a
  row (no answer, CRC error, Modbus exception, bus busy/noise), the log says why once. *Bus busy/noise*:
  if foreign bytes keep the bus busy (noise, open A/B line, second master) so that a row cannot be asked
  for its interval plus timeout, that counts as a failed query – the value does not stay *available*. ESP32, ESP32-C3/S3, ESP8266,
  Raspberry Pi Pico/Pico 2. New example *Energy meter over Modbus RTU*. Needs the device library from this
  version.
- **Minimum device library per module:** a device fixed to an older device library gets a clear error in the
  pin table, e.g. *Module Modbus RTU needs the device library 0.19.0 or newer*, instead of a compile error.
  Applies to Modbus RTU, DFPlayer, PCF8574, HX711, text LCD, GPS and the presence radar LD2410C. Own modules can set the same with the
  manifest field `minLib`.
- **Arduino AVR (Uno, Nano, Mega): what the device library offers there is now stated exactly.** AVR: only
  Home Assistant (`SketchyardHA.h`, e.g. Mega + Ethernet shield) and PLC helpers (`SketchyardPLC.h`);
  IO/persist/modules not (`Sketchyard.h` and `SketchyardIO.h` do not compile there). `library.properties`
  keeps `avr`. In the pin table every row except the basic types (input, button, output, relay,
  PWM, analog, pulse) gets a hint on AVR boards: only the pin constant is generated, the code for the module is
  your own.
- **Hardware profile ESP-01 / ESP-01S** (ESP8266, 1 MB): creates the device as *Generic ESP8266 Module*
  with 1 MB flash (64 KB file system, OTA possible) in DOUT mode. Only GPIO0–3 are on the header – the
  other pins are locked in the pin table with the reason and can be overridden per row; GPIO0/2 show the
  strapping note, GPIO1/3 the serial note (usable as GPIO, then no serial log). Own board picture
  (orientation from the module documentation, not yet checked on a real module) and a note on the first
  flash (3.3 V USB-serial adapter or ESP-01 programmer, GPIO0 to GND at power-up; adapter sticks without a
  flash switch: wire bridge GPIO0–GND while plugging in, then remove it; first flash over USB, then OTA)
- **ESP8266: firmware too large for OTA** is now caught: the build warns and OTA is refused with the reason
  when the running and the new firmware do not fit together in front of the file system (with 1 MB flash
  at about 470 KB per firmware); flashing over USB still works
- **GPS also on ESP8266, Raspberry Pi Pico/Pico 2 and ESP32-C3/S3:** the pin table now assigns the serial
  port itself – ESP32: Serial1/Serial2 (C3: Serial1), ESP8266: SoftwareSerial (up to 2, warning above
  19200 baud), RP2040/RP2350: hardware UART when the pins fit, otherwise a PIO UART (up to 2, with a note).
  Serial ports the sketch uses itself are given out last, with a warning. Rows of the same module type on the
  same RX/TX pins can share one port (for future bus modules). Existing ESP32 sketches with
  `SyGnss gps{rx, tx, …}` keep working. Needs the device library from this version.
- **GPS in Home Assistant: HDOP and Fix.** Besides position, altitude and satellites a GPS row now
  reports the HDOP (quality of the satellite geometry) and a *Fix* binary sensor that is on while the
  position is valid. The documentation describes the GY-GPS6MV2 (NEO-6M) board and the serial port per board.
- **Port expander PCF8574 / PCF8574A:** a new row type gives 8 extra pins over I2C. Input, button, output
  and relay rows can pick `EXP.0`–`EXP.7` as their pin and work as before (`io.NAME.on()` …, Home
  Assistant). The checks know the chip: no GPIO rules on expander pins (so also on the ESP-01), channel
  used twice, no pull-down, a warning for *active HIGH* outputs (high gives only about 0.1 mA) and a note
  to power the module with 3.3 V on ESP/Pico. INT is optional – with it inputs are read only after a
  change, without it every 20 ms. If the chip stops answering the log says so once and the outputs are
  written again when it is back. At start and when the chip is back it is written first and read
  after that, so latches left over from the previous firmware do not show up as a false button press.
  Needs the device library from this version.
- **Scale with HX711 (load cell):** a new row type with DOUT and SCK on any two GPIOs, gain 128/64/32,
  moving average over 1–32 values, unit, decimals and report interval. In Home Assistant: the weight
  (device class *weight* for g/kg), the buttons *Tare* and *Calibrate* (with the *calibration weight* of
  the row on the scale) and the *calibration factor* as a number. Tare and factor survive restart and
  update. The device never waits for the chip: it reads a value only when one is ready and clocks it out
  in a few microseconds. DOUT has a pull-up, so an unplugged data wire is reported as missing data
  (ESP32 GPIO34–39 and ESP8266 GPIO16 have none – the app warns: 10 kΩ from DOUT to 3.3 V);
  missing data and values at the limit (load cell wrongly wired or overloaded) are logged once. After
  start, wake-up and a gap of more than 0.5 s the first 4 values are dropped, the first report to Home
  Assistant comes after that. In deep sleep the ESP32 holds SCK high, so the HX711 stays off; the
  ESP8266 cannot hold a pin – there an external 10 kΩ pull-up from SCK to 3.3 V does it (not on
  GPIO15/D8). New example *Scale with HX711*.
  Needs the device library from this version.
- **Text LCD 1602/2004 with I2C backpack (HW-061/FC-113):** a new row type with size 16x2 or 20x4,
  address, backpack wiring (standard, or *alt* for older mjkdz backpacks), backlight active high/low and
  character ROM (A00 Japanese, almost all displays, or A02 European). In code
  `io.LCD.print(row, "Temp %d", t)` writes a line, `print(row, col, …)` only some characters; umlauts,
  ß, ° and µ are converted. Nothing waits for the display: `print()` fills a buffer and the loop sends
  only changed characters (about 0.4 ms each at 100 kHz, a pass up to about 2.9 ms) – no flicker even when
  printing every pass. If the display stops answering the log says so once; plugged in again it is set up
  anew and shows the current text – also when it was swapped without anything being written (the port is
  read back once a second). In Home Assistant one text per line (16x2: two, 20x4: four) and a backlight switch. On ESP and
  Pico the app warns that SDA/SCL need a level shifter (the backpack runs on 5 V). New example
  *Text LCD 16x2 (I2C)*. Needs the device library from this version.
- **MP3 player DFPlayer Mini:** a new row type on RX/TX (serial port assigned like GPS) and an optional
  BUSY pin, with start volume and EQ. In code `io.MP3.play(3)`, `playFolder(2, 15)`, `stop()`, `toggle()`,
  `next()`, `volume(20)`, `playing()`, `doneCount()` (a doubled end message counts once); commands are queued
  and nothing waits for the module.
  Volume and EQ survive a restart. In Home Assistant track, folder, play/stop/pause/next, volume, EQ and
  *playing*. After a board restart without power loss (OTA, crash, wake-up) the module is already running and
  sends no start message; the device then asks it once after 0.7 s and carries on as soon as any answer comes.
  If the module does not answer at all, a file is missing or there is no SD card, the log says so once (no SD
  card: `ok()` is false). Commands go out every 100 ms; the row option *Command gap* changes that for clones
  that skip commands. The documentation shows
  the wiring (board TX through 1 kΩ to RX, 5 V with a capacitor, speaker at SPK1/SPK2). New example
  *MP3 player with DFPlayer Mini*; example pin tables can now give extra pins (BUSY) per board family.
  Needs the device library from this version.
- **Module manifests:** an entity can carry `"if": {"field": "value"}` and is then only created when an
  own enum field of the row has that value (the LCD uses it for lines 3 and 4). The loader accepts only
  known enum fields and values.

## 0.18.0 – Two cores: setup1() / loop1()

- **Two cores: `setup1()` / `loop1()` (device library).** On RP2040/RP2350 (core 1) and ESP32/ESP32-S3 (a
  task on the other core) a sketch can run its own second loop, e.g. fast measuring next to HA/MQTT in
  `loop()`. `node.loop1()` as the first line of `loop1()` is mandatory (watchdog, waits for `node.begin()`,
  stops cleanly in safe mode). A hanging loop1 restarts the device and ends in safe mode like a hanging
  loop; OTA keeps working. Share values with `SyShared`/`SyQueue`. New example `DualCore`

## 0.17.0 – LoRa network keys and blocking devices, reliable deep sleep over WiFi

<!-- minLib: LORA_KDF_MIN_LIB -->

- **LoRa: derived keys and blocking a device (app side, needs the device library 0.17.0).** A gateway can get a
  network key (`net_key`, automatically `lora_net_<gateway>`); a device with `network: <gateway>` then needs
  no entry in the gateway's list – the app derives its own key when building and takes the radio values from
  the gateway. The network key never goes into a device build; derived keys are redacted in logs and kept
  out of exports and project ZIPs. The app refuses a device that is both in the list and has `network:`, and two
  devices with the same radio ID. On the gateway's tab *Blocks* a radio device can be blocked by its radio ID
  and unblocked again (only from the app, with the network key and a one-time code from the gateway; the app
  shows whether the gateway answered or ignored a try that came too early – at most one per minute). Asks
  before saving a changed key source (“flash it again”); regenerating a network key warns that the gateway and
  all its devices need flashing
- **LoRa gateway: forget learned devices, clear the block list.** With a network key the gateway's tab *Blocks*
  has a **Forget** button for devices with a derived key: it frees the learn slot (after a confirmation; old
  recordings of the device stay rejected). Devices from the list cannot be forgotten. Without a network key the
  build option *Clear block list* empties the gateway's block list once when you flash a build with it; the app
  switches the option off once such a build is flashed or downloaded (tab *Firmware* marks these builds).
  Devices with `network:` always get the HA device ID `sketchyard_<name>` (the gateway enforces it); the app
  shows the field as fixed and refuses a different one
- **LoRa gateway: devices per gateway depend on the chip.** All slots are reserved in memory, so the app checks
  the list against the board's chip when saving and building: ESP32-S3/C3 up to 18 devices (8 learned + 10 in
  the list), ESP32 9 (4 + 5), ESP32-S2 6 (3 + 3); without a network key 16/9/6. Too many list devices: switch
  them to `network: <gateway>`. ESP32 and ESP32-S2 are built, not tested on a device
- **New page “LoRa” on the website (`/lora/`, EN/DE) and a LoRa section in the README:** how the gateway
  works, tested boards (Heltec Wireless Tracker with 0.17.0 as gateway and radio device; WiFi LoRa 32 V3 only
  with 0.16.0), limits per chip, a comparison.
- **Deep sleep over WiFi: no more silent wake-ups (device library 0.17.0).** On an ESP32-C3 about one wake-up in
  three sent nothing: the broker's confirmation before sleeping (200 ms) often came too late. Now the device
  waits up to 2 s (`SY_SLEEP_DRAIN_MS`); without confirmation it reconnects once and sends everything again
  (your code may publish again then – keep events idempotent). The sync marker is repeated once if it gets
  no answer. The Home Assistant discovery only counts as delivered after the broker confirmed it
- **Deep sleep: fast WiFi reconnect (ESP32, `SY_WIFI_FAST`).** After deep sleep the device connects straight
  to the last access point (channel and BSSID only in RTC memory, never in flash or the log; dropped on
  power-on, new firmware or a broken entry). On failure the next wake-up searches normally; after 2 failures
  in a row the fast way pauses for 20 wake-ups. Test board (ESP32-C3): 1.2 s instead of 6.1 s to WiFi, about
  2.3 s awake per wake-up, no silent wake-up in 54 and 32 wake-ups
- **Deep sleep: discovery on the first start.** The longer start limit (`SY_SLEEP_START_S`) now holds until
  the network was there and the whole discovery is sent (over LoRa it often takes longer than *Awake at
  most*); a discovery cut off by sleep continues on the next wake-up where it stopped
- **Transmit power hint softened:** 8.5 dBm (ESP32-C3 SuperMini) is only something to try on WiFi problems –
  on the test board it made reconnects after deep sleep slower. The default stays at full power
- `SY_SLEEP_DIAG` (device library, set by hand, never by the app): measuring aid for deep sleep with one line
  per wake-up in RTC memory, printed on the next start; no network names or addresses in it

## 0.16.0 – flashing from the phone, own modules, Modbus TCP, analog templates

<!-- minLib: ANALOG_MV_MIN_LIB -->

- **Hardware profile Heltec WiFi LoRa 32 (V3): battery measurement** as a pin table row (GPIO1, divider
  switched by GPIO37, VBAT = reading × 4.9 – measured on a real board), with battery voltage and charge
  level in Home Assistant; GPIO1 and GPIO37 are no longer locked
- **LoRa gateway: back to the previous firmware if the new one does not work (ESP32).** After an OTA
  update the gateway confirms the new firmware only when WiFi, MQTT broker and radio chip run at the
  same time; otherwise after 5 minutes (`SY_LORA_GW_VERIFY_S`) it logs the reason and starts the previous
  firmware again. Until confirmed it accepts no further OTA – flashing then says “Gateway is still checking
  the last update, please wait up to 5 min”. Needs the device library 0.16.0. While the new firmware is
  being checked, the gateway does not restart because of a missing network (`SY_NET_RESTART_S`) – the
  5-minute check decides and logs the reason.
- **ESP32 builds run in DIO flash mode,** so that OTA from ESPHome/Tasmota works with any bootloader. The
  board definitions build for QIO; behind a DIO bootloader (ESPHome, Tasmota) that firmware could not read
  its own flash (settings, OTA check). Boards with octal flash (OPI) stay as they are. Because the build
  changes, every ESP32 device shows *update due* once after the update to 0.16.0. Tested on the device with
  ESP32-S3 and ESP32-C3 (behind a DIO and a QIO bootloader); DIO is the default on the classic ESP32 too, but
  not tested on a device there
- **Security: only the own page may change things.** Every changing request (save, build, flash, delete,
  file and module ZIP uploads) must come from the Sketchyard page itself; a request that another website in the
  same browser sends (cross-site, also another port on the same computer) is refused with 403 – also without
  sign-in. Home Assistant (Ingress, also remote via Nabu Casa) and command-line tools keep working
- **Flashing from the phone:** with Chrome for Android over HTTPS, *Flash via USB* works with the
  board on the phone (USB OTG) – over WebUSB, chosen automatically. Tested: ESP32-C3, ESP32-S3,
  ESP8266 with CH340, Pico 2; same way but untested: ESP32-C6, ESP32 with CH340, Pico (RP2040). Pico
  on the phone: written through its BOOTSEL interface (PICOBOOT), only the sectors in the firmware
  file, read back and compared before the restart – if it differs, the Pico stays in BOOTSEL mode.
  The screen stays on while flashing; if the first connection fails because the board is just
  re-connecting, Sketchyard tries once more (also on the computer). Not from the phone: CP210x, FTDI,
  CH343 and AVR boards (Uno, Mega, Nano). New documentation page *Flashing from the phone*; new
  bundled component web-serial-polyfill (Google, Apache-2.0)
- **Flashing via USB never guesses the board:** after a restart Sketchyard continues by itself only
  if exactly one plugged-in board clearly is the same one; otherwise it asks with *Choose the board*
  (also on the computer and for a Pico in BOOTSEL mode). Before writing it compares the chip (ESP:
  also its MAC) with the first connection in the same window and stops if they differ. The MAC no
  longer appears in the flash log
- **Analog templates ACS712 and voltage divider:** in an analog row, *Template …* fills in scaling, unit
  and class. ACS712 (5/20/30 A) with a divider suggested per board (10 kΩ / 20 kΩ on ESP32-S3 and NodeMCU,
  10 kΩ / 10 kΩ on ESP32 and ESP32-C3; 20 kΩ = two 10 kΩ in series). OUT needs a load of at least 4.7 kΩ
  (data sheet): the template warns below that – a 1 kΩ / 2 kΩ divider pulled OUT down from 2.5 V to
  0.88 V in the hardware test. Never put OUT directly on A0 once current flows; always via the divider
  (≥ 4.7 kΩ). Voltage divider from the E12 series for
  any input voltage, own resistors are checked too. The calculation knows the measuring range per family
  (ESP32 2.45 V, ESP32-S2/-C3 2.5 V, ESP32-S3 3.1 V) and the divider on the NodeMCU/D1 mini board
  (A0 up to 3.2 V)
- **Analog in mV (ESP32):** option *Read in mV* reads factory-calibrated millivolts instead of the raw
  value – more exact. Needs the device library 0.16.0; with an older one the row reads the raw value
- **BME280/BMP280:** when the sensor does not start, the device log says which chip really answers at the
  address (BME280, BMP280 or something else) – helps with the common mix-up of the two boards. Needs the
  device library 0.16.0
- **Generate secrets:** *Settings → Secrets → Generate randomly* creates a LoRa key (32 hex digits) or an OTA
  password (24 characters) from a secure random source, like ESPHome. A LoRa block without a chosen key gets
  `lora_key_<device>` automatically. An existing secret is never overwritten silently – *new random* asks first,
  because devices with the old key or password need a new flash
- **Own modules:** *Settings → Own modules* adds own types to the pin table – from a folder in the data
  folder (`modules/<id>`) or from Git, fixed to a full commit hash (no branch, no tag; you confirm that you
  trust the module). A module needs `format`, `version` and `license` in `module.json`, a `LICENSE` and its
  header. Modules that would replace a built-in type or a file/class of the device library, contain links or
  are larger than 1 MB are refused with the reason; the others load anyway. Own types are marked *(own
  module)* in the type selection. Removing is refused while a device uses the module. New documentation
  page *Own modules*. In the Home Assistant app the folder `modules` is in the app's config folder: Samba
  share `addon_configs`, folder `…_sketchyard/modules`, or Studio Code Server; it is part of the app backup
- **Assistant "New module":** *Settings → Own modules → New module …* creates an own module for an I2C
  sensor from a form – id, titles, I2C addresses, interval, 1–4 values (unit, HA device class, decimals),
  license (MIT/BSD) and author (required, goes into `LICENSE`). The module builds right away; until its
  `readValues()` is filled in, the HA entities are *unavailable* (never 0). Each module can be downloaded as
  ZIP and an edited ZIP uploaded again (same checks as a folder, at most 2 MB; replacing an existing module
  only after asking) – the way to edit modules without access to the folder. New documentation page
  *Own module in 10 minutes*
- **Modbus TCP (read):** new type *Modbus TCP* in the pin table, bundled as a module (same format as own
  modules, cannot be removed). One row reads one value from a device in the network – holding/input
  register (u16, s16, u32, s32, f32, word order abcd/cdab, factor) or coil/discrete input – without a pin.
  Rows to the same device share one connection and are read one after the other; a request waits at most
  1 s for the answer without blocking; only opening a connection can block briefly (at most 0.5 s, one per cycle), and after errors it reconnects only after a pause of 1 s up to 30 s. After three
  errors in a row the HA entity is *unavailable* (never 0). ESP32, ESP32-C3/-S3, ESP8266, Pico W and
  WIZnet W5500-EVB-Pico; needs the block *network*. Writing comes later. New documentation page
  *Modbus TCP (read)*
- **Sensor modules BMP180, ADS1115, MPU-6050, HC-SR04:** four new types in the pin table, bundled as
  modules (cannot be removed). BMP180 (temperature + air pressure, I2C 0x77), ADS1115 (4 analog inputs,
  I2C 0x48–0x4b, range selectable), MPU-6050 (acceleration, rotation, temperature – 7 values, I2C
  0x68/0x69) and HC-SR04 (distance 2–400 cm, without blocking `pulseIn()`, ECHO by interrupt). The pin
  table checks the I2C address (one chip per address and bus) and that ECHO is a pin with interrupt
  (ESP8266: not GPIO16, with the list of usable pins). Each value is its own HA entity, *unavailable* when
  the sensor does not answer (never 0); switch HA off in the row to keep the values in the sketch only.
  ESP32, ESP32-C3/-S3, ESP8266 and Pico (RP2040), not Uno/Mega. New documentation page *Sensor modules*

## 0.15.0 – LoRa confirmation, LoRa with deep sleep, WiFi commands with QoS 1

<!-- minLib: LORA_SLEEP_MIN_LIB -->

- **LoRa confirmation and repeat:** the gateway confirms every packet; without confirmation the device sends
  the same packet again (at most 3 sends, only within the airtime budget). Commands from Home Assistant stay
  at the gateway until the device confirms them (at most 5 sends). New diagnostics on the device *LoRa repeated
  packets*, *LoRa lost packets*; on the gateway *LoRa repeated packets*, *LoRa commands lost*. Works together
  with 0.14 devices and gateways (then as before, without confirmation). Needs the device library 0.15.0 on
  both sides for the confirmation
- **Deep sleep with LoRa:** the blocks *sleep* and *lora* now work together (ESP32, not on a LoRa gateway).
  The radio state stays in RTC memory: on waking the device sends at once, without restart message, discovery
  or flash write. The gateway keeps commands – also button presses – until the device wakes and confirms;
  switch/number/select values survive the sleep. Before sleeping the device finishes a running send and waits for its
  confirmation (repeats only start within the first 3 s); values still waiting for airtime count in *LoRa lost
  packets*. The build log warns when sleep time + awake time reaches the
  gateway's 30 min offline time. Needs the device library 0.15.0
- **LoRa airtime in the build log:** airtime per value and per confirmation for the chosen settings; from SF10
  a warning how many values (device) or confirmations (gateway) per hour fit
- **WiFi commands with QoS 1:** devices subscribe to commands with QoS 1 and confirm them only after handling;
  command entities get `"qos":1` in the discovery, so Home Assistant → broker is confirmed too. The session
  stays clean: a command sent while the device is offline or asleep only arrives if it is retained (switch, number,
  select – not button presses)
- **Deep sleep:** before sleeping the device waits (at most 200 ms) until the broker has everything – the last
  log line is no longer lost now and then. Commands arriving in that time are handled and confirmed normally
- Known limit: the very first start of a sleeping LoRa device (gateway search) can take longer than the
  awake time; the device then goes to sleep early once and *LoRa lost packets* shows 1. From the next
  wake on it sends normally

## 0.14.0 – values from Home Assistant, AI interface

<!-- minLib: HA_VALUES_MIN_LIB -->

- **Values from Home Assistant on the device (block *ha_values*):** device → Blocks → *Values from
  Home Assistant*: pick entities by search (state or one attribute), use them in the sketch with
  `HaValue`. The app reads Home Assistant (read only) and sends the values retained over MQTT – at most
  every 5 s per value, always the latest; after more than a minute without Home Assistant all values
  become `unavailable`. In the Home Assistant app automatic, in Docker with address + long-lived token
  (*Settings → Home Assistant values for devices* or `SKETCHYARD_HA_URL`/`SKETCHYARD_HA_TOKEN`). Needs
  the device library 0.14.0, not on AVR. With *sleep*: a value that arrives while the device sleeps
  is there at the next wake-up. New documentation page *Block ha_values*
- **AI interface (MCP):** Settings → *AI interface (MCP)*, off by default. An AI client such as
  Claude Code reads devices, project files, pin table, logs and libraries over `/mcp` with its own
  key (shown once, only a fingerprint is stored). Switches allow changing files and building, and
  flash *requests* – each flash must be allowed in the Sketchyard interface, protected devices never.
  `secrets.yaml` is never readable, secret values and key-like strings are hidden (`••••`) and refused
  when writing. Wrong keys: after 5 from one address no more wrong ones for 5 minutes, the right key
  always gets through (also behind a reverse proxy). Home Assistant app: own port `mcp_port`. New
  documentation page *AI interface*

## 0.13.0 – deep sleep

<!-- minLib: SLEEP_MIN_LIB -->

- **Deep sleep for battery devices (block *sleep*):** device → Blocks → *Deep sleep*. The
  device wakes on a timer (ESP32: also on a wake pin), connects, reports, takes the retained commands
  from Home Assistant and sleeps again – `node.sleepWhenDone()` in the sketch, a hard limit
  *awake at most* as fallback. Last change wins between a retained HA command and a value changed on
  the device. HA sensors get `expire_after`, the discovery stays retained at the broker. ESP32 (all
  variants) and ESP8266 (GPIO16–RST bridge); not on the Pico and not together with LoRa. Needs the
  device library 0.13.0
- **Updates over the network for sleeping devices:** the app sets *Stay awake*, waits until the
  device wakes up and confirms, flashes, and clears the flag again – also when the update fails or
  is aborted. On the device *Stay awake* ends after 15 min at the latest. Also a switch in HA
- Dashboard shows the wake reason, the wake-ups since power-on and “stays awake”. New example
  *Battery sensor*, new documentation page *Block sleep*
- README: the release badge links to all releases (prereleases included)

## 0.12.0 – PLC helpers

- **More PLC helpers** in `SketchyardPLC.h`: counters `plc::CTU`, `plc::CTD`, `plc::CTUD` (IEC style),
  `plc::HYST` (on/off thresholds), `plc::DEBOUNCE` and `plc::BLINK` (pulse/pause) – non-blocking,
  `millis()` overflow safe, on every board including AVR. `SyKeep` keeps a counter value across
  restart, OTA update and power loss (ESP32/ESP8266/RP2040, same rule as the pulse counter). New
  example *PLC helpers*
- The reset-safe RAM holds 8 kept values (`SyKeep` and pulse counters together); with more, the
  device log warns at start – the others survive a crash only with the last flash save. After a
  reset from Home Assistant, `keep.save()` writes the new value right away. The PLC docs show how to
  ignore an input that is already on at start (no count on boot)
- README: the release badge also shows prereleases

## 0.11.1 – fix

- **USB flashing of ESP boards really verifies now:** after writing, the flash content is compared
  with the firmware file (MD5); only then does Sketchyard report “written and verified”. If they
  differ, a clear error asks to flash again. Chips flashed without the esptool stub (e.g. in secure
  download mode) cannot be checked this way; Sketchyard then says “written (not verified)”

## 0.11.0 – everyday features

- **Core updates per device:** the device page shows the newest core version that is free for this
  device (if there are only blocked newer ones, a hint such as “6.x blocked for W5500” with reason).
  *Change core version …* first does a trial build with the chosen version; only if it succeeds is
  the device switched (nothing is flashed). *Use old version … again* goes back as long as the old
  version is installed; the Boards page shows which core is the way back for which device
- Known core problems now name the reason in plain text (English/German) and can cover a version
  range and to certain hardware: arduino-pico from 6.x on is marked only for devices with W5500
  Ethernet (tested with 6.3.2); Pico devices without Ethernet can use 6.x freely. Such a version can
  only be chosen on purpose
- **Update all:** dashboard → *Update all …* builds all selected devices first – if one build fails,
  nothing is flashed – then flashes them over the network one after the other (OTA never runs in
  parallel, also not between single flashes). *First one device, then the rest* is on by default:
  the first device must report back without safe mode before the others follow. Offline devices are
  skipped, a run can be cancelled. Protected devices, USB-only boards, HTTP-OTA boards (Mega & Co.)
  and LoRa devices/gateways are never listed. The first device can be chosen. While a run is active,
  its devices cannot be flashed one by one (“cancel first”); single flashes of other devices wait
  until the run has ended. Cancelling during the check of the first device leaves it as “flashed
  (check cancelled)”
- The app's own MQTT status: if “offline” arrives while connected (e.g. a copy of the data folder
  with the same instance ID), the app sends “online” again and warns in the log. If another
  instance with the same ID is running when the app starts (a copied data folder in use in
  parallel), the app takes a new ID and warns. A restart or a re-created container with the same
  data folder keeps its ID
- **Project package:** Projects → *Project package* exports a project with its devices, a lock file
  (core, board, libraries per device), the own libraries the devices need and – optionally – finished
  firmware. Never included: secret values, Wi-Fi data, LoRa keys – plain-text access data in a device
  file becomes a `!secret` placeholder, and every file is searched for all secret values (hit in a
  project file → export stops and names the file and the secret; firmware with built-in access data
  stays out and is built again). Import shows a preview, asks for missing secrets, never overwrites a
  device with the same name silently (skip, replace or another name; protected devices are never
  replaced) and then does a trial build per device, which installs core and libraries. Names are
  compared without upper/lower case (Windows), secrets are also found as hex, `0x` list or base64,
  replacing a project deletes local-only files only after confirmation and never touches a project
  with protected devices, existing secrets are never changed, paths invalid on Windows and oversized
  packages are rejected before anything is written; an empty device selection exports no devices
- **History:** every project gets a local history (Git in the project folder via isomorphic-git, no
  remote, no push). An entry is made after every successful flash (OTA, USB, browser) – always the
  state the firmware was built from – and by hand with *Remember state*. The editor's *History* shows
  the entries with a marker for the device each state is on, the changed files with a diff, and
  *Back to this state* (the current state is remembered first). Fixed ignore list (build folders,
  secrets/credentials files, `.env`, key files, generated `sketchyard_config.h` …); before every
  entry all files and the note are searched for secret values like in the project package – a hit
  writes nothing. A project with its own `.git` is only read. The backup now contains the history;
  restoring from a backup without history keeps the local one. Packages and the file functions can
  never reach `.git`. *Back to this state* first checks every file name of the entry (invalid on
  Windows, `:`, trailing dot/space, reserved names, upper/lower-case duplicates, anything like `.git`)
  and changes nothing if one is invalid. From the history in a backup only objects, refs and `HEAD`
  are taken over – never hooks, the Git config (Sketchyard writes its own) or `objects/info`; a history
  without a valid `HEAD` is not taken over (shown in the preview), a damaged `HEAD` here repairs itself; an empty or broken branch file goes back to the last readable entry
  (reflog, else the newest entry) instead of silently starting a new chain, and missing older entries are reported; `.git.`, `.GIT`, `GIT~1` in a backup are rejected. Entries are shown in the language
  of the interface
- Update all: the job title says “Update 1 device” for a single device
- **LoRa gateway: devices keep their own name in Home Assistant.** The gateway's diagnostic
  entities (signal, last seen …) now carry the radio device's name and `via_device` = gateway. Before,
  they could create the device without a name when they arrived first, and Home Assistant showed a
  substitute name (e.g. the title of the MQTT integration). Build and flash the gateway again; Home
  Assistant then takes over the name (unless you renamed the device there yourself).

## 0.10.0 – easier to use, persist variables, Docker

- **New device in three steps** (name → board or hardware profile → network); expert options under
  *Advanced*. Wi-Fi goes straight into the secrets, never into the device file. *Later* creates the
  device without Wi-Fi: it then waits for Improv (USB) or the hotspot, and the checklist shows
  "Wi-Fi missing"
- **Setup checklist** at the top of the device page; every open point leads to the place where it is
  fixed
- **Install** = build + OTA or USB in one dialog (USB automatically the first time or when offline,
  with the reason). It stops at the first check error and leads to the field
- **Overview cards** with board, last seen, version, update strip, safe mode and outdated library
- **Pin table:** quick buttons (+ Relay, + Button, + DS18B20) add a row with a free pin and a default
  name (RELAY1, BUTTON1 …). Leaving the pin table with unsaved rows asks *Save / Discard / Cancel*
- Phone: compact device tabs, header and log chips
- **Persist variables:** `Persist<uint32_t> hours("hours", 0);` keeps its value through restart,
  power loss and OTA update – numbers, bool, structures and `String`. Changes are saved together at
  most once per interval (block settings *Persist variables*, default 60 s) and always before a
  planned restart or OTA; version + CRC check, an invalid record gives the start value. New
  documentation page *Persist variables* and example **Operating hours counter**
- **Docker image** without Home Assistant OS: `ghcr.io/skafuu/sketchyard` (amd64, arm64), built
  from the same Dockerfile and app archive as the Home Assistant app. A ready `docker-compose.yml`
  (repo and release): one data folder, host network recommended, optional USB devices. Without
  Home Assistant the app has its own **sign-in**: password chosen in the browser with a setup code
  from the container log, or fixed with `SKETCHYARD_PASSWORD` (also the way back if forgotten);
  only a hash is stored, sessions 30 days, five wrong attempts block for five minutes. In Home
  Assistant nothing changes (ingress). New documentation page *Installation with Docker*
  (network, sign-in, any MQTT broker, USB over HTTPS or on the server, update, moving from the app)
- Device library **0.10.0**

## 0.9.0 – LoRa + gateway, hardware profiles

<!-- minLib: LORA_MIN_LIB -->

- **LoRa** (new blocks, EU868, ESP32 with SX1262, RadioLib 8.0.0):
  - **`lora`**: the device sends its values over LoRa instead of Wi-Fi – encrypted (AES-128-CCM, one key
    per device as `!secret`), within the airtime limit (duty cycle), waiting values are coalesced
  - **`lora_gateway`**: an ESP32 with Wi-Fi forwards up to 16 LoRa devices to the MQTT broker; each one
    becomes its own Home Assistant device (via the gateway) with RSSI, SNR, packet loss and last seen
  - The gateway only publishes a device's own topics (`sketchyard/<device>/…` and its own HA discovery);
    anything else is dropped
  - Commands from Home Assistant carry a command number, each packet carries an epoch: recorded or
    repeated packets are dropped, a button press is never executed twice
  - **Switches and buttons from Home Assistant act at the device's next packet** (about one send
    interval) – LoRa devices only listen right after they sent. At most **6 waiting
    commands per device**; a newer value for the same switch replaces the waiting one
  - Protocol and limits: `docs/lora-protocol.md`
- **Hardware profiles** when creating a device: choose "Board" or "Hardware profile". A profile is a
  board plus its built-in hardware: **Heltec Wireless Tracker (V1.1)** and **Heltec WiFi LoRa 32 (V3)**.
  The pin table is prefilled with the built-in parts (see the new rows below); the pins of the
  built-in radio (and the GPS PPS pin) are locked with the reason ("built in: LoRa reset"). Each row can still use such a pin with "Use the pin anyway".
  Everything stays changeable. The switching levels (Vext …) were confirmed from a running
  configuration on real boards.
- Board pictures for both Heltec boards (from the manufacturer documents, not checked on a real
  board yet); the Tracker shows its two headers per side with the gap between them.
- ESP32-S3 boards whose core uses other default pins (Heltec: I2C on GPIO41/42, SPI on GPIO8–11) are
  checked with those pins.
- **New pin table rows** (group *Power, GPS, display*), each with a documentation page and example:
  - **Power switch** (Vext): GPS and display switch it on when needed and wait until the voltage is
    stable; works with inverted boards (WiFi LoRa 32 V3: on at LOW)
  - **Battery**: voltage divider with factor and optional divider switch pin, Li-Ion charge in %;
    voltage and charge as Home Assistant sensors
  - **GPS** (ESP32): own NMEA parser (RMC/GGA/GSA, no extra library); position as Home Assistant
    **device tracker** on the map, altitude and satellites as sensors
  - **Display** TFT ST7735 (SPI, ESP32) and OLED SSD1306 (I2C): text lines with `line()` like printf
    and `value()`, pages turned by a button row – no graphics code needed
  - The hardware profiles use them: Tracker = power, LED, button, battery, GPS, TFT; LoRa 32 V3 =
    power, LED, button, OLED. Checked on a real Heltec Wireless Tracker (display, button paging,
    battery, GPS data)
- **Safe mode:** opening the serial monitor (USB) and the reset button no longer count as failed
  starts on ESP32 boards; crashes, watchdog, brownout and `ESP.restart()` from your code still do.
  Which restart counts on which chip: table on the *ota* page
- Device library **0.9.0**

## 0.8.3 – fix: safe mode after a Wi-Fi outage

- Devices without hotspot went into safe mode permanently after a longer Wi-Fi outage; not any more.
  Build and flash the device again. The restart after a long time without network no longer counts
  as a failed start (and does not end a safe mode); the firmware rollback after OTA is unchanged
- Device library **0.8.3**

## 0.8.2 – how each board picture was checked

- Every board picture says how its pin order was checked: **on a real board** (ESP32-C3 SuperMini,
  W5500-EVB-Pico2, NodeMCU v3, Arduino Nano), **cross-checked with Wokwi data** (Pico, Pico 2,
  W5500-EVB-Pico, ESP32-DevKitC, ESP32 DevKit V1, ESP32-S3-DevKitC-1) or **from the manufacturer
  documents only** (D1 mini). Pictures that were not checked on a real board show a short note below
  the picture, on the pinout page and on the website. Only facts were compared with Wokwi; nothing
  was copied (see THIRD_PARTY).
- Device library **0.8.2**: only the version number – updating is optional

## 0.8.1 – more boards, device info from the device

- **Home Assistant device info from one source:** with the block `ha` and device library 0.8.1 the
  device itself reports name, manufacturer, model and versions; the app no longer overwrites them.
  `node.haDevice().setManufacturer()` / `setModel()` now stay, new `setHardwareVersion()`. Defaults:
  manufacturer *Sketchyard*, model = board, hardware version *Sketchyard library x.y*. Devices with
  an older library keep the previous behaviour until you update the library
- **Pin table for ESP32-S3, Arduino Nano/Uno/Pro Mini (ATmega328P) and Mega 2560:** pin data and
  checks (S3: strapping pins, flash/PSRAM pins, GPIO33–37 with octal PSRAM/flash, USB pins; AVR:
  PWM and interrupt pins, no internal pull-down, A6/A7 analog only, fixed I2C pins)
- Board pictures and pinout pages for **ESP32-S3-DevKitC-1** and **Arduino Nano**
- NodeMCU v3 (LoLin): the two reserved pins are labelled *RSV/G* and *RSV/VU*
- Device library **0.8.1** – update it per device in the tab *Blocks* to get the device info from
  the device

## 0.8.0 – board pictures

- **Board pictures:** Sketchyard draws 11 common boards itself from its pin files: ESP32 DevKitC
  (38 pins), ESP32 DevKit V1 (30 pins), ESP32-C3 SuperMini, D1 mini, NodeMCU v2/v3, Raspberry Pi
  Pico/Pico W, Pico 2/Pico 2 W, W5500-EVB-Pico and W5500-EVB-Pico2. The picture is in the board
  selection and in tab *I/O*. Used pins show their names and are colored by the pin-table checks.
  Click a pin to jump to its row, or click a free pin to add a row
- Boards without a picture show the pin list of the chip and suggest a board with a picture
  (*choose the board more exactly*)
- **Pinout page** per board, printable on A4, English/German. It is in the app (link below the
  picture, with your pins) and on the website under *Boards*
- Pin-table message about missing pull resistors now uses the field name from the app
  (*Pull resistor: none*)
- Website: pictures renewed; workflow actions on Node 24
- **Copyright holder:** Michael Thallmayer (MT-Automation) – NOTICE file, SPDX headers, device
  library LICENSE, package.json
- **Additional term for the app (AGPL section 7(b)), from 0.8.0:** the attribution *Sketchyard by
  MT-Automation (Michael Thallmayer)* stays in the info area (Settings → About), also in
  modified versions. Nothing else changes; the device library and 0.7.0 and earlier are not
  affected. *Settings → About* now shows it with the copyright and a link to mt-automation.at
- Contributions to the app need the [CLA](CLA.md) (you keep your copyright; the maintainer may also
  license them commercially). Pull-request template with the CLA checkbox
- README and website: *For companies*
- Device library **0.8.0**: only the version and the copyright holder changed – updating is optional

## 0.7.0 – ready for the public

- **English and German** everywhere: app (Settings → Language, default follows Home Assistant),
  server messages and build hints, device texts (hotspot page) and examples. English is the
  fallback; a test finds missing translations
- Home Assistant entity names created by the app follow the device language; entity IDs never
  change
- **Examples in English** with new names (e.g. *RelayHA*, *ShutterHA*, *PulseCounter*); old
  example names in existing projects are still recognised. German READMEs as `README.de.md`
- Device library: logs, restart reasons and `#error` texts in English
- New README, app documentation (DOCS.md) in English, website <https://skafuu.github.io/sketchyard/>
  (English/German), issue templates, CONTRIBUTING and SECURITY
- **Documentation on the website** (English/German): getting started from installing to the first
  device with a DS18B20 in Home Assistant, one page per block and per pin-table component (purpose,
  wiring, options, code example, entities – generated from the library sources), Home Assistant
  entities, PLC-style programming, switching from ArduinoHA, FAQ. A test checks that every
  component has a page and that every code example builds
- Sensor value names in Home Assistant (*Temperature*, *Humidity*, *Pressure*) follow the device
  language
- Pin table: the placeholder for pulses per unit now shows the default (1), with an example below
- Device library **0.7.0** – update it per device in the tab *Blocks* (*Bausteine*)
- **License:** from 0.7.0 the app is AGPL-3.0; earlier versions remain MIT; the device library stays
  MIT (your sketches and firmware are not affected). *Settings → About* and the navigation link to the
  source of the running version

## 0.6.1 – WLAN fallback and clock

- **WLAN fallback hotspot** (block network, option `hotspot`): after N minutes without WLAN
  (default 3) the device opens the hotspot `<device>-setup` – always with a password from the secret
  `ap_password` (8–63 characters, no open hotspot). The setup page works offline (networks with
  signal, password, *Speichern und neu starten*); stored passwords are never shown. The credentials
  survive restarts and OTA; stored ones are tried first, then the compiled ones. The device keeps
  searching while the hotspot runs and turns it off one minute after reconnecting. The app shows
  *WLAN am Gerät geändert* and offers *gespeichertes WLAN löschen*. With several access points of the
  same name, getting back online can take a few minutes. Real test on ESP8266 and ESP32-C3; Pico W /
  Pico 2 W build only
- **WLAN over USB (Improv-Serial)**, option `network.improv` (on for new devices): after flashing in
  the browser the app offers *WLAN einrichten* – networks with signal, password, connect. The
  device listens only during the OTA window, in safe mode and without WLAN; wrong credentials are
  rejected and not kept
- ESP32: new firmware only counts as good once it has been on the network. A restart by command
  (restart, normal, safe, wifi_forget) in the first 60 s after an OTA update no longer returns to the
  previous firmware; a restart without network still does

- **Block `time` (clock):** NTP (servers selectable, default pool.ntp.org), fallback over MQTT from
  the app (`sketchyard/time`), time zone chosen by name and turned into a POSIX rule (daylight saving
  by itself), sunrise/noon/sunset from coordinates (suggested from Home Assistant). In the sketch
  `node.time()`, `node.timeValid()`, `node.sun()`. Valid only after a sync since the start – without
  network nothing switches by time. With `ha`: diagnostics *Zeit gültig* and *Letzte
  Zeit-Synchronisation*. Real test on ESP8266, ESP32-C3, Pico 2 W5500: valid 2–16 s after the start
- Example **Zeitschaltuhr** (blinds and outdoor light by sun times, interlocked, safe without valid
  time, switching time fires once a day only right after it)
- **More diagnostics** (block status, like ESPHome): WLAN signal in dBm and %, WLAN reconnects,
  chip temperature (ESP32-C3/S2/S3/C6, RP2040/RP2350 – not ESP8266 or the classic ESP32), free RAM
- **New permission `homeassistant_api`** in the HA app: used for exactly one read, `GET /api/config`,
  to suggest the location (latitude/longitude) of Home Assistant in the time block. Nothing else is
  called and nothing is written. The time zone comes from the Supervisor without this permission
- Chip temperature entity is chosen by the chip of the board (from the board definition), no longer by
  board names: boards with a classic ESP32 (e.g. d1_mini32, m5stack_core, ttgo-t1, wesp32) no longer
  get an entity that always shows *unknown*
- Fix: pulse counter (pin table type `pulse`) failed to link on the classic ESP32
  (*dangerous relocation: l32r*); the interrupt now lives in its own source file
- Device library **0.6.1**: existing devices keep their library version – to get the fixes and the new
  blocks, update it in the device tab *Bausteine*

## 0.6.0 – components

<!-- minLib: IO_MIN_LIB -->

- **Pin table** per device (tab *I/O*), like a PLC I/O list: name, pin, type (input, push button,
  output, relay, PWM, analog, pulse), options, HA tick. The app generates constants and
  `io.NAME` objects (`sketchyard_io.h`); user code is never rewritten
  - Board knowledge from a file per chip family (RP2040, RP2350, ESP32, ESP32-C3, ESP8266): only
    existing pins selectable; errors for flash/internal pins, missing ADC/pull/interrupt, double
    use, pins used by the network block (W5500 SPI); hints for boot/strapping pins, ADC2 with
    WLAN, RP2350 pull-down erratum E9, bus pins the code uses (Wire, SPI, Serial1)
  - Outputs: idle level before the pin becomes an output (first thing in `node.begin()`),
    active LOW by default, interlock with switch-over pause, max on time (already in the OTA
    window), all outputs idle during OTA and in safe mode
- **Sensors** in the pin table: DS18B20 (several per pin), DHT22, BME280, BMP280, SHT3x – measured
  without blocking `loop()`, HA sensors with device class/unit (temperature, humidity, pressure),
  *unavailable* after 3 failed readings, temperature correction. I2C pins checked per chip
  (RP2040/RP2350 pairs, two buses on ESP32), address conflicts, shared buses. The libraries are
  added to the device in a fixed version (licenses checked, THIRD_PARTY.md)
- **Palette** in the workspace (tab *I/O* next to Modules/Files): pins and components of the pin
  table with their calls (`io.NAME.on()`, `.clicked()`, `.temperature()` …) – click inserts at the
  cursor, or drag into the code; on the phone the code view opens after inserting. Creating stays
  in the table (link “Edit pin table”)
- **Pulse counter** keeps its count across restart, crash, OTA and power loss (reset-proof RAM +
  flash every 10 min and before OTA/restart)
- Device library 0.6.0: `SketchyardIO.h` (`SyInput`, `SyButton`, `SyOutput`/`SyRelay`, `SyPwm`,
  `SyAnalog`, `SyPulse`), sensor headers (`SketchyardDS18B20.h`, `SketchyardDHT.h`,
  `SketchyardBME280.h`, `SketchyardBMP280.h`, `SketchyardSHT3x.h`), unit tests `test/io_test.cpp`;
  test build `tools/test/io-build.ts`
- **Examples, round 2**: *Klima-Sensoren und Kellerlüftung* (DS18B20, SHT3x, BME280, DHT22,
  fan by absolute humidity), *Dimmbares Licht (PWM)* (HA light, push button dims),
  *Füllstand analog* (two-point calibration from HA buttons, `SyAnalog::setScale()`),
  *Zwei Gewächshäuser* (HA sub-devices via `via_device`), *Mega + Ethernet-Shield* (only
  `SketchyardHA.h`, Mega 2560). *Relais* and *Impulszähler* now use the pin table (shorter code,
  the counter keeps its count). Examples bring their pin table with pins per chip family; the app
  fills it in when the device is created
- Fixes from the real tests on the test boards: sensors report their own availability in the HA
  discovery (a missing probe now shows *unavailable*); sensor build on the Pico (`initializer_list`);
  pulse counter on a new ESP8266/Pico board: the unused file-system area is formatted once so the
  count survives updates (existing file systems and foreign data are never touched – warning in
  the log instead). Real-test script `tools/test/io-real.ts` (test boards, test broker)
- **Safe mode by command no longer survives new firmware:** the reset-proof memory carries a
  firmware ID (set by the app for every build). After flashing a different firmware (USB or OTA)
  the device starts normally, failed starts of the old firmware no longer count, start reason
  *new firmware*. Previously the flag stayed on the Pico after USB flashing until the command
  *normal*
- **WLAN transmit power** (block network, ESP32/ESP8266): optional `tx_power` in dBm (form:
  *Sendeleistung*). Lower power helps boards with a poorly matched antenna – the ESP32-C3 SuperMini
  test board lost WLAN at full power and runs stable with 8.5 dBm. Default unchanged (full power)
- Project created from an example on the projects page: the first device added later gets the
  example's pin table, libraries and blocks (before: empty pin table, build error). A build that uses
  `io.…` without a pin table now says so instead of only the compiler error
- Boards without blocks (e.g. Mega): including `SketchyardHA.h` or another library header is
  enough – the app adds the device library to the build (includes in comments don't count)
- Deleting a device also removes its build cache
- Known limit: on the RP2350 (Pico 2) the reset-proof RAM does not survive a reset, so after a
  crash or watchdog reset the pulse counter restarts from the last flash save (up to `save_min`
  minutes of pulses missing) – use a smaller `save_min` for important counters

## 0.5.3 – easier to use, works on the phone

- **Phone:** navigation with labels, larger tap targets, no sideways scrolling – tables wrap,
  devices found in the network are shown as blocks
- **Device cards:** if “Flash” is greyed out, the reason is shown below it (OTA address missing,
  build first, USB only); start reason in plain words (“new firmware” instead of a reset code);
  “no version” instead of “v?”; online/offline as text
- **Found in the network:** address on two lines (name, then IP · port); choosing a device in the
  list assigns the address directly (with a question first); “create new” / “hide” as links
- **New device:** order name → board → example → OTA (“can be added later”); common boards as
  one-click chips; the button says what is still missing
- **Device panel:** fields wrap when the panel is narrow; board shown by name (FQBN as tooltip),
  board options can be expanded; the workspace header shows the board name; panel button with text
- **Pico via USB:** three numbered steps, clear button texts
- **Boards page:** wide search field; total size shown only once counted

## 0.5.2 – examples gallery, PLC blocks

- **New project → From example:** gallery with categories, only examples that fit the chosen
  board, what hardware you need, preview of every file. The result is a normal project (modules
  under `src/`, `config.h` with pins) – change anything afterwards; blocks the example needs (e.g.
  Home Assistant) are switched on
  - Examples: basic structure, relay/switch in HA, push buttons with HA 2026.12 button events,
    parameters from HA that survive a restart, roller shutter/blind with run time and tilt, S0
    pulse counter → energy dashboard, step sequence in PLC style, all-demo
  - Relay outputs in the examples: polarity per output in `config.h` (default active LOW like
    most relay modules); at start the idle level is written before the pin becomes an output
  - Every example is test-built on each fitting board before a release
    (`tools/test/examples-build.ts`)
- Device library: **PLC blocks** `plc::TON`, `TOF`, `TP`, `R_TRIG`, `F_TRIG`, `SR`, `RS` – like
  IEC 61131-3, non-blocking, `millis()` overflow handled, unit tests
- Device library: cover `setPosition()`/`setTilt()`/`setState()` with an unchanged value inside a
  command callback now counts as “set by the sketch” (HA shows the real position, not the target)

## 0.5.1 – OTA in lockstep, HA 2026.12 buttons, cover tilt

- **Fix OTA (all boards with ArduinoOTA):** the app now sends firmware in lockstep like `espota.py`
  (one block, wait for the device's acknowledgement). Before, it streamed without pause; sketches
  that feed their watchdog only in `onProgress` (common with ArduinoHA sketches on the Pico)
  restarted in the middle of the update and stayed on the old firmware. No acknowledgement for
  10 s → the update stops with a message
- Device library: **`HaButtonEvent`** – a push button with Home Assistant's standard button events
  (`press_start`, `press_end`, `long_press_start`, `long_press_end`, `single_press`, `multi_press`
  with `press_count`), so the HA 2026.12 triggers *Button pressed* (also double/triple press),
  *Button held* (repeating) and *Button hold ended* work directly. Debouncing and detection built in:
  `button.update(digitalRead(PIN) == LOW)`
- Device library: **cover tilt** – `enableTilt()`, `setTilt()`, `onTiltCommand()`, optional slat
  angles (`setTiltAngles()`), *stop tilt* as `CmdStopTilt`
- All-demo template: wall button (simulated) and tilt
- Tools for moving from ArduinoHA (`tools/test`): read-only capture of an existing device through
  Home Assistant (`ha-ws-capture.mjs`); `ha-compare migrate` takes the reported values (not the
  scaled command values) and can write them through Home Assistant instead of a broker login

## 0.5.0 – Home Assistant block

- **Device library: block `ha`** – Home Assistant entities straight from the sketch (own code, MIT):
  sensor, binary_sensor, switch, button, number, select, text, light, cover, fan, climate, lock,
  scene, event, device trigger, tag. Discovery is streamed (little RAM), entities come back after a
  restart of the device or of Home Assistant, values can be restored from the broker
  (`setRestore`) or start from a default (`setCurrentState`)
  - Same discovery topics and unique_ids as ArduinoHA → switching keeps names, rooms,
    automations and history (state/command topics change, HA follows automatically); guide in
    `docs/arduinoha-umstieg.md`
  - `SketchyardHA.h`: the `ha` block alone for any board (e.g. Mega + Ethernet)
  - App: *Blocks* tab → tick *Home Assistant*; template *All-demo*; editor snippets (type `ha`)
- Device library: subscribe to other topics (`node.subscribe()`, wildcards, kept after reconnect),
  `onMessage()`, `publishTo()`, `onConnected()`, `mqttConnected()`
- Device library: fixed Ethernet MAC from the device definition (`defines: SY_ETH_MAC`)
- **Fix Pico / Pico 2:** OTA of large firmware (transfer > ~8 s) ended in a watchdog reset.
  Now the watchdog stays on and is fed only while data arrives; if the transfer stalls for 30 s
  the board restarts by itself with the old firmware (never stuck, never in BOOTSEL)
- **Fix OTA (all boards):** if the device restarted in the middle of a transfer, the app waited
  forever and the job stayed “running”; now it stops with a message
- Pico USB flash in the browser: step display, drive chosen once and remembered, chip check
  (INFO_UF2.TXT), “done” only when the serial port is back
- Dashboard *Found in the network*: suggests the existing device it belongs to (one click only if
  exactly one matches), *create new* and *hide* as secondary buttons
- Libraries: the bundled device library counts as used by devices with blocks and can't be deleted
- Secrets: *change* starts with an empty field, empty = unchanged
- arduino-pico: 5.6.1 preselected (tested with W5500; 6.3.2 makes the W5500 deaf), hint at the
  version and on W5500 boards

## 0.4.1 – fix: USB flash in the browser stuck on “running”

- A browser flash whose page was left (e.g. Pico waiting for the drive) kept the device busy for
  15 minutes; new attempts queued silently behind it and did nothing visible
- Now: a new attempt ends the stuck one; another flash in progress (OTA, USB on the server) is
  refused right away instead of queuing; the browser sends a sign of life every 20 s and the flash
  is cancelled after 2 minutes without one; leaving the page while waiting cancels at once

## 0.4.0 – USB flashing in the browser

- **Flash over USB from your own PC** (Web Serial) – firmware tab → *Flash via USB* → *In the
  browser*; the old way (*On the server computer*) stays for installs without Home Assistant
  - **ESP32 / ESP8266** with esptool-js: bootloader, partitions and app; settings stored on the
    device (NVS) are kept; wrong chip → nothing is written, the board restarts as before
  - **Pico / Pico 2** (arduino-pico): reset into the boot drive, then save the `.uf2` onto it;
    also works for a board already in BOOTSEL mode
  - **AVR** (Nano, Uno, Mega): STK500 with chip signature check and verify
  - Same checks as OTA: board options, protected devices only after typing the name; the result
    shows as *flashed*, a failed flash keeps the previous state
- Clear notice without Web Serial or HTTPS (plus firmware download); inside Home Assistant a button
  opens Sketchyard in a new tab, where USB access is allowed
- Device library: last reset “USB” on ESP32 (flashing/monitor)
- License texts of bundled components under `licenses/`, overview in `THIRD_PARTY.md`

## 0.3.0 – device library (building blocks)

- **Sketchyard device library** (MIT, ships with the app): tick blocks in the new *Blocks* tab
  instead of writing network/OTA code – `node.begin()` / `node.loop()` in your sketch
  - **network**: WLAN (best access point first, then one by one) or Ethernet (W5500, W5100S,
    ENC28J60 on arduino-pico), reconnect, restart after 60 s without network
  - **ota**: ArduinoOTA, 30 s OTA window after start, watchdog, **safe mode** after 3 failed
    starts (your code doesn't run, OTA does), ESP32 rollback to the previous firmware
  - **status**: running version, uptime, IP, last reset with location (`SY_MARK`), safe mode →
    app and Home Assistant diagnostic entities, restart button
  - **logs**: `node.log()` → live log in the workspace
- Device card says **running** only when the device reports it, otherwise **flashed**; shows safe
  mode, last reset and a rollback hint
- Settings: *MQTT for devices* (own device user, password as secret)
- Several instances on one broker: a non-HA instance stays passive when the HA instance is active
- Project template uses the library
- Fixes: server crash when a device was deleted during an MQTT update; Windows file lock on save

## 0.2.0 – safe for real devices

- **Workspace**: files, code and device panel side by side, build/flash log below (collapsible),
  panel sizes remembered; compact navigation inside Home Assistant
- **Device panel**: definition as form or YAML, parameters (`defines`) as form with secrets as
  choice, firmware list with USB flash and rollback; building blocks placeholder (milestone 4)
- **Protected devices**: flashing (OTA, USB, rollback) only after typing the device name; Home
  Assistant shows the version without *Install*
- **Found on the network**: take over a device as new device (prefilled) or assign its address to
  an existing one
- **Backup**: export/import as one ZIP with preview per entry; without secrets also without
  firmware (passwords are compiled in)
- **Secrets hidden** in settings; secret values are replaced in logs and error messages
- **Project template** with modules (`src/*.h/.cpp`), `config.h`, network + OTA module; **New
  module** shows the change before writing; file tree as modules or plain files, rename, folders
- OTA password/port of the device definition reach the sketch as `SKETCHYARD_OTA_PASSWORD` /
  `SKETCHYARD_OTA_PORT`
- Fix: a failed flash no longer forgets which version runs on the device

## 0.1.1

- Home Assistant app: fixed Debian base image, icon and logo

## 0.1.0

- First test release: build with pinned cores and libraries, OTA for ESP8266, ESP32, RP2040/RP2350
  and Mega + Ethernet, USB flash, MQTT discovery
