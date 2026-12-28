# Home-Assistant-Entitäten

Mit dem Baustein [ha](block-ha.html) ist jede Entitäts-Art der MQTT-Discovery eine Klasse. Muster: global mit einem **Schlüssel** anlegen, in `setup()` nach `node.begin()` einrichten, Werte mit `setState`/`setValue` melden – gesendet wird nur bei Änderung.

```cpp
HaNumber setpoint("setpoint");                      // global, key a–z 0–9 _
// setup():
setpoint.setName("Setpoint");
setpoint.setUnit("°C");
setpoint.setMin(5); setpoint.setMax(30); setpoint.setStep(0.5);
setpoint.setRestore(true);                            // last value from the broker after a restart
setpoint.onCommand([](float v, HaNumber*) { target = v; });
```

## Arten

| Klasse | In Home Assistant | Melden | Befehl aus Home Assistant |
|---|---|---|---|
| `HaSensor` | Sensor (Zahl oder Text) | `setValue(21.5)`, `setValue("text")` | – |
| `HaBinarySensor` | Binärsensor | `setState(true)` | – |
| `HaSwitch` | Schalter | `setState(on)` | `onCommand([](bool on, HaSwitch* s) {…})` |
| `HaButton` | Knopf | – | `onCommand([](HaButton* b) {…})` |
| `HaNumber` | Zahl (Feld oder Schieber) | `setState(v)` | `onCommand([](float v, HaNumber* n) {…})` |
| `HaSelect` | Auswahl | `setState(index)` | `onCommand([](int8_t i, HaSelect* s) {…})` |
| `HaText` | Texteingabe | `setState("…")` | `onCommand([](const char* t, HaText* x) {…})` |
| `HaLight` | Licht (an/aus, Helligkeit, Farbtemperatur, RGB) | `setState`, `setBrightness`, `setColorTemperature`, `setRGBColor` | `onStateCommand`, `onBrightnessCommand`, `onColorTemperatureCommand`, `onRGBColorCommand` |
| `HaCover` | Abdeckung (Rollladen, Tor, Dach), optional Position und Neigung | `setState(HaCover::Open…)`, `setPosition`, `setTilt` | `onCommand`, `onPositionCommand`, `onTiltCommand` |
| `HaFan` | Lüfter, optional Stufe und Schwenken | `setState`, `setSpeed`, `setOscillation` | `onStateCommand`, `onSpeedCommand`, `onOscillationCommand` |
| `HaClimate` | Klima (Thermostat, Wärmepumpe) | `setCurrentTemperature`, `setTargetTemperature`, `setMode("heat")`, `setAction("heating")` | `onTargetTemperatureCommand`, `onModeCommand`, `onFanModeCommand`, `onSwingModeCommand`, `onPowerCommand` |
| `HaLock` | Schloss | `setState(HaLock::Locked…)` | `onCommand([](HaLock::Command c, HaLock* l) {…})` |
| `HaScene` | Szene | – | `onCommand([](HaScene* s) {…})` |
| `HaEvent` | Ereignis | `trigger("type")` | – |
| `HaButtonEvent` | Ereignis eines Tasters: gedrückt, doppelt, gehalten, losgelassen | `update(digitalRead(PIN) == LOW)` in jedem `loop()` | – |
| `HaDeviceTrigger` | Geräte-Auslöser für Automationen | `trigger()` | – |
| `HaTagScanner` | Tag-Leser (RFID/NFC) | `tag("id")` | – |

Konstruktor-Argumente, wo nötig: `HaLight l("l", HaLight::Brightness | HaLight::Rgb)`, `HaCover c("c", true)` (mit Position), `HaFan f("f", HaFan::Speed)`, `HaLock k("k", true)` (kann auch *öffnen*), `HaDeviceTrigger t("btn1_short", "button_short_press", "button_1")`.

## Für alle gleich

| Aufruf | Bedeutung |
|---|---|
| `setName("…")` | Anzeigename (fester Text oder Text, der bestehen bleibt) |
| `setIcon("mdi:pump")` | Symbol |
| `setDeviceClass("temperature")` | Geräteklasse von Home Assistant |
| `setEntityCategory(HaEntity::Diagnostic)` / `Config` | erscheint unter Diagnose / Konfiguration |
| `setEnabledByDefault(false)` | wird deaktiviert angelegt |
| `setAvailability(false)` | diese Entität nicht verfügbar (zusätzlich zum Gerät) |
| `setJsonAttributes("{…}")` | zusätzliche Attribute |
| `setForceInterval(300)` | alle 300 s neu senden, auch ohne Änderung |
| `setObjectId("…")` | Vorschlag für die Entitäts-ID |
| `setDevice(unterGeraet)` | gehört zu einem Unter-Gerät (`HaDevice`) |
| `removeFromHa()` | Entität aus Home Assistant entfernen |

Sensoren zusätzlich: `setUnit`, `setStateClass("measurement" / "total_increasing")`, `setPrecision(1)`, `setExpireAfter(s)`.

## Befehle und Zustände

- Ein Callback darf den neuen Zustand selbst melden (`sender->setState(x)`). Tut er es nicht, übernimmt Sketchyard den Befehlswert automatisch – Home Assistant zeigt dann, was befohlen wurde.
- `setCurrentState(x)` vor der ersten Verbindung ist der **Startwert**. Ein echtes `setState(x)` gewinnt immer.
- `setRestore(true)` holt nach einem Neustart den zuletzt gemeldeten Wert vom Broker und ruft damit den Callback auf – für Werte, die Home Assistant gehören (Sollwerte, Betriebsarten). **Nicht** für Werte, die das Gerät selbst kennt (aus einer Wärmepumpe gelesen, ein Zähler …).
- `setOptimistic(true)`: Home Assistant zeigt den Befehl sofort als Zustand, ohne Rückmeldung.

## Gelöschte Einträge aufräumen {#cleanup}

Löschst Du eine Pin-Zeile oder eine Entität im Code, bliebe der alte Eintrag in Home Assistant stehen. Das Gerät meldet der App deshalb nach dem Verbinden die Liste seiner Entitäten. Nach einem Flash entfernt die App einmal, was nicht mehr in der Liste steht. Von Hand geht es mit **⋯ → Verwaiste Einträge entfernen**, mit Vorschau.

Seit 1.1 gilt das auch für LoRa-Geräte. Über Funk kann es je nach Sendezeit Stunden dauern, die App wartet bis zu 24 h. Ab etwa 100 Entitäten passt die Liste nicht mehr in die Funk-Warteschlange – dann wird nichts entfernt.

## Größe
Discovery wird gestreamt, nicht im RAM gebaut. 70 Entitäten brauchen auf dem Pico 2 etwa 6 KB RAM und 20 KB Flash.

Das Beispiel *Alles-Demo* (*+ Gerät → Erweitert: Projekt, Vorlage, Schutz → Aus Beispiel*) hat eine Entität jeder Art.
