# Third-party components

The Sketchyard app is licensed under the GNU AGPL-3.0 (see [LICENSE](LICENSE)), the device library
`device-lib/Sketchyard` under MIT (see [its LICENSE](device-lib/Sketchyard/LICENSE)). The web interface
bundles these components; their license texts ship with the app under `licenses/`
([web/public/licenses](web/public/licenses)). All of them (Apache-2.0, MIT, Zlib, BSD) may be combined
with AGPL-3.0 code; their notices are kept (checked 2026-12-04; web-serial-polyfill added 2026-12-07).

| Component | Used for | License |
|---|---|---|
| [esptool-js](https://github.com/espressif/esptool-js) 0.7.1 (Espressif) | Flashing ESP32/ESP8266 over USB in the browser (Web Serial; on the phone via WebUSB with its CH340 driver) | Apache-2.0 |
| [web-serial-polyfill](https://github.com/google/web-serial-polyfill) 1.0.15 (Google) | Serial port over WebUSB on the phone (USB-CDC boards: ESP32-C3/S3/C6, Pico) | Apache-2.0 |
| [pako](https://github.com/nodeca/pako) 2.x (dependency of esptool-js) | Compression while flashing | MIT and Zlib |
| [atob-lite](https://github.com/hughsk/atob-lite) (dependency of esptool-js) | Base64 | MIT |
| [Monaco Editor](https://github.com/microsoft/monaco-editor) 0.58 | Code editor | MIT (its bundled third-party notices: `monaco-editor-third-party-notices.txt`) |
| [Svelte](https://svelte.dev) 5 | User interface | MIT |

Server (Node.js) dependencies. They are installed by npm from `package-lock.json` when the app is
built (Home Assistant image) or with `npm install`; each package keeps its license file in its
`node_modules` folder.

| Package | Used for | License |
|---|---|---|
| [fastify](https://fastify.dev) 5, [@fastify/static](https://github.com/fastify/fastify-static), [@fastify/multipart](https://github.com/fastify/fastify-multipart) | Web server, API, uploads | MIT |
| [mqtt](https://github.com/mqttjs/MQTT.js) 5 | MQTT (Home Assistant, devices) | MIT |
| [multicast-dns](https://github.com/mafintosh/multicast-dns) 7 | Finding devices in the network (mDNS) | MIT |
| [yaml](https://github.com/eemeli/yaml) 2 | Device files, secrets.yaml | ISC |
| [isomorphic-git](https://isomorphic-git.org) 1 | Libraries from Git, project history | MIT |
| [adm-zip](https://github.com/cthackers/adm-zip) 0.6 | Library ZIPs, backups | MIT |

Together with their own dependencies these are 158 packages (checked 2026-12-04): MIT 135, ISC 8,
BlueOak-1.0.0 6, BSD-3-Clause 4, Apache-2.0 2, 0BSD 1, MIT AND BSD-3-Clause 1, MIT AND Zlib 1 –
all permissive and compatible with AGPL-3.0.

The AI interface (MCP) uses a bundle built when the app is built (`tools/bundle-mcp.mjs`, file
`server/dist/vendor/mcp.mjs`, not checked in). It contains the following packages (exact versions
from `package-lock.json`); their license texts ship next to it in `server/dist/vendor/mcp.licenses.txt`
(checked 2026-12-06):

| Package | Used for | License |
|---|---|---|
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) 1.32.2 | AI interface (MCP server, Streamable HTTP) | MIT |
| [zod](https://zod.dev) 4.6.7 | Input checks of the MCP tools | MIT |
| ajv 8.20.0, ajv-formats 3.0.1, fast-deep-equal 3.1.3, json-schema-traverse 1.0.0, content-type 1.0.5, hono 4.13.23, @hono/node-server 2.1.11 (dependencies of the SDK) | JSON schema checks, HTTP helpers | MIT |
| zod-to-json-schema 3.25.2 (dependency of the SDK) | Tool descriptions | ISC |

Programs that are called, not linked:

| Program | Used for | License |
|---|---|---|
| [arduino-cli](https://github.com/arduino/arduino-cli) | Building, USB flashing on the server computer | GPL-3.0 |

Arduino libraries for the sensors of the pin table. They are not part of Sketchyard; arduino-cli
downloads them from the Arduino library registry in exactly this version when a device uses the
sensor, and they end up in that device's firmware (license notices: in each library's folder).
They are linked with the device library (MIT) and your sketch, never with the app. Checked 2026-12-03:

| Library (version) | Used for | License |
|---|---|---|
| [OneWire](https://github.com/PaulStoffregen/OneWire) 2.3.8 | DS18B20 (1-Wire bus) | MIT-style (permission notice in OneWire.cpp) |
| [DallasTemperature](https://github.com/milesburton/Arduino-Temperature-Control-Library) 4.0.6 | DS18B20 | MIT |
| [DHT sensor library](https://github.com/adafruit/DHT-sensor-library) 1.4.7 (Adafruit) | DHT22 | MIT |
| [Adafruit Unified Sensor](https://github.com/adafruit/Adafruit_Sensor) 1.1.15 | DHT22, BME280, BMP280 (dependency) | Apache-2.0 |
| [Adafruit BME280 Library](https://github.com/adafruit/Adafruit_BME280_Library) 2.3.0 | BME280 | BSD-3-Clause |
| [Adafruit BMP280 Library](https://github.com/adafruit/Adafruit_BMP280_Library) 3.0.0 | BMP280 | MIT |
| [Adafruit SHT31 Library](https://github.com/adafruit/Adafruit_SHT31) 2.2.2 | SHT30/31/35 | BSD |
| [Adafruit BusIO](https://github.com/adafruit/Adafruit_BusIO) 1.17.4 | I2C sensors, displays (dependency) | MIT |
| [Adafruit GFX Library](https://github.com/adafruit/Adafruit-GFX-Library) 2.0.0 | Displays (dependency) | BSD |
| [Adafruit SSD1306](https://github.com/adafruit/Adafruit_SSD1306) 2.5.18 | OLED SSD1306 (I2C) | BSD |
| [Adafruit ST7735 and ST7789 Library](https://github.com/adafruit/Adafruit-ST7735-Library) 1.12.0 | TFT ST7735 (SPI) | MIT (license text in README.txt) |
| [RadioLib](https://github.com/jgromes/RadioLib) 8.0.0 (Jan Gromeš) | LoRa radio SX1262 (block `lora`, ESP32) | MIT |

The GPS parser of the pin table (`device-lib/Sketchyard/src/sy/nmea.h`) is Sketchyard's own code
(MIT). TinyGPS++ (LGPL) is not used. Displays and GPS added 2026-12-04; licenses checked the same day.
RadioLib added 2026-12-05 (license file checked); the LoRa encryption, counters and duty-cycle guard
(`device-lib/Sketchyard/src/sy/lora*.h`) are Sketchyard's own code (MIT).

Board pictures (`server/src/pins/*.json`, from 0.8.2): Sketchyard draws them itself from its pin
files. The side and order of the header pins were cross-checked against
[Wokwi](https://wokwi.com) data – [wokwi-elements](https://github.com/wokwi/wokwi-elements) (MIT) and
the board definitions in [wokwi-boards](https://github.com/wokwi/wokwi-boards) (no license stated).
Only these facts were compared; no Wokwi file, drawing or data was copied. The picture's source line
says how each board was checked (real board, Wokwi cross-check or manufacturer documents only).

The STK500 (AVR) and UF2/1200-baud (RP2040/RP2350) flashing code in `web/src/lib/usb/` is
Sketchyard's own code (AGPL-3.0, part of the app).
