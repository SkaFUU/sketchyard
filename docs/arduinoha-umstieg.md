# Von ArduinoHA umsteigen

Der Baustein `ha` der Geräte-Bibliothek Sketchyard ersetzt
[ArduinoHA](https://github.com/dawidchyrzynski/arduino-home-assistant) (home-assistant-integration).
Er ist eigener Code unter MIT (ArduinoHA steht unter AGPL-3.0, daraus ist nichts übernommen). Die
Begriffe sind ähnlich gewählt, damit der Umstieg meist aus Suchen und Ersetzen besteht.

**Das Wichtigste beim Umzug eines laufenden Geräts:** Home Assistant erkennt eine Entität an ihrer
`unique_id`. Bleibt sie gleich, behält HA die Entität mit Namen, Raum, Automationen und Verlauf.
Dafür müssen drei Dinge passen:

1. **Kennung des Geräts:** das, was bei ArduinoHA in `HADevice device("…")` bzw. `device.setUniqueId(…)`
   steht → im Reiter *Bausteine* bei *Home Assistant* unter *Kennung des HA-Geräts* eintragen
   (oder `sketchyard: ha: { device_id: … }` in der Gerätedefinition).
2. **Schlüssel der Entitäten:** der Text im Konstruktor, z. B. `HASensor temp("aussen")` →
   `HaSensor temp("aussen")`.
3. **Form der unique_id:** ArduinoHA nimmt standardmäßig **nur den Schlüssel** (`aussen`), mit
   `device.enableExtendedUniqueIds()` dagegen `geraet_aussen`. Sketchyard nimmt standardmäßig die
   lange Form. Hat das alte Gerät **kein** `enableExtendedUniqueIds()`, in `setup()` schreiben:

   ```cpp
   node.haDevice().setExtendedUniqueIds(false);
   ```

Discovery-Topic (`homeassistant/<typ>/<kennung>/<schlüssel>/config`) und unique_id sind dann genau
wie vorher. Die alten Discovery-Nachrichten werden dadurch überschrieben, nicht verdoppelt.
Zustände und Befehle laufen danach über `sketchyard/<gerät>/ha/…` statt `aha/…` – HA folgt dem
automatisch.

## Gegenüberstellung

| ArduinoHA | Sketchyard (`#include <Sketchyard.h>`, Baustein `ha`) |
|---|---|
| `#include <ArduinoHA.h>` | entfällt (Baustein `ha` im Reiter *Bausteine*) |
| `HADevice device(mac, 6)` / `device.setName(…)` | `node.haDevice().setName(…)`; Name/Version kommen sonst aus der Gerätedefinition |
| `HAMqtt mqtt(client, device)` / `mqtt.begin(ip, user, pw)` | entfällt – Broker aus *Einstellungen → MQTT für Geräte* |
| `mqtt.loop()` | `node.loop()` |
| `device.enableSharedAvailability()` / `enableLastWill()` | immer an (LWT des Geräts) |
| `device.enableExtendedUniqueIds()` | Standard; ohne: `node.haDevice().setExtendedUniqueIds(false)` |
| `HASensor s("x")` + `setValue("text")` | `HaSensor s("x")` + `setValue("text")` |
| `HASensorNumber s("x", HASensorNumber::PrecisionP1)` + `setValue(21.5)` | `HaSensor s("x")`, `s.setPrecision(1)`, `s.setValue(21.5)` |
| `HABinarySensor`, `HASwitch`, `HAButton`, `HALock`, `HAScene` | `HaBinarySensor`, `HaSwitch`, `HaButton`, `HaLock`, `HaScene` |
| `HANumber n("x", HANumber::PrecisionP1)`, Callback `(HANumeric number, HANumber* sender)` | `HaNumber n("x")`, `n.setPrecision(1)`, Callback `(float value, HaNumber* sender)` |
| `HASelect`, `setOptions("a;b;c")`, Callback `(int8_t index, HASelect*)` | `HaSelect`, gleich |
| `HALight l("x", HALight::BrightnessFeature \| HALight::RGBFeature)` | `HaLight l("x", HaLight::Brightness \| HaLight::Rgb)` |
| `HACover c("x", HACover::PositionFeature)` | `HaCover c("x", true)` |
| `HAFan f("x", HAFan::SpeedsFeature)` | `HaFan f("x", HaFan::Speed)` |
| `HAHVAC h("x", …)` mit Enum-Betriebsarten | `HaClimate h("x")`, Betriebsarten als Text `setModes("off;heat;auto")`, `setMode("heat")` |
| `HADeviceTrigger t(HADeviceTrigger::ButtonShortPressType, "btn1")` | `HaDeviceTrigger t("btn1_kurz", "button_short_press", "btn1")` |
| `HATagScanner` + `tagScanned(id)` | `HaTagScanner` + `tag(id)` |
| – | `HaText` (Texteingabe), `HaEvent` (Ereignis-Entität) |
| – | `HaButtonEvent` (Taster: HA-Auslöser „Taste gedrückt“ inkl. Doppeldruck, „gehalten“, „Halten beendet“ ab HA 2026.12; im `loop()` `taster.update(digitalRead(PIN) == LOW)`) |
| – | `HaCover`: Neigung mit `enableTilt()`, `setTilt()`, `onTiltCommand()`, optional `setTiltAngles(start, ende)` |
| `setName`, `setIcon`, `setDeviceClass`, `setUnitOfMeasurement`, `setStateClass`, `setExpireAfter`, `setForceUpdate`, `setRetain`, `setOptimistic`, `setCurrentState`/`setCurrentValue`, `setState(x, force)` | gleich |
| `setObjectId("x")` | gleich (wird zu `default_entity_id`) |
| `setJsonAttributes(…)` (nur manche Typen) | `setJsonAttributes(…)` bei allen |
| `setAvailability(bool)` | gleich (je Entität, zusätzlich zum Gerät) |
| – | `setEntityCategory(HaEntity::Diagnostic/Config)`, `setEnabledByDefault(false)`, `setForceInterval(s)`, `setRestore(true)`, `setDevice(unterGeraet)` |
| `mqtt.subscribe("plc/…")` + `mqtt.onMessage(f)` | `node.subscribe("plc/…")` + `node.onMessage(f)` – `f(const char* topic, const char* payload)`, bleibt nach Neuverbindung abonniert |
| `mqtt.publish("topic", "wert", retain)` | `node.publishTo("topic", "wert", retain)` |
| `mqtt.onConnected(f)` | `node.onConnected(f)` (nach jedem Verbinden, nach der Discovery) |
| `mqtt.isConnected()` | `node.mqttConnected()` |
| feste MAC `eth.begin(mac)` | Gerätedefinition `defines: SY_ETH_MAC: "02:00:00:00:00:01"` (DHCP-Reservierung bleibt) |

## Unterschiede, die man kennen sollte

- **Callbacks:** Wie bei ArduinoHA darf der Callback den neuen Zustand selbst melden
  (`sender->setState(x)`). Tut er das nicht, übernimmt Sketchyard den Befehlswert automatisch.
- **Zeitpunkt:** Discovery und Befehle laufen erst nach `node.begin()` (nach dem OTA-Fenster) und
  nie im Safe-Mode – Callbacks sind eigener Code und laufen dort nicht.
- **Werte nach Neustart:** `setRestore(true)` holt den zuletzt gemeldeten Wert vom Broker und ruft
  damit den Callback auf. `setCurrentState(x)` davor ist nur der **Startwert** (gilt, wenn nichts
  gespeichert ist), ein echter Wert per `setState(x)` gewinnt immer. Ohne `setRestore` wird der
  Startwert gemeldet – HA zeigt also nie leere Felder. Für Werte, die das Gerät selbst kennt (z. B.
  Parameter aus einer Wärmepumpe), `setRestore` **nicht** einschalten: sonst schreibt der Callback
  einen alten Broker-Wert zurück. Dort `setState(wert)`, sobald der echte Wert gelesen ist.
- **Senden nur bei Änderung:** wie ArduinoHA; `setForceInterval(300)` sendet zusätzlich alle 5 min.
- **Speicher:** Discovery wird gestreamt, nicht im RAM gebaut. 70 Entitäten kosten auf dem Pico 2
  rund 6 KB RAM und 20 KB Flash.

## Beispiel

Vorher (ArduinoHA):

```cpp
#include <Ethernet.h>
#include <ArduinoHA.h>
byte mac[] = {…};
EthernetClient client;
HADevice device("heatpump");
HAMqtt mqtt(client, device);
HASensorNumber aussen("aussen", HASensorNumber::PrecisionP1);
HANumber soll("soll_hk1", HANumber::PrecisionP1);

void setup() {
  Ethernet.begin(mac);
  device.setName("Heat pump");
  aussen.setName("Außentemperatur");
  aussen.setUnitOfMeasurement("°C");
  soll.setName("Soll HK1");
  soll.onCommand([](HANumeric n, HANumber* s) { schreibeSoll(n.toFloat()); s->setState(n); });
  mqtt.begin(BROKER, USER, PASS);
}
void loop() {
  Ethernet.maintain();
  mqtt.loop();
  aussen.setValue(leseAussen());
}
```

Nachher (Sketchyard, Bausteine network/ota/status/logs/ha, *Kennung des HA-Geräts* = `heatpump`):

```cpp
#include "sketchyard_config.h"
#include <Sketchyard.h>
Sketchyard node;
HaSensor aussen("aussen");
HaNumber soll("soll_hk1");

void setup() {
  node.begin();
  node.haDevice().setExtendedUniqueIds(false);  // alte IDs ohne Geräte-Kennung
  aussen.setName("Außentemperatur");
  aussen.setUnit("°C");
  aussen.setPrecision(1);
  soll.setName("Soll HK1");
  soll.setPrecision(1);
  soll.onCommand([](float v, HaNumber*) { schreibeSoll(v); });  // Wert wird danach gemeldet
}
void loop() {
  node.loop();
  aussen.setValue(leseAussen());
}
```

## Ohne die übrigen Bausteine (z. B. Arduino Mega + Ethernet)

```cpp
#include <Ethernet.h>
#include <SketchyardHA.h>
EthernetClient eth;
SketchyardHA ha(eth, "garden", "Garden");
HaCover roof("roof", true);
void setup() { Ethernet.begin(mac); roof.setName("Roof"); ha.begin(IPAddress(192, 168, 1, 10), "user", "pass"); }
void loop()  { Ethernet.maintain(); ha.loop(); }
```

Größe auf dem Mega mit 15 Entitäten: rund 32 KB Flash, 2,8 KB RAM (von 8 KB).
