# Dein Code

Ein Sketchyard-Projekt ist ein normaler Arduino-Sketch-Ordner. Du kannst ihn in der Arduino-IDE oder in PlatformIO öffnen, und jeder Sketch kann ein Sketchyard-Projekt werden. Sketchyard bringt eine Geräte-Bibliothek (`Sketchyard.h`) und zwei erzeugte Dateien dazu.

## Der kleinste Sketch

```ino
#include "sketchyard_config.h"  // generated at every build: blocks, credentials, version, pin table
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();  // network, OTA window, safe mode, Home Assistant – then your own code
}

void loop() {
  node.loop();   // network, OTA, status, watchdog, inputs of the pin table – takes a few ms
}
```

`node.begin()` kommt in `setup()` zuerst, `node.loop()` in `loop()` zuerst. Alles andere gehört dir.

## Die zwei erzeugten Dateien

| Datei | Inhalt | Wann |
|---|---|---|
| `sketchyard_config.h` | `#define`s der Bausteine (`SY_*`), WLAN- und Broker-Zugang aus den Secrets, `FW_VERSION`, deine [Parameter](#parameters) | bei jedem Bauen |
| `sketchyard_io.h` | Konstanten und `io.NAME`-Objekte der [Pin-Tabelle](components.html) | bei jedem Bauen, eingebunden von `sketchyard_config.h` |

Sie entstehen im Build-Ordner, nicht in deinem Projekt, und enthalten deine Secrets – nie in den Code kopieren. Außerhalb von Sketchyard (z. B. in der Arduino-IDE) setzt du die paar `#define`s selbst vor `#include <Sketchyard.h>` – das Bibliotheks-Beispiel *Basic* zeigt, wie.

## Regel Nummer eins: in `loop()` nie warten

`loop()` läuft immer wieder, meist alle paar Millisekunden. Netzwerk, OTA, Home Assistant und der Watchdog funktionieren nur, solange das so ist. Also:

- kein `delay()` über ein paar Millisekunden, keine `while`-Schleifen, die auf etwas warten
- Zeiten mit `millis()` – oder den [SPS-Bausteinen](plc.html) `plc::TON`, `plc::TOF`, `plc::TP`
- lange Arbeit in kleinen Schritten (Zustandsautomat / Schrittkette)

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
const uint8_t LED = 2;

void setup() {
  node.begin();
  pinMode(LED, OUTPUT);
}

void loop() {
  node.loop();
  static uint32_t last = 0;
  static bool on = false;
  if (millis() - last >= 1000) {  // every second, without blocking
    last = millis();
    on = !on;
    digitalWrite(LED, on);
  }
}
```

Hängt der Code länger als die Watchdog-Zeit (Standard 8 s), startet das Board neu. Nach 3 Fehlstarts hintereinander bleibt es im **Safe-Mode**: Dein Code läuft nicht, Netzwerk, Status und OTA schon – so kannst du eine Korrektur flashen. Siehe [ota](block-ota.html).

## Module

Die Vorlage legt die eigentliche Arbeit in Module unter `src/` – eine Klasse je Funktionseinheit, wie ein Funktionsbaustein in einer SPS: `begin()` einmal, `update()` in jedem Durchlauf. **+ Modul** über dem Dateibaum legt das `.h`/`.cpp`-Paar an und zeigt die Änderung an der `.ino`, bevor sie geschrieben wird.

Module nutzen den Node mit `extern Sketchyard node;` und binden `"../sketchyard_config.h"` ein (das `src/config.h` der Vorlage macht das schon).

## Parameter {#parameters}

Werte, die je Gerät anders sind (Sollwerte, Zeiten, Pins eines selbst geschriebenen Moduls), kommen in Geräte-Panel → Reiter **Parameter**. Sie werden zu `#define`s in `sketchyard_config.h`; in `src/config.h` bekommt jeder einen Standardwert:

```cpp
#ifndef PUMP_RUN_S
#define PUMP_RUN_S 120
#endif
```

So dient ein Projekt mehreren Geräten mit verschiedenen Werten. Werte aus Home Assistant zur Laufzeit sind dagegen [Entitäten](ha-entities.html) (`HaNumber`, `HaSelect` …).

## Der Node

| Aufruf | Was er macht |
|---|---|
| `node.begin()` / `node.loop()` | siehe oben |
| `node.log(SyLevel::Info, "Pump %s", on ? "on" : "off")` | Meldung im printf-Format an Serial und – mit dem Baustein [logs](block-logs.html) – an die App. Stufen `Debug`, `Info`, `Warn`, `Error` |
| `SY_MARK("filling")` | merkt sich, wo der Code gerade ist; nach einem Watchdog-Reset zeigt der Status das als letzte Stelle |
| `node.feed()` | füttert den Watchdog, wenn etwas einmal länger dauert (z. B. langsame Sensor-Initialisierung in `setup()`) |
| `node.online()`, `node.ip()` | Netzwerk da? IP-Adresse |
| `node.safeMode()`, `node.resetReason()` | für eigene Diagnose |
| `node.restart()` | sauberer Neustart (zählt nicht als Fehlstart) |
| `node.time()`, `node.timeValid()`, `node.sun()` | mit dem Baustein [time](block-time.html) |
| `node.haDevice()` | das Home-Assistant-Gerät (Name, Bereich, Modell …) – Baustein [ha](block-ha.html) |

### Eigenes MQTT

Mit den Bausteinen *status*, *logs* oder *ha* ist das Gerät ohnehin mit dem Broker verbunden. Du kannst die Verbindung mitnutzen:

| Aufruf | Was er macht |
|---|---|
| `node.subscribe("plc/setpoint")` | Topic abonnieren (fester Text; bleibt nach Neuverbindung; bis zu 12) |
| `node.onMessage([](const char* topic, const char* payload) { … })` | Nachrichten dieser Topics |
| `node.publishTo("my/topic", "42", retain)` | auf ein beliebiges Topic senden |
| `node.publish("value", "42")` | unter `sketchyard/<gerät>/dev/value` senden |
| `node.onCommand([](const char* cmd) { … })` | eigene Befehle auf `sketchyard/<gerät>/dev/cmd` |
| `node.onConnected([]() { … })` | nach jedem (Neu-)Verbinden mit dem Broker |
| `node.mqttConnected()` | Broker erreichbar? |

**Broker weg:** Dein Sketch läuft weiter, das Gerät versucht es von selbst wieder (zuerst nach 2 s, später alle 60 s). Beim ESP32 (Geräte-Bibliothek ab 1.1.0) hält `loop()` dabei nicht an. Bei ESP8266, Pico und ESP32-Geräten mit *Tiefschlaf* kann jeder Versuch `loop()` einige Sekunden aufhalten – Schutzlogik (Endlagen, Pumpenschutz) gehört dort zusätzlich in `node.onMqttWait([]() { … })`; das läuft, während das Gerät auf die Antwort des Brokers wartet. Den TCP-Aufbau selbst kann dort nichts unterbrechen.

## Bibliotheken

Geräte-Panel → Reiter **Bibliotheken**: Bibliotheken aus dem Arduino-Bibliotheksverwalter, als ZIP-Datei oder aus einem Git-Repository, jede in fester Version. Was das Board-Paket mitbringt (WiFi, Ethernet, Wire, SPI …), ist immer da. Sensoren der Pin-Tabelle tragen ihre Bibliotheken selbst ein.

**Updates:** Eine Bibliothek bleibt auf ihrer Version, bis du sie änderst. **Nach Updates suchen** (unter der Liste) schaut im Arduino-Index nach und markiert neuere Versionen; **Aktualisieren** trägt die neue Version ein, sie wirkt mit dem nächsten Build. Ohne Netz prüft die App gegen den lokalen Index.

**Ohne Netz:** Wurde ein Gerät einmal gebaut, brauchen die nächsten Builds kein Netz – die Bibliotheken bleiben im Datenordner. Eine Version, die noch nie geladen wurde, lässt sich offline nicht bauen; der Build bricht dann mit „Bibliothek … nicht geladen“ ab: einmal mit Netz bauen oder zur vorher genutzten Version zurück.

**Bibliothek oder Modul?** Eine Bibliothek ist reiner Code für deinen eigenen Sketch. Ein [Modul](own-modules.html) ist ein Baustein der Pin-Tabelle (Zeilen, Vorlage, eigene Bibliotheken in fester Version) – nimm es, wenn das Teil ohne Code in der Pin-Tabelle und in Home Assistant erscheinen soll.

## Ohne die Bausteine

Die Geräte-Bibliothek geht auch ohne die Bausteine – z. B. auf einem Board ohne Netzwerk-Unterstützung von Sketchyard oder mit eigenem Netzwerk-Code. Dann für die Pin-Tabelle `io.begin()` in `setup()` und `io.loop()` am Anfang von `loop()` aufrufen. Die [SPS-Bausteine](plc.html) laufen auf jedem Board. Ein Arduino Mega mit Ethernet-Shield bekommt Home-Assistant-Entitäten mit `SketchyardHA.h`. AVR (Uno, Nano, Mega): nur Home Assistant (`SketchyardHA.h`) und SPS-Bausteine (`SketchyardPLC.h`); Pin-Tabelle (`io`), SyKeep und Module nicht – siehe [Umstieg von ArduinoHA](migrate-arduinoha.html#mega).
