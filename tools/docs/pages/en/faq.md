# FAQ

## Why not just ESPHome?

ESPHome is excellent when a device is a combination of components ESPHome already has – take it then. Once the logic gets longer (a step sequence, a shutter with run time and interlock, your own protocol) you end up writing C++ in YAML lambdas. Sketchyard starts from the other side: the sketch is yours, plain Arduino C++, and the library adds what ESPHome gives you for free – network, OTA, safe mode, status, logs, entities. You can use any Arduino library and move the code to the Arduino IDE or PlatformIO at any time.

## Can I switch a device from ESPHome or Tasmota by OTA?

Yes. ESP32 builds run in DIO flash mode, so the firmware works with any bootloader – also the one
ESPHome or Tasmota left on the device (an OTA update does not replace the bootloader).
Tested on the device with ESP32-S3 and ESP32-C3; DIO is the default on the classic ESP32 too, but not tested
on a device there.
If you build outside the app (Arduino IDE, arduino-cli with the `sketch.yaml` from the build folder), the FQBN
already contains `FlashMode=dio`. If the board has no such menu, the `sketch.yaml` carries a note – then build
with the `--build-property` values named there, otherwise the firmware does not run behind an ESPHome or Tasmota bootloader.

**From ESPHome (ESP32 only):** this is how it works from the app, without a USB cable:

1. Create the device in Sketchyard, with WiFi and MQTT. As **OTA address** enter the IP the device has now with ESPHome.
2. **Install** → **Over WiFi (OTA)**. In the dialog tick **ESPHome is still running on the device** and enter the OTA password from the ESPHome configuration. It is only used for logging in and is not stored.
3. Sketchyard waits until the new firmware reports in and then stays online for a little over 2 minutes without interruption, a little over 6 minutes for a LoRa gateway. Only then is the switch done. If the device switches back to ESPHome, the log says so. Sketchyard keeps a device with the block sleep awake during this time. If the new firmware only starts in safe mode, Sketchyard reports that as an error; the device needs the block status for this.

Whether the device can fall back to ESPHome depends on the bootloader on it. Do not rely on it for devices that are hard to reach: try the firmware on the same kind of board on the bench first and keep a USB cable ready.
Switch an ESP8266 once via USB. Home Assistant gets new entities; delete the ones from ESPHome yourself afterwards.

## Why MQTT and no native API?

