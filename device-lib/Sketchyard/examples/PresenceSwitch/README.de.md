# Präsenzmelder mit LD2410C-Radar

Ein Relais (Licht, Lüfter) ist an, solange das 24-GHz-Radar HLK-LD2410C jemanden erkennt – anders als
ein PIR auch, wenn die Person still sitzt. Ist niemand mehr da, läuft die **Nachlaufzeit**; danach geht
das Relais aus. Kommt vorher jemand zurück, bleibt es an.

**Pin-Tabelle** (Gerät → Reiter E/A) – beim Anlegen passend zum Board eingetragen:

| Name | Art | Pin (ESP32 / C3 / Pico) | Einstellung |
|---|---|---|---|
| RADAR | LD2410C | RX 26 / 6 / 1, TX 25 / 7 / 0, OUT 27 / 5 / 2 | Intervall 1 s |
| LIGHT | Relais | 4 / 10 / 6 | aktiv low, ohne HA-Haken |

Das Relais hat keinen eigenen Schalter in Home Assistant: Es folgt der Betriebsart (siehe unten).

**Verdrahtung:** Der Knopf *Schaltplan* im Reiter E/A zeichnet den Plan für dein Board. Kurz:

- Radar: VCC an **5 V** (USB/VIN), GND an GND. TX des Radars → RX des Boards, RX des Radars → TX des
  Boards (gekreuzt), OUT → OUT-Pin. TX und OUT liefern 3,3 V – kein Teiler, kein Pegelwandler. Bei ESP32
  und RP2040/RP2350 bekommt der OUT-Pin den internen Pull-down; bei anderen Chips 10 kΩ nach GND setzen –
  ein abgefallener OUT-Draht ohne Pull-down schwebt und schaltet das Licht zufällig. Beim Pico 2 (RP2350)
  zusätzlich 10 kΩ nach GND: Wegen Erratum E9 kann ein Eingang mit internem Pull-down bei etwa 2 V hängen.
- Relaismodul (am besten mit JD-VCC-Trennung oder ein 3,3-V-Modul): VCC an 5 V, GND an GND, IN an den Pin der Zeile LIGHT. Ein 5-V-Modul schaltet an einem
  3,3-V-Pin nicht immer sicher – ausprobieren: Betriebsart *On* muss sicher anziehen, *Off* sicher
  abfallen. Sonst ein Modul mit 3,3-V-Eingang (High-Level-Trigger, Zeile auf *aktiv high*) nehmen.
  Zum Ausprobieren geht auch eine LED mit 330 Ω (Zeile als Ausgang, aktiv high).
- Netzspannung am Relais nur, wenn du weißt, was du tust – Kontakte und Gehäuse müssen dafür ausgelegt sein.

**Home Assistant:**

- *Run-on time* – Nachlaufzeit 5–1800 s (Start 60 s).
- *Mode* – *Auto* (schaltet mit Anwesenheit), *On* (immer an), *Off* (immer aus).
- *Light* – zeigt, ob das Relais an ist.
- Aus der Pin-Tabelle: Anwesend, Bewegt, Ruhend, beide Entfernungen, *Haltezeit* und *Max. Tor* des Radars.

Nachlaufzeit und Betriebsart bleiben über einen Neustart erhalten (das Gerät holt sie vom Broker). Nach
einem Neustart wartet *Auto* auf die gespeicherte Betriebsart – höchstens 10 s –, damit ein auf *Off*
gestelltes Licht aus bleibt. Ist bis dahin nichts da (kein Netzwerk, kein Broker), gelten die Startwerte
aus `src/config.h` (60 s, Auto). Die
*Haltezeit* des Radars kommt vor der Nachlaufzeit dazu: Erst wenn das Radar „niemand da“ meldet,
beginnt der Nachlauf. Für kurze Zeiten die Haltezeit klein lassen (z. B. 5 s).

**Wenn Daten fehlen:**

- Fallen nur die seriellen Daten aus (TX-Draht lose), aber OUT ist angeschlossen, schaltet *Auto* über
  OUT weiter. Bewegt/Ruhend und die Entfernungen sind dann *nicht verfügbar*. Einmal im Log:
  „radar serial data missing - Auto keeps switching via OUT“.
- Gibt es gar keine Anwesenheit mehr (keine Daten, kein OUT-Pin), geht das Relais nach der Nachlaufzeit
  aus und bleibt aus. Einmal im Log: „no presence data …“.
- Kommen die Daten zurück: „radar data back …“, ohne Neustart.

Ohne Lichtsensor: Das LD2410C hat keinen, daher schaltet das Beispiel nicht nach Helligkeit. Dafür in
Home Assistant eine Automation mit einem eigenen Lux-Sensor und der Betriebsart *Off* verwenden.

**Im Code:** `src/runon.h` enthält die Logik (Anwesenheit + Nachlauf + Betriebsart), der Sketch
verbindet sie mit `io.RADAR.present()`, `io.RADAR.ok()`, `io.RADAR.hasOut()` und `io.LIGHT.set()`.

Nicht für ESP8266: SoftwareSerial ist für 256000 Baud zu langsam.

Blöcke: *ha* wird beim Anlegen eingeschaltet.
