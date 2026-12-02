# Third-party components

Sketchyard itself is MIT licensed (see [LICENSE](LICENSE)). The web interface bundles these
components; their license texts ship with the app under `licenses/`
([web/public/licenses](web/public/licenses)).

| Component | Used for | License |
|---|---|---|
| [esptool-js](https://github.com/espressif/esptool-js) 0.7.1 (Espressif) | Flashing ESP32/ESP8266 over USB in the browser (Web Serial) | Apache-2.0 |
| [pako](https://github.com/nodeca/pako) 2.x (dependency of esptool-js) | Compression while flashing | MIT and Zlib |
| [atob-lite](https://github.com/hughsk/atob-lite) (dependency of esptool-js) | Base64 | MIT |
| [Monaco Editor](https://github.com/microsoft/monaco-editor) | Code editor | MIT |
| [Svelte](https://svelte.dev) | User interface | MIT |

Programs that are called, not linked:

| Program | Used for | License |
|---|---|---|
| [arduino-cli](https://github.com/arduino/arduino-cli) | Building, USB flashing on the server computer | GPL-3.0 |

The STK500 (AVR) and UF2/1200-baud (RP2040/RP2350) flashing code in `web/src/lib/usb/` is
Sketchyard's own code (MIT).