The MQTT discovery of Home Assistant is a documented, stable interface. It works with every board (even an Arduino Mega with an Ethernet shield), needs no custom integration in Home Assistant, and other tools can read the same data. The price is a broker: in Home Assistant the **Mosquitto broker** app plus the MQTT integration – see [Getting started](getting-started.html#broker). Sketchyard finds the broker by itself; devices log in with their own user.

## Does Sketchyard change my code?

No. Generated files (`sketchyard_config.h`, `sketchyard_io.h`) live in the build folder. Helpers like **+ Module** show the change first and only write on a click.

## Can I use my existing sketches and libraries?

Yes. Any library from the Arduino library manager, a ZIP or Git, in a fixed version per device. Existing sketches are imported under *Projects*; the blocks are optional.

## Does it work without Home Assistant?

Yes, as a local web app (Node.js 22 or newer) on Windows or Linux – see the [README](https://github.com/SkaFUU/sketchyard#readme). For entities you still need an MQTT broker.

## Which browsers can flash over USB?

Chrome, Edge and a current Firefox (Web Serial), over HTTPS or localhost – including inside the Home Assistant window. On an Android phone, Chrome over HTTPS (WebUSB, [Flashing from the phone](phone-flash.html)). Safari cannot: download the firmware file (tab **Firmware**) and flash it with another tool.

## The browser does not list my board

- Use a USB **data** cable – many cables only charge.
- Windows: boards with a CH340 or CP210x chip need the driver of the chip maker.
- ESP32 without auto-reset: hold *BOOT*, press *RESET*, release *BOOT*, then flash.
- Pico: hold *BOOTSEL* while plugging it in.
- Another program (Arduino IDE serial monitor, another tab) may hold the port.

## My sensor shows “unavailable”

The sensor did not answer three times in a row. Check wiring and pull-up (DS18B20: 4.7 kΩ from DATA to 3.3 V), the pin in the pin table and – for I2C – the address (an I2C scanner sketch helps). As soon as it answers again, the value comes back by itself.

## The device is offline after a flash

Wait 30 s ([OTA window](block-ota.html)). If it still does not appear: open **Log → Device live**, or connect USB and look at the serial output (115200 baud). Wrong WiFi data? Switch on *Set up WiFi via USB* or the *WiFi emergency hotspot* ([network](block-network.html)).

## Is it safe to flash devices that switch real loads?

Mark them as **protected**: flashing then needs the device name typed in the app, and Home Assistant offers no *Install*. During OTA and in safe mode all outputs of the pin table go to their idle level. A flash still restarts the board – plan updates when a restart is safe. Outputs that must not switch on during boot need a resistor to their idle level (the firmware controls the pins only after `node.begin()`).

## How much disk space does it need?

Only the toolchain parts your boards use are downloaded (e.g. classic ESP32: about 1.7 GB instead of 7 GB). They are excluded from Home Assistant backups and downloaded again when needed.

To free space for one device: device → **⋯** → **Clear build files …**. Only the build files go; the next build compiles everything again and takes longer. Saved firmware versions stay, so going back still works. Not possible while the device is being built or flashed.

## Can I rename a device? {#rename}

Yes, the name shown in Sketchyard: device → **⋯** → **Rename …** (in the YAML: `friendly_name: Pump cellar`). An empty name shows the device name again. The device name itself (`name`) stays: MQTT topics, network name, Home Assistant entries and saved firmware depend on it. So nothing changes in Home Assistant, and no new build is needed.

## On Windows the ESP8266 build stops ("stdlib.h: No such file") {#windows-path}

Windows limits paths to 260 characters (MAX_PATH). The ESP8266 toolchain creates very deep folders; if the data folder is already deep (e.g. in the user profile), the compiler no longer finds its own files. Put the data folder on a short path, e.g. `C:\sy`, with the environment variable `SKETCHYARD_DATA` and restart Sketchyard. Docker and the Home Assistant app are not affected.

## How do I move a device to a newer core version? {#core-update}

Each device keeps its core version until you change it – Sketchyard never switches on its own. Under device → Definition → Board you see “newer version available”; “Change core version …” lets you pick the version. Sketchyard first builds once with it (trial build). Only if that works is the device switched; nothing is flashed until you flash. As long as the old version is installed, “Use old version … again” takes the device back. Versions with a known problem (e.g. W5500 from Pico core 6.x on – only devices with W5500 Ethernet are affected) show the reason and can only be picked on purpose.

## How does a device get the new device library? {#library-update}

A new app version often brings a new version of the device library. Nothing changes on your devices until you install them again. If the new version has changes for a device, its card shows **New device library** with the old and new version and what is new. If the changes do not concern the device, there is no notice. The comparison uses the library running on the device (reported through the block *status*, otherwise taken from the last flashed firmware).

*Update* → **Take the new device library** (ticked) → *Install*. Sketchyard builds with it first. Only if that works is the new version set for the device and flashed. Without the tick the device stays on its version.

## Can I update several devices at once? {#update-all}

Dashboard → **Update all …**: pick the devices, Sketchyard builds all of them first. If one build fails, nothing is flashed. Then the devices are flashed over the network one after the other, never at the same time; offline devices are skipped. With *First one device, then the rest* (on by default) the first device must come back after the flash (reporting, not in safe mode) before the others follow; you can choose which device goes first. With *Take the new device library*, devices with that notice also get the new library. While the run is active its devices cannot be flashed one by one (cancel first); single flashes of other devices wait until it has ended. Never listed: protected devices, devices without OTA (USB only), boards with HTTP OTA (Arduino Mega & Co.) and LoRa devices and gateways – update those one by one.

## How do I pass a project to someone else? {#package}

*Projects → Project package*: choose the project, tick the devices, *Check*, then *Download package*. The package contains the project folder, the device files, a lock file (core, board, libraries per device), the devices' own libraries and, if wanted, the finished firmware. **Never included:** secret values, Wi-Fi data and LoRa keys. A password written in plain text in a device file becomes a `!secret` placeholder. Then every file is searched for all secret values – also as hex, `0x` list, separated by `:` or base64 (e.g. in "Basic …"): a hit in a project file stops the export and names the file and the secret. Firmware with built-in access data (e.g. Wi-Fi devices) stays out and is built again by the receiver. On **import** Sketchyard first shows a preview and asks for missing secrets. A device with the same name – even if only upper/lower case differs – is never overwritten silently: skip, replace or import under another name. A package never replaces protected devices, nor a project with protected devices. If you replace a project, Sketchyard deletes files that exist only here only after you confirm; `.git` and `build` stay. Secrets that already exist here are never changed by a package. Afterwards Sketchyard does one trial build per device, which installs core and libraries. A package never contains the history (`.git`), and a package with a `.git` folder is rejected.

## Can I go back to an earlier state of my code? {#history}

Yes – **History** in the editor header. Every project has its own local history (Git inside the project folder, no Git installation needed, nothing is ever sent anywhere). An entry is made automatically after every successful flash (“Flashed to pump (1.4)”, always the state the firmware was built from, even if you edited afterwards) and by hand with **Remember state** (optional note). For each entry you see the changed files and the difference per file; a marker shows which state is on which device. **Back to this state** sets the project files back; the current state is remembered first, so you can always return.

**Never in the history:** build folders, `secrets.yaml`, files such as `arduino_secrets.h` or `wifi_credentials.h`, `.env`, key files and the generated `sketchyard_config.h` – this list is fixed, a `.gitignore` does not change it. Before every entry all files and the note are searched for your secret values (as for the project package): a hit stops the entry, names the file and the secret, and nothing is written. Files over 10 MB are left out and listed. If a project already has its own `.git` (e.g. a cloned repository), Sketchyard only shows its history and never writes to it. The backup contains the history; restoring a project from an older backup without history keeps the history here. From the history in a backup, only the stored states are taken over – never hooks or the Git configuration (Sketchyard writes its own). If you restore a project with its own Git repository this way, its remote and branch settings are gone afterwards – this is intentional for security; set them again with Git. If the history in a backup is unusable, the preview says so and it is not taken over; a damaged history here is repaired when you open it. If the pointer to the latest entry is lost (e.g. a power cut while writing), Sketchyard continues from the last readable entry instead of silently starting a new history; if older entries are missing, the history says so. Before *Back to this state*, Sketchyard checks every file name in the entry (also names Windows cannot store and names that differ only in upper/lower case) – if one is invalid, nothing is changed.

## Which boards?

ESP32 (classic, C3, S3 …), ESP8266, Raspberry Pi Pico W / Pico 2 W and RP2040/RP2350 boards with W5500 Ethernet get all blocks. An Arduino Mega with Ethernet shield gets entities ([how](migrate-arduinoha.html#mega)). Any other board arduino-cli supports can be built and flashed over USB.

## Where do I report a bug or ask a question?

[GitHub issues](https://github.com/SkaFUU/sketchyard/issues). Security problems please privately: [security advisory](https://github.com/SkaFUU/sketchyard/security/advisories/new).

## Which license? Does the AGPL apply to my firmware? {#license}

The app (server and web interface) is licensed under the [GNU AGPL-3.0](https://github.com/SkaFUU/sketchyard/blob/main/LICENSE), the device library under [MIT](https://github.com/SkaFUU/sketchyard/blob/main/device-lib/Sketchyard/LICENSE). Your sketch only uses the device library, so **your firmware stays yours**: keep it private, publish it under any license or sell devices with it. The AGPL only matters if you change the app itself and run it for other people – then you have to offer them your changed source. From 0.8.0 one additional term applies to the app (AGPL section 7(b)): the attribution *Sketchyard by MT-Automation (Michael Thallmayer)* stays in its info area, also in modified versions ([NOTICE](https://github.com/SkaFUU/sketchyard/blob/main/NOTICE)). Versions up to 0.6.1 were released under MIT.