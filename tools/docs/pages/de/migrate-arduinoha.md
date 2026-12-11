# Umstieg von ArduinoHA

Der Baustein [ha](block-ha.html) ersetzt [ArduinoHA](https://github.com/dawidchyrzynski/arduino-home-assistant) (home-assistant-integration). Er ist eigener Code unter MIT – aus ArduinoHA (AGPL-3.0) ist nichts übernommen. Die Namen sind bewusst ähnlich, damit der Umstieg meist aus Suchen und Ersetzen besteht.

## Entitäten in Home Assistant behalten

Home Assistant erkennt eine Entität an ihrer `unique_id`. Bleibt sie gleich, behält Home Assistant die Entität mit Namen, Bereich, Automationen und Verlauf. Dafür müssen drei Dinge passen:

1. **Kennung des Geräts:** das, was bei ArduinoHA in `HADevice device("…")` bzw. `device.setUniqueId(…)` stand → Geräte-Panel → Reiter **Bausteine** → *Home Assistant* → *Kennung des HA-Geräts* (oder `sketchyard: ha: { device_id: … }` in der Gerätedatei).
2. **Schlüssel der Entitäten:** der Text im Konstruktor, z. B. `HASensor temp("outdoor")` → `HaSensor temp("outdoor")`.
3. **Form der unique_id:** ArduinoHA nimmt standardmäßig **nur den Schlüssel** (`outdoor`), mit `device.enableExtendedUniqueIds()` dagegen `geraet_outdoor`. Sketchyard nimmt standardmäßig die lange Form. Hatte das alte Gerät **kein** `enableExtendedUniqueIds()`, in `setup()` ergänzen:

   ```cpp
   node.haDevice().setExtendedUniqueIds(false);
   ```

Discovery-Topic (`homeassistant/<typ>/<kennung>/<schlüssel>/config`) und unique_id sind dann genau wie vorher, die alten Discovery-Nachrichten werden überschrieben, nicht verdoppelt. Zustände und Befehle laufen danach über `sketchyard/<gerät>/ha/…` statt `aha/…` – Home Assistant folgt dem automatisch.

## Gegenüberstellung

| ArduinoHA | Sketchyard (`#include <Sketchyard.h>`, Baustein `ha`) |
|---|---|
| `#include <ArduinoHA.h>` | entfällt (Baustein `ha` im Reiter Bausteine) |
| `HADevice device(mac, 6)` / `device.setName(…)` | `node.haDevice().setName(…)`; Name und Version kommen sonst aus der Gerätedefinition |
| `HAMqtt mqtt(client, device)` / `mqtt.begin(ip, user, pw)` | entfällt – Broker aus *Einstellungen → MQTT für Geräte* |
| `mqtt.loop()` | `node.loop()` |
| `device.enableSharedAvailability()` / `enableLastWill()` | immer an (Last Will des Geräts) |
| `device.enableExtendedUniqueIds()` | Standard; ohne: `node.haDevice().setExtendedUniqueIds(false)` |
| `HASensor s("x")` + `setValue("text")` | `HaSensor s("x")` + `setValue("text")` |
| `HASensorNumber s("x", HASensorNumber::PrecisionP1)` + `setValue(21.5)` | `HaSensor s("x")`, `s.setPrecision(1)`, `s.setValue(21.5)` |
| `HABinarySensor`, `HASwitch`, `HAButton`, `HALock`, `HAScene` | `HaBinarySensor`, `HaSwitch`, `HaButton`, `HaLock`, `HaScene` |
| `HANumber n("x", HANumber::PrecisionP1)`, Callback `(HANumeric number, HANumber* sender)` | `HaNumber n("x")`, `n.setPrecision(1)`, Callback `(float value, HaNumber* sender)` |
| `HASelect`, `setOptions("a;b;c")`, Callback `(int8_t index, HASelect*)` | `HaSelect`, gleich |
| `HALight l("x", HALight::BrightnessFeature \| HALight::RGBFeature)` | `HaLight l("x", HaLight::Brightness \| HaLight::Rgb)` |
| `HACover c("x", HACover::PositionFeature)` | `HaCover c("x", true)` |
| `HAFan f("x", HAFan::SpeedsFeature)` | `HaFan f("x", HaFan::Speed)` |
| `HAHVAC h("x", …)` mit Enum-Betriebsarten | `HaClimate h("x")`, Betriebsarten als Text: `setModes("off;heat;auto")`, `setMode("heat")` |
| `HADeviceTrigger t(HADeviceTrigger::ButtonShortPressType, "btn1")` | `HaDeviceTrigger t("btn1_short", "button_short_press", "btn1")` |
| `HATagScanner` + `tagScanned(id)` | `HaTagScanner` + `tag(id)` |
| – | `HaText` (Texteingabe), `HaEvent` (Ereignis-Entität), `HaButtonEvent` (Tasterereignisse) |
| `setName`, `setIcon`, `setDeviceClass`, `setUnitOfMeasurement`, `setStateClass`, `setExpireAfter`, `setForceUpdate`, `setRetain`, `setOptimistic`, `setCurrentState`/`setCurrentValue`, `setState(x, force)` | gleich |
| `setObjectId("x")` | gleich (wird zu `default_entity_id`) |
| `setJsonAttributes(…)` (nur manche Arten) | `setJsonAttributes(…)` bei allen |
| `setAvailability(bool)` | gleich (je Entität, zusätzlich zum Gerät) |
| – | `setEntityCategory(HaEntity::Diagnostic/Config)`, `setEnabledByDefault(false)`, `setForceInterval(s)`, `setRestore(true)`, `setDevice(unterGeraet)` |
| `mqtt.subscribe("plc/…")` + `mqtt.onMessage(f)` | `node.subscribe("plc/…")` + `node.onMessage(f)` – `f(const char* topic, const char* payload)`, bleibt nach Neuverbindung abonniert |
| `mqtt.publish("topic", "wert", retain)` | `node.publishTo("topic", "wert", retain)` |
| `mqtt.onConnected(f)` | `node.onConnected(f)` (nach jedem Verbinden, nach der Discovery) |
| `mqtt.isConnected()` | `node.mqttConnected()` |
| feste MAC `Ethernet.begin(mac)` | Reiter **Parameter**: `SY_ETH_MAC` = `"02:00:00:00:00:01"` (DHCP-Reservierung bleibt) |

## Unterschiede, die man kennen sollte

- **Callbacks:** Wie bei ArduinoHA darf der Callback den neuen Zustand selbst melden (`sender->setState(x)`). Tut er das nicht, übernimmt Sketchyard den Befehlswert.
- **Zeitpunkt:** Discovery und Befehle starten erst nach `node.begin()` (nach dem OTA-Fenster) und nie im Safe-Mode.
- **Werte nach Neustart:** `setRestore(true)` holt den zuletzt gemeldeten Wert vom Broker und ruft damit den Callback auf. `setCurrentState(x)` davor ist nur der **Startwert**; ein echtes `setState(x)` gewinnt immer. `setRestore` nicht für Werte verwenden, die das Gerät selbst kennt (z. B. aus einer Wärmepumpe gelesene Parameter) – sonst schreibt der Callback einen alten Broker-Wert zurück.
- **Senden nur bei Änderung,** wie ArduinoHA; `setForceInterval(300)` sendet zusätzlich alle 5 Minuten.

## Beispiel

Vorher (ArduinoHA):

```cpp
#include <Ethernet.h>
#include <ArduinoHA.h>
byte mac[] = {…};
EthernetClient client;
HADevice device("heatpump");
HAMqtt mqtt(client, device);
HASensorNumber outdoor("outdoor", HASensorNumber::PrecisionP1);
HANumber setpoint("setpoint_hc1", HANumber::PrecisionP1);

void setup() {
  Ethernet.begin(mac);
  device.setName("Heat pump");
  outdoor.setName("Outdoor temperature");
  outdoor.setUnitOfMeasurement("°C");
  setpoint.setName("Setpoint HC1");
  setpoint.onCommand([](HANumeric n, HANumber* s) { writeSetpoint(n.toFloat()); s->setState(n); });
  mqtt.begin(BROKER, USER, PASS);
}
void loop() {
  Ethernet.maintain();
  mqtt.loop();
  outdoor.setValue(readOutdoor());
}
```

Nachher (Sketchyard, Bausteine network/ota/status/logs/ha, *Kennung des HA-Geräts* = `heatpump`):

```cpp
#include "sketchyard_config.h"
#include <Sketchyard.h>
Sketchyard node;
HaSensor outdoor("outdoor");
HaNumber setpoint("setpoint_hc1");

void setup() {
  node.begin();
  node.haDevice().setExtendedUniqueIds(false);  // old IDs without the device identifier
  outdoor.setName("Outdoor temperature");
  outdoor.setUnit("°C");
  outdoor.setPrecision(1);
  setpoint.setName("Setpoint HC1");
  setpoint.setPrecision(1);
  setpoint.onCommand([](float v, HaNumber*) { writeSetpoint(v); });  // value is reported afterwards
}
void loop() {
  node.loop();
  outdoor.setValue(readOutdoor());
}
```

## Ohne die übrigen Bausteine (Arduino Mega + Ethernet) {#mega}

Boards ohne Netzwerk-Unterstützung von Sketchyard nutzen `SketchyardHA.h` allein: Entitäten wie oben, eigener Ethernet-Code, Flashen per USB.

```cpp
#include <Ethernet.h>
#include <SketchyardHA.h>
byte mac[] = {0x02, 0x00, 0x00, 0x00, 0x00, 0x01};
EthernetClient eth;
SketchyardHA ha(eth, "garden", "Garden");
HaCover roof("roof", true);
void setup() { Ethernet.begin(mac); roof.setName("Roof"); ha.begin(IPAddress(192, 0, 2, 10), "user", "password"); }
void loop()  { Ethernet.maintain(); ha.loop(); }
```

Etwa 32 KB Flash und 2,8 KB RAM (von 8 KB) auf dem Mega mit 15 Entitäten. Das Beispiel *Mega + Ethernet-Shield* (*+ Gerät → Erweitert: Projekt, Vorlage, Schutz → Aus Beispiel*) ist vollständig.
