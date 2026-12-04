# Documentation

Sketchyard is a Home Assistant app for **your own Arduino C++** on ESP32, ESP8266 and Raspberry Pi Pico. You write the sketch, Sketchyard builds it, flashes it over the air and a small device library connects it to Home Assistant.

<div class="grid">
<a class="card link" href="getting-started.html"><h3>Getting started</h3><p>From installing the app to a temperature sensor in Home Assistant – step by step.</p></a>
<a class="card link" href="your-code.html"><h3>Your code</h3><p>How a Sketchyard sketch is built, what <code>node</code> does and what never to do in <code>loop()</code>.</p></a>
<a class="card link" href="components.html"><h3>Pin table</h3><p>Relays, buttons, PWM, analog inputs, pulse counters and sensors – without writing the code for them.</p></a>
<a class="card link" href="block-network.html"><h3>Blocks</h3><p>Network, OTA, status, logs, Home Assistant and time – switch on what a device needs.</p></a>
<a class="card link" href="ha-entities.html"><h3>Home Assistant entities</h3><p>Sensors, switches, numbers, lights, covers, climate … straight from your sketch.</p></a>
<a class="card link" href="faq.html"><h3>FAQ</h3><p>ESPHome, MQTT, browsers, safety, disk space.</p></a>
</div>

## How the pieces fit together

| Piece | What it is | Where |
|---|---|---|
| **Device** | One board: name, board type, network address, settings | *Overview → + Device* |
| **Project** | The code: a normal Arduino sketch folder (`.ino`, `src/…`) | *Projects*, the editor |
| **Pin table** | Inputs, outputs and sensors of the device as rows | device panel → tab **I/O** |
| **Blocks** | Ready-made functions of the device library | device panel → tab **Blocks** |
| **Secrets** | Passwords (WiFi, OTA, MQTT), never shown in logs | *Settings → Secrets* |

Several devices can share one project – e.g. three identical shutter controllers. Each device keeps its own pin table, blocks and pinned versions of the board package and libraries.

## Not covered here

Sketchyard builds with the official [arduino-cli](https://arduino.github.io/arduino-cli/). Everything about C++, Arduino functions (`digitalRead`, `millis` …) and third-party libraries is in the [Arduino language reference](https://docs.arduino.cc/language-reference/) and the documentation of each library.
