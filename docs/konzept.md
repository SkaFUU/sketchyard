# Sketchyard – Konzept

Stand: 2026-12-01 · Status: Meilenstein 1 und 2 umgesetzt, an echten Boards per OTA getestet,
HA-App 0.1.1 läuft in HA; Meilensteine ab 3 neu geordnet (Bausteine, eigener ArduinoHA-Ersatz)

## Idee

Sketchyard ist eine Home-Assistant-App (Add-on), mit der man eigene Arduino-C++-Programme
für mehrere Geräte zentral verwaltet, kompiliert und per OTA flasht – so bequem wie ESPHome,
aber mit freiem C++ wie in der Arduino IDE, und mit fester Board-/Bibliotheks-Definition pro
Gerät wie bei PlatformIO.

| | ESPHome | Arduino IDE | PlatformIO | Sketchyard |
|---|---|---|---|---|
| Code | YAML (+ C++-Lambdas) | freies C++ | freies C++ | freies C++ |
| Boards / Bibliotheken | nur unterstützte | alle | viele | alle (über `arduino-cli`) |
| Versionen fest pro Projekt | ESPHome legt fest | nein (global) | ja (`platformio.ini`) | ja (pro Gerät) |
| Läuft | HA-App | lokal am PC | lokal am PC | HA-App, im Browser |
| Geräteübersicht, Updates in HA | ja | nein | nein | ja |
| Netzwerk/OTA/Safe-Mode fertig | ja | selbst bauen | selbst bauen | optionale Geräte-Bibliothek |
| KI-Anbindung (MCP) | nein | nein | nein | ja |

Zielgruppe: Leute mit eigener Logik (z. B. aus der SPS-Welt), Hardware, die ESPHome nicht
abdeckt (Pico + W5500, Arduino-Boards), oder bestehendem Arduino-Code.

**Grundsatz:** Bestehende Sketches funktionieren ohne Umbau. Alles, was ein Gerät mit eigenem
ArduinoOTA schon kann (kompilieren, per Netzwerk flashen, online/offline sehen), geht sofort.
Die Geräte-Bibliothek bringt Komfort dazu (Safe-Mode, Logs, Pull-Update), ist aber kein Muss.

## Bestandteile

```
HA-App „Sketchyard" (Docker, Ingress, host_network)
├─ Web-UI in der HA-Seitenleiste
│   ├─ Dashboard: Gerätekarten (online, Version gebaut/geflasht, Update fällig, Board)
│   ├─ Editor (Monaco) pro Projekt, mehrere Dateien, Build-Fehler im Code markiert
│   ├─ Gerät: Definition (Board, Core, Bibliotheken, OTA), Kompilieren, Flashen, Verlauf
│   ├─ Boardverwaltung: installierte Cores/Versionen, wer nutzt was, Updates, Warnungen
│   └─ Bibliotheksverwaltung: Registry-Suche, Git, ZIP-Upload, eigene/lokale Libraries
├─ Build: arduino-cli (als eigenes Programm), Profile erzeugt aus der Gerätedefinition
├─ Paket-Verwaltung: nur benötigte Toolchains, gemeinsamer Versions-Cache
├─ Projekte als Git-Repos (Verlauf, Zurückrollen), letzte Firmware-Stände aufbewahrt
├─ Flashen: Push-OTA (espota u. a.), Download (.bin/.uf2), später Pull-OTA und USB
├─ Gerätesuche: mDNS (ArduinoOTA meldet sich als _arduino._tcp), Ping
├─ MQTT: pro Gerät HA-Entitäten (Online, Version, Update) – auch ohne Geräte-Bibliothek
└─ MCP-Server für KI-Clients

Gerät (optional)
└─ Bibliothek „Sketchyard": Netzwerk · OTA · Safe-Mode · Watchdog · Logs · Statusmeldung
```

## Projekt und Gerät

- **Projekt** = Code (Sketch-Ordner, mehrere Dateien, eigenes Git-Repo).
- **Gerät** = eine Instanz, die ein Projekt verwendet. Ein Projekt kann mehrere Geräte haben
  (gleicher Code, andere IP/Parameter) – wie Umgebungen in PlatformIO.

Pro Gerät eine Definitionsdatei am Anfang, wie `platformio.ini`. Daraus erzeugt die App das
`sketch.yaml`-Profil für arduino-cli und eine `sketchyard_config.h` mit den Defines.

```yaml
# devices/vitocal.yaml   (Beispiel, Versionen nur zur Illustration)
name: vitocal
project: vitocal                     # Code liegt in projects/vitocal
board:
  core: rp2040:rp2040@5.6.1          # feste Core-Version
  fqbn: rp2040:rp2040:wiznet_5500_evb_pico2
  options: { flash: 2097152_1048576 } # Menüoptionen der IDE (hier 1 MB Dateisystem)
libraries:
  - PubSubClient@2.8                 # aus der Arduino-Registry, feste Version
  - git: https://github.com/…/VitoWiFi.git#v3.0.0
  - local: arduino-home-assistant-MTmodified   # eigene Library, in der App hochgeladen
defines:                             # landen in sketchyard_config.h
  FW_VERSION: "2.0.6"
  MQTT_HOST: !secret mqtt_host
ota:
  method: espota
  host: 192.168.1.50                 # oder Hostname / mDNS-Name
  port: 2040
  password: !secret vitocal_ota
```

Passwörter in `secrets.yaml` (wie ESPHome), nie im Projekt-Repo.

**Import:** bestehenden Sketch-Ordner/ZIP/Git hochladen → App liest die `#include`s und schlägt
passende Bibliotheken vor, Board und Optionen wählt man aus Listen (wie in der IDE). Eine
vorhandene `sketch.yaml` wird übernommen.

## Arbeitsplatz und Projektvorlage

**Geteilter Bildschirm** pro Gerät/Projekt, alles auf einer Seite:

```
┌ Dateien ─┬ Code (Monaco) ───────────────────┬ Gerät ─────────────────┐
│ Programm │                                  │ [Definition|Parameter| │
│ config   │                                  │  Bausteine|Bibliotheken]│
│ Module … │                                  │  Board, Core, OTA …    │
│ ha       │                                  │  defines als Formular  │
│ data/    │                                  │  Bausteine als Haken   │
├──────────┴──────────────────────────────────┴────────────────────────┤
│ Build-/Flash-Log (einklappbar)            [Bauen] [Flashen]          │
└──────────────────────────────────────────────────────────────────────┘
```

**Grundsatz: Hilfen sind Angebote, nie Pflicht.** Alles geht auch „roh“ wie in einem normalen
Editor:
- Projekt ohne Vorlage anlegen (leer oder nur `.ino`); beliebige Dateien, Ordner, `.ino`-Reiter,
  Umbenennen, Löschen – die App schreibt keine Struktur vor.
- Dateibaum umschaltbar: „Module“ (gruppiert) oder „Dateien“ (echte Ordnerstruktur, alles sichtbar).
- Gerätedefinition als Formular **oder** direkt als YAML bearbeiten (beides immer gleich).
- `sketchyard_config.h` muss man nicht einbinden; Bausteine sind abwählbar; „Neues Modul“ ist
  nur eine Abkürzung.
- Die App ändert Anwender-Code nur auf ausdrücklichen Knopfdruck und zeigt vorher, was sie ändert.

**Projektvorlage** (beim Anlegen, optional – bestehende Sketches bleiben unverändert).
Aufbau nach gängiger Embedded-Praxis (Module als `.h`/`.cpp`-Paar, wie in PlatformIO-Projekten
und Profi-Firmware), die App nimmt einem die Schreibarbeit ab:

```
<projekt>/
  <projekt>.ino        nur #includes, setup(), loop() – ruft die Module auf
  src/
    config.h           Pins, Konstanten, Parameter-Startwerte (Geräte-Werte kommen aus
                       sketchyard_config.h, erzeugt aus der Definition, nur lesen)
    <modul>.h / .cpp   je Funktionseinheit ein Modul: Klasse mit begin() und update()
    ha.h / ha.cpp      HA-Entitäten (mit Baustein `ha`)
  data/                Dateien fürs Dateisystem
```

| Regel (Praxis) | Warum | SPS-Vergleich |
|---|---|---|
| Ein Modul je Funktionseinheit (Pumpe, Heizkreis, Kommunikation) | klare Schnittstelle, wiederverwendbar | FB |
| Daten gehören zum Modul (Member statt globale Variablen) | keine versteckten Abhängigkeiten | Instanz-DB |
| Mehrere Geräte = mehrere Objekte derselben Klasse | einmal schreiben, n-mal nutzen | FB mehrfach instanziert |
| `update()` blockiert nie, Zeiten über `millis()` | Netzwerk/OTA/Watchdog laufen weiter | Zyklus, TON statt Warten |
| `loop()` ruft nur die `update()` der Module auf | Ablauf auf einen Blick | OB1 |
| Gemeinsame Werte nur wo nötig: `extern` in `.h`, eine Definition in `.cpp` | eine Stelle, eindeutig | Global-DB |
| Konstanten/Pins zentral in `config.h` | Hardware-Änderung an einer Stelle | Symboltabelle |

Warum nicht `.ino`-Reiter: die Arduino-IDE fügt sie zu einer Datei zusammen und erzeugt Prototypen
automatisch – bequem, aber Reihenfolge-Fehler sind schwer zu verstehen, jede Änderung baut alles
neu, und Schnittstellen sind unklar. `.h`/`.cpp` ist der Profi-Standard.

**Hilfe in der App:** Knopf „Neues Modul“ legt `.h`/`.cpp` mit Gerüst (Klasse, `begin()`,
`update()`, Beispiel-Timer) an und trägt `#include`, Objekt und Aufrufe in die `.ino` ein.
Der Dateibaum zeigt Module als eine Einheit (Header + Code zusammen).

## Komponenten: Pins und Sensoren (Meilenstein 6)

**Pin-Tabelle pro Gerät** – wie die E/A-Liste bzw. Symboltabelle in der SPS:

| Name | Pin | Art | Optionen | HA |
|---|---|---|---|---|
| TASTER_TUER | GP14 | Eingang | Pull-up, invertiert, entprellt 30 ms, langer Druck | binary_sensor / event |
| RELAIS_PUMPE | GP15 | Ausgang | Startwert AUS, invertiert | switch |
| LUEFTER | GP16 | PWM | 25 kHz | number / fan |
| DRUCK | GP26 | Analog | Skalierung 0–4095 → 0–10 bar, Filter | sensor |

- Die App kennt die Pins des Boards: nur vorhandene Pins wählbar, Pull-down nur wo es geht
  (RP2040/ESP32), Analog nur an ADC-Pins, Warnung bei Strapping-/Boot-Pins (ESP), doppelt belegt.
- Daraus erzeugt: Namen als Konstanten + Initialisierung in `node.begin()` (`pinMode`, Startwerte)
  in der generierten Config – der Anwender-Code wird **nicht** umgeschrieben.
- Im Code: `io.TASTER_TUER.pressed()`, `io.RELAIS_PUMPE.on()` – oder ganz roh `digitalRead(TASTER_TUER)`.
- Haken „HA“ → Entität automatisch (mit Baustein `ha`).

**Fertige Komponenten** (Konfiguration in der Definition, Zugriff im Code als Objekt, optional HA):
Taster (entprellt, kurz/lang/doppelt), Relais, PWM/Dimmer, Analog mit Skalierung, Impulszähler
(Wasser/Strom), DS18B20, DHT22, BME280/BMP280, SHT3x, später mehr. Wo es bewährte Bibliotheken gibt
(z. B. DallasTemperature), werden sie eingebunden statt neu geschrieben – Lizenz je Bibliothek prüfen.

**Palette im Arbeitsplatz:** Pins und Komponenten als Liste; per Ziehen in den Code (oder Klick)
wird der passende Aufruf an der Cursorstelle eingefügt (`io.RELAIS_PUMPE.on();`). Anlegen passiert
in der Tabelle/Definition, nicht durch Umschreiben des Codes (Grundsatz „App ändert Code nur auf
Knopfdruck“).

## Boards, Cores, Bibliotheken: nur was gebraucht wird

Problem in der Arduino IDE: ein Board-Paket bringt Dutzende Boards und alle Toolchains mit,
man nutzt eines, und jedes Update trifft alle Geräte gleichzeitig.

- **Pro Gerät festgelegt:** Core-Version, vollständiger FQBN, Bibliotheken mit Version.
  Kein globaler „neuester Stand".
- **Nur benötigte Teile laden:** die App liest den Paket-Index selbst und lädt nur die
  Toolchain/Tools für den Chip, der wirklich verwendet wird (z. B. beim ESP32-Paket nur
  Xtensa für ESP32 statt zusätzlich RISC-V für C3/C6). Board-Definitionen sind klein, die
  Toolchains sind das Volumen.
- **Gemeinsamer Cache:** jede Core- und Bibliotheksversion liegt einmal da; Geräte mit gleicher
  Version teilen sie. Versionen, die kein Gerät mehr nutzt, werden angezeigt und können weg.
- **Updates bewusst pro Gerät:** „Core 6.4.0 verfügbar" je Gerät; Update = Testbuild + Flash
  eines Geräts, erst danach die anderen. Zurück mit einem Klick (alte Version bleibt im Cache).
- **Bekannte schlechte Versionen** pro Board/Netzwerkchip vermerken (z. B. arduino-pico 6.3.2
  + W5500) und vor dem Update warnen.
- **Eigene Bibliotheken** (Forks, eigene Libs) als ZIP, Git oder Ordner – gleichberechtigt mit
  der Registry, ebenfalls versioniert.

**So ist es umgesetzt (Meilenstein 1):** arduino-cli installiert über Profile jede Core-Version
in einen gemeinsamen Cache, lädt aber immer *alle* Werkzeuge eines Cores. Die App liefert
arduino-cli deshalb einen eigenen Paket-Index aus (`http://127.0.0.1:<port>/pkgindex/…`), in dem
der Core nur die Werkzeuge verlangt, die beim Kompilieren des gewählten Boards vorkommen. Welche
das sind, liest die App universell aus `platform.txt` + `boards.txt` (Platzhalter
`{runtime.tools.X.path}` in den Build-Rezepten, mit den gewählten Board-Optionen aufgelöst) –
ohne Regeln pro Hersteller. Unklar → alle Werkzeuge; Notschalter pro Gerät `board.all_tools: true`.

| Board | Werkzeuge geladen | Platz |
|---|---|---|
| W5500-EVB-Pico2 (ARM) | 3 von 7 (ohne RISC-V-Compiler, openocd …) | |
| Pico2 mit `arch=riscv` | 3 von 7 (automatisch RISC-V statt ARM) | |
| ESP32 klassisch | 3 von 18 (Xtensa + nur ESP32-Libs) | 1,66 GB statt 7,0 GB (IDE) |
| ESP32-C3 | 3 von 18 (RISC-V + nur C3-Libs) | |
| ESP8266 | 2 von 4 | |
| Arduino Mega | 1 von 3 | |

Erkenntnisse aus Tests mit arduino-cli 1.6.0, die die Lösung bestimmen:
- Die Index-URL fließt in den Ordnernamen des Cores ein → **URL pro Core-Version fest**, also
  auch der **Port der App fest** (6062). Andere URL = Core wird neu installiert.
- Werkzeuge werden nur zusammen mit dem Core installiert. Braucht ein weiteres Gerät mehr
  Werkzeuge, löscht die App den Core-Ordner; arduino-cli richtet ihn beim nächsten Build aus dem
  Download-Cache neu ein und holt die fehlenden Werkzeuge.
- `file://`-Index-URLs gehen in Profilen nicht, nur http(s).
- arduino-cli kürzt bei langen Werkzeugnamen die Kennung im Ordnernamen.
- Downloads laufen als Hintergrund-Aufgabe im Server und werden nach Abbruch fortgesetzt –
  Browser zu heißt nicht Download weg. Die Board-Liste eines Cores wird erst auf Knopfdruck
  geladen (Größe wird angezeigt), damit Durchklicken nicht mehrere 100-MB-Downloads auslöst.

## Unterstützte Boards (Stufen)

| Stufe | Boards | Netzwerk | OTA | Safe-Mode (mit Bibliothek) |
|---|---|---|---|---|
| 1 | RP2040 / RP2350 (arduino-pico) | W5500, Pico W/2W WLAN | espota, HTTP-Pull | Watchdog-Scratch-Register |
| 1 | ESP32 | WLAN, W5500/LAN8720 | espota, HTTP-Pull | OTA-Rollback (2 Partitionen) |
| 1 | ESP8266 | WLAN | espota, HTTP-Pull | RTC-Speicher-Zähler |
| 2 | SAMD (MKR, Nano 33 IoT), Uno R4 WiFi | WiFiNINA/WiFiS3, Ethernet | JAndrassy ArduinoOTA | Zähler im Flash |
| 3 | AVR Mega + Ethernet-Shield | W5100/W5500 | eingeschränkt | nein |
| – | AVR Uno | zu wenig RAM für MQTT+Discovery+OTA | – | – |

Kompilieren geht für alle Boards; „Stufe" betrifft OTA und Geräte-Bibliothek.

## Flashen und Updates

- **Push-OTA (Standard am Anfang):** espota für RP2040/ESP, JAndrassy-HTTP für SAMD/R4.
  Funktioniert mit jedem Sketch, der ArduinoOTA eingebaut hat – keine Geräte-Bibliothek nötig.
- **Pull-OTA (mit Geräte-Bibliothek):** Gerät lädt die `.bin` selbst per HTTP von der App,
  ausgelöst über die HA-Update-Entität. Keine Rückverbindung in den Container nötig.
- **Erstinstallation:** Download der Firmware (`.uf2` für den Pico per Laufwerk, `.bin` für ESP),
  „Per USB flashen“ **über den Browser** (Web Serial, Board am eigenen PC, ab 0.4.0) oder **am
  Server-Rechner** (arduino-cli upload, nur ohne HA).
- **Prüfungen vor jedem Flash:** Board-Optionen passen zur Gerätedefinition; neue Firmware kann
  wieder OTA: arduino-pico mit Dateisystem, und die Firmware muss hineinpassen (OTA legt sie dort
  zwischen); ESP32 mit Partitionsschema, das OTA hat. Lehrgeld 2026-11-30: Build mit „no FS" lief,
  danach kein OTA mehr → USB. Boards ohne OTA (AVR) zeigen „nur USB“ statt eines Flash-Knopfs.
- **OTA-Anmeldung:** ESP8266, arduino-pico und ESP32 < 3.3.1 mit MD5; ESP32 ab 3.3.1 mit
  PBKDF2-HMAC-SHA256 (Rückfall auf MD5-Passwort-Hash wie `espota.py`).
- **Zurückrollen:** die letzten Firmware-Stände pro Gerät bleiben liegen → alten Stand mit
  einem Klick wieder flashen, ohne neu zu kompilieren.
- **Notfall im Browser:** [AsyncWebOTA](https://github.com/SkaFUU/AsyncWebOTA) als optionaler Baustein.

## Geräte-Bibliothek „Sketchyard" (optional) – Bausteine

```cpp
#include "sketchyard_config.h"   // zuerst: Bausteine und Zugangsdaten aus der Definition
#include <Sketchyard.h>
Sketchyard node;
void setup() { node.begin(); /* eigene Initialisierung */ }
void loop()  { node.loop();  /* eigene Logik, nicht blockieren */ }
```

Wie bei ESPHome wählt man Standard-Funktionen als **Bausteine** in der Gerätedefinition
(in der UI als Haken), die App erzeugt daraus die Config, die Bibliothek kompiliert nur die
gewählten Teile. Der eigene Code bleibt freies C++.

```yaml
sketchyard:
  network: { type: ethernet, chip: w5500 }   # oder { type: wifi } mit !secret
  ota: true        # Push-OTA mit Passwort, Safe-Mode, 30-s-Fenster, Watchdog
  status: true     # online, Version, Uptime, IP, Reset-Grund, Loop-Zeit → Sketchyard + HA
  logs: true       # node.log(...) → Serial + MQTT → Live-Log in der App
  ha: true         # HA-Entitäten per MQTT-Discovery (siehe unten)
```

| Baustein | Pico/Pico2 (W5500, WLAN) | ESP32 / ESP8266 | Mega + Ethernet | Nano/Uno |
|---|---|---|---|---|
| network | ✔ | ✔ | ✔ | – |
| ota (+ Safe-Mode) | ✔ | ✔ (ESP32 + Rollback) | OTA ja, Safe-Mode nein | – |
| status, logs | ✔ | ✔ | schlank | – |
| ha | ✔ | ✔ | wenige Entitäten | – |

**Status an Sketchyard:** über MQTT (Broker ist in HA vorhanden), zusätzlich Version im
mDNS-TXT-Eintrag. Damit sieht die App „läuft wirklich Version X“ statt nur „zuletzt geflasht“.

**Baustein `ha` – eigener Ersatz für ArduinoHA.** Gleicher Funktionsumfang, aber passend
eingegliedert (gemeinsame Verbindung, Status, Logs, Safe-Mode) und unter MIT (ArduinoHA ist
nach unserem Kenntnisstand AGPL – vor dem Bau prüfen; es wird kein Code übernommen).
Muss alles mitbringen, was man im Code braucht:

- Entitäten: sensor (Zahl/Text), binary_sensor, switch, button, number, select, text, light
  (an/aus, Helligkeit, Farbe), cover, fan, climate (HVAC), lock, scene, event/device trigger,
  tag scanner.
- Je Entität: Name, Icon, device_class, unit, state_class, Genauigkeit, entity_category
  (Diagnose/Konfiguration), standardmäßig aktiv ja/nein, expire_after, JSON-Attribute,
  Retain; Senden nur bei Änderung mit „erzwingen“ (z. B. alle 5 min).
- Befehle aus HA mit Callback; Werte für number/select/switch/text nach Neustart aus dem Broker
  wiederherstellen bzw. eigenen Startwert setzen und an HA melden (Lehrgeld Vitocal:
  Parameter-Felder waren nach dem Start leer).
- Verfügbarkeit über LWT für das Gerät, optional je Entität.
- Mehrere Unter-Geräte in HA aus einem Sketch (`via_device`).
- **Umzug ohne Verlust:** `unique_id`/`object_id` frei setzbar, damit z. B. die Vitocal-Entitäten
  ihre IDs und damit den HA-Verlauf behalten.
- Sparsam: Discovery-JSON wird gestreamt statt im RAM gebaut (Mega), Entitäten statisch anlegbar.
- Status-Entitäten (Uptime, Reset-Grund, IP, Version, Safe-Mode, Neustart-Knopf) kommen
  automatisch aus `status`.

**Code-Schnipsel im Editor** (Sensor, Taster, Relais, Entität anlegen …) ergänzen das als
Beispiele zum Einfügen – Standard-Funktionen gehören aber in Bausteine, nicht in Kopien.

**Safe-Mode** – ein Absturz nach einem Update darf nie bedeuten, dass man zum Gerät muss:

1. Beim Start Bootzähler erhöhen (Speicher, der einen Reset überlebt).
2. 60 s stabil mit Netzwerk → zurücksetzen.
3. 3 Fehlstarts in Folge → Safe-Mode: nur Netzwerk, Status, OTA; Anwender-`setup()`/`loop()`
   laufen nicht. HA zeigt „Safe-Mode".
4. ESP32 zusätzlich: Rollback auf die vorherige Partition.
5. **OTA-Fenster nach dem Start:** die ersten 30 s nur Netzwerk + OTA. Hängt eine Version später
   ohne Absturz, kann man trotzdem nach einem Neustart flashen. (Lehrgeld 2026-11-30.)

Watchdog wird während OTA weiter gefüttert. Vorlage: Vitocal-Pico v2 (Diagnose, OTA-Fenster).

## Home Assistant

- Läuft als App auf HA OS / Supervised (Ingress, `host_network` für mDNS und OTA),
  alternativ als eigenständiger Docker-Container.
- Kommunikation mit HA über MQTT (Mosquitto-App). Keine eigene HA-Integration nötig.
- **Pro Gerät auch ohne Geräte-Bibliothek:** Die App selbst meldet per MQTT-Discovery
  Online (Ping/mDNS), gebaute und geflashte Version und eine Update-Entität („Installieren"
  = Push-OTA aus der App). Mit Bibliothek zusätzlich Safe-Mode, Uptime, Reset-Grund, Logs.
- Daten unter `/data`; Cores/Toolchains außerhalb des HA-Backups (`backup_exclude`),
  Projekte, Gerätedefinitionen, Secrets und Firmware-Stände werden gesichert.
- Ressourcen: ESP32 ca. 1–3 GB je nach Chip, RP2040 ca. 1 GB → VM-Disk entsprechend.
  Läuft auf amd64 und aarch64 (Raspberry Pi), Toolchains gibt es für beide.
- Eigene API bzw. ESPHome Native API: vorerst nicht (Entscheidung 2026-12-01) – MQTT deckt
  alles ab; nur wenn sich später echter Bedarf zeigt (Betrieb ohne Broker).
  Nicht geplant: Einbau in ESPHome selbst (keine Plugin-Schnittstelle, Fork wäre Dauerpflege,
  ESPHome legt Cores über PlatformIO selbst fest, viele Zielboards fehlen dort).

## KI / MCP

Die App stellt einen MCP-Server bereit (Token-geschützt):

| Tool | Zweck |
|---|---|
| `list_devices` | Geräte, Status, Versionen |
| `read_file` / `write_file` / `list_files` | Projektcode |
| `compile` | Bauen, Fehler strukturiert zurück |
| `get_logs` | Live-/letzte Logs eines Geräts |
| `flash` | nur wenn im Gerät erlaubt (`ai_flash: true`), sonst Freigabe in der UI |
| `list_libraries` / `install_library` | Bibliotheken |

Damit kann ein KI-Client Code ändern → kompilieren → Fehler beheben → nach Freigabe flashen →
in den Logs prüfen.

## Technik

- Backend: TypeScript / Node (Fastify), offizielles MCP-TypeScript-SDK
- Frontend: Svelte + Vite, Monaco-Editor (lokal gebündelt, kein CDN – Ingress), eigenes Design
  angelehnt an HA (hell/dunkel nach HA-Theme)
- Später: C++-Autovervollständigung über clangd im Container
- Build: `arduino-cli` im Container. arduino-cli ist GPL-3.0 → nur als Programm aufrufen
  (Prozess bzw. gRPC-Daemon), nie als Go-Bibliothek einbinden; Lizenztext und Quell-Link im
  Image mitliefern. Cores und Bibliotheken lädt der Anwender zur Laufzeit.
- Lizenz: MIT · Repo: github.com/SkaFUU/sketchyard (öffentlich)
- Orientierung an ESPHome und PlatformIO, kein Code und keine Optik übernommen.
  „Arduino" nur beschreibend („für Arduino-kompatible Boards"), nicht im Namen.
- Entwicklung: Backend und UI laufen auch lokal unter Windows/Linux (ohne HA), damit man schnell
  testen kann; die HA-App ist nur die Verpackung.

## Meilensteine

| # | Inhalt | Ergebnis |
|---|---|---|
| 1 | Kern lokal: Gerätedefinition → Profil, Board-/Core-Verwaltung (nur nötige Toolchains), Bibliotheksverwaltung (Registry, Git, ZIP, lokal), Kompilieren, Push-OTA, mDNS-Gerätesuche, Web-UI mit Dashboard, Editor, Build-Log, Flash-Knopf | bestehende Sketches im Browser bauen und flashen, ohne IDE |
| 2 | HA-App: Dockerfile, Ingress, `/data`, Backup-Regeln, MQTT-Entitäten pro Gerät inkl. Update-Entität | läuft in HA wie ESPHome |
| 3 | Alltag sicher: gefundene Geräte übernehmen/zuordnen, geschützte Geräte, Sicherung exportieren/importieren, Secrets verdeckt; Arbeitsplatz mit geteiltem Bildschirm, Projektvorlage, Optik-Durchgang | echte Geräte können in Sketchyard, übersichtlich |
| 4 | Geräte-Bibliothek Kern: Bausteine network, ota (Safe-Mode), status, logs für Pico/Pico2/Pico W, ESP32, ESP8266; Bausteine als Haken in der UI, Live-Log | Komfort wie ESPHome-Geräte |
| 4b | Flashen per USB über den Browser (Web Serial): ESP, Pico, dann AVR | Erstinstallation ohne Tools am PC |
| 5 | Baustein `ha` (eigener ArduinoHA-Ersatz, voller Umfang); Vitocal umstellen mit gleichen unique IDs | erstes echtes Gerät auf Sketchyard |
| 6 | Komponenten: Pin-Tabelle (E/A-Liste), Standard-E/A (Taster, Relais, PWM, Analog, Impuls), häufige Sensoren, Palette mit Ziehen in den Code | Standard-Hardware ohne Tipparbeit |
| 7 | Projekt-Git-Verlauf, Core-Updates pro Gerät mit Testbuild, Schnipsel-Sammlung, Bibliotheksvorschlag beim Import, **Projekt-Paket** (Export mit Lock-Datei → Import in anderer Instanz installiert Core/Libs selbst, Testbuild, Secrets abfragen) | Alltag ohne IDE, Projekte weitergeben |
| 8 | MCP-Server | KI kann bauen und (mit Freigabe) flashen |
| 9 | Pull-OTA, clangd, SAMD/Uno R4, Doku, Release 1.0 | öffentlich nutzbar |

## Umsetzung Meilenstein 1

Läuft lokal (Windows getestet), `npm run build` + `npm start`, Daten unter
`SKETCHYARD_DATA` (Windows: `%LOCALAPPDATA%\Sketchyard`, HA später `/data`).

- **Aufbau:** `server/` (TypeScript, Fastify), `web/` (Svelte 5, Vite, Monaco lokal gebündelt).
  Relative URLs + Hash-Navigation → läuft ohne Änderung hinter HA-Ingress.
- **Datenordner:** `projects/`, `devices/*.yaml`, `secrets.yaml`, `libraries/{git,local}/<name>@<version>`,
  `firmware/<gerät>/<zeit>/`, `builds/<gerät>/` (Build-Kopie + Cache), `arduino/` (eigene
  arduino-cli-Konfiguration, Cores, Werkzeuge), `bin/arduino-cli`.
- **Build:** pro Gerät eine Kopie des Projekts mit erzeugtem `sketch.yaml` (Profil) und
  `sketchyard_config.h` (defines, Secrets aufgelöst) – der Projektordner bleibt sauber, mehrere
  Geräte am selben Projekt stören sich nicht. Fehler mit Datei/Zeile zeigen auf die Projektdateien.
- **Firmware-Stände:** die letzten 5 bleiben, der zuletzt geflashte immer.
- **Flashen:** espota eigen in Node umgesetzt (kein Python nötig), mit Passwort. Vor jedem Flash:
  Firmware mit den aktuellen Board-Optionen gebaut? arduino-pico: Dateisystem > 0? Sonst gesperrt.
  Neue Pico-Geräte bekommen automatisch die erste Flash-Option *mit* Dateisystem.
- **Import:** Sketch-Ordner oder ZIP als Kopie; eine vorhandene `sketch.yaml` wird zur
  Gerätedefinition, `dir:`-Bibliotheken werden als feste Kopie übernommen.
- **Für Meilenstein 2 (Container):** `tar` mit bzip2/xz (Core-Archive), `ping`, arduino-cli lädt
  die App selbst (Version fest 1.6.0). mDNS braucht `host_network`.

## Umsetzung Meilenstein 2 und Hardwaretest (2026-12-01)

- **Echte Boards per OTA aus der App:** W5500-EVB-Pico2 (arduino-pico 5.6.1), ESP32-C3
  (ESP32 3.3.12), ESP8266 NodeMCU (3.1.2) – Version erhöhen, falsches Passwort, Gerät aus,
  Zurückrollen, Flash-Sperre (no FS, zu kleines FS) geprüft. Nano + ENC28J60 und Mega + W5100
  nur kompiliert. mDNS findet die Geräte und ordnet sie zu.
- **Import mit Vorschau:** Sketch-Dateien vorausgewählt, Rest abwählbar; OTA-Adresse, Port und
  Passwort aus `ArduinoOTA.set…`, `#define`s und espota-Aufrufen in Skripten – nur eindeutige
  Funde, Passwort nur als `!secret`.
- **HA-App** (`ha-app/sketchyard`, zusammengestellt mit `npm run pack:ha` → `dist-ha/sketchyard`):
  Debian-Image (die Toolchains sind glibc-Programme), Node 24, arduino-cli fest eingebaut,
  `host_network`, Ingress (Port 6062), `mqtt:want`, `backup_exclude` für arduino/builds/bin/cores.
  Keine eigene Anmeldung → in HA nur über Ingress erreichbar.
- **MQTT-Discovery pro Gerät:** Online, Firmware (Update-Entität: installiert = zuletzt über
  Sketchyard geflasht, neueste = letzter Build; „Installieren“ startet den OTA-Flash), Knopf Bauen.
  Zugang automatisch über den Supervisor, lokal über die Einstellungen.
- **Bitgleiche Builds** offen gelassen: AVR-gcc 7.3 kennt `-ffile-prefix-map` nicht, ESP32 bettet
  das Host-Betriebssystem ein.

## Umsetzung Meilenstein 3 „Alltag sicher“ (0.2.0)

- **Gefundene Geräte übernehmen:** In „Im Netzwerk gefunden“ je Zeile „Als neues Gerät …“
  (Name, Adresse `name.local` bzw. IP bei JAndrassy-OTA, Port, Board aus dem TXT-Eintrag `board`,
  Board-Paket aus dem Port, schon geladene Core-Version bevorzugt; Passwort → `secrets.yaml`) oder
  „zuordnen zu …“ (Adresse/Port in ein vorhandenes Gerät). Es wird nur die Definition angelegt.
- **Geschützte Geräte** (`protected: true`): Flashen per OTA, USB und Zurückrollen nur aus der
  Oberfläche nach Eintippen des Gerätenamens; ebenso Schutz aufheben und Gerät löschen. Die Prüfung
  sitzt in jeder Flash-Aufgabe selbst (`FlashAuth { source: 'ui' | 'mqtt' | 'mcp', confirm }`) –
  MQTT und später MCP werden immer abgelehnt. In HA hat die Update-Entität kein `command_topic`
  (Version sichtbar, kein „Installieren“), Titel „geschützt – flashen nur in Sketchyard“.
- **Zustand „läuft“** getrennt vom letzten Flash-Versuch (`installed` in `state.json`): Ein
  fehlgeschlagener Flash löscht nicht mehr die Information, welche Version auf dem Gerät läuft.
- **Sicherung** (Einstellungen): eine ZIP mit Projekten, Gerätedefinitionen, eigenen Bibliotheken,
  Einstellungen, Gerätezustand; `secrets.yaml` und Firmware wählbar. Ohne Secrets auch ohne Firmware
  (darin sind WLAN-/OTA-Passwörter eingebaut). Import mit Vorschau je Eintrag (neu/gleich/anders →
  übernehmen/ersetzen/überspringen); leeres Ziel übernimmt `secrets.yaml` und Einstellungen
  unverändert. Getestet: Export → leerer Datenordner → Import → identisch.
- **Secrets verdeckt:** Liste mit `••••`, „zeigen“ je Wert oder alle, ändern/neu/löschen einzeln,
  YAML-Datei nur auf ausdrücklichen Klick. Bekannte Secret-Werte werden in Logs, Fehlermeldungen
  und Aufgaben-Ergebnissen durch `••••` ersetzt (Werte ab 5 Zeichen).
- **Arbeitsplatz** (`#/device/<gerät>`, `#/editor/<projekt>`): Dateien | Code | Gerät-Panel
  (Definition als Formular oder YAML, Parameter, Bausteine-Platzhalter, Bibliotheken, Firmware mit
  USB und Zurückrollen), Log unten einklappbar, Breiten/Höhe gemerkt, Bauen/Flashen immer in der
  Kopfzeile. Schmal (< 900 px): ein Bereich mit Umschalter. In HA ist die Navigation kompakt.
- **Parameter:** `defines` als Formular (Text, Zahl, Ja/Nein, Secret). OTA-Passwort und -Port der
  Definition kommen automatisch als `SKETCHYARD_OTA_PASSWORD`/`SKETCHYARD_OTA_PORT` in
  `sketchyard_config.h` – Sketch und Flashen nutzen dasselbe Passwort.
- **Projektvorlage:** `.ino` nur mit Includes/Aufrufen, `src/config.h`, Modul `net` (WLAN bzw.
  W5500 + ArduinoOTA je Board, bis der Baustein kommt) und Beispielmodul `blinker`; WLAN-Zugang
  wird aus `wifi_ssid`/`wifi_password` vorbelegt. Baut auf Pico2, ESP32 und ESP8266. „Leer“ legt nur
  eine `.ino` an. **„Neues Modul“** zeigt vorher den Unterschied an der `.ino` (Include, Objekt,
  `begin()`/`update()`) und schreibt erst auf Knopfdruck. Dateibaum „Module“ (`.h` + `.cpp` als
  Einheit) oder „Dateien“ (echte Ordner), Umbenennen/Verschieben, Ordner anlegen/löschen.
  Hinweis: Das Vorlagenmodul heißt `Net`, weil ESP32 3.x schon ein globales `Network` hat.

## Umsetzung Meilenstein 4 „Geräte-Bibliothek: Bausteine“ (0.3.0)

- **Bibliothek** `device-lib/Sketchyard` (MIT, eigener Code, Version = App-Version, wird mit der
  App ausgeliefert). Header-basiert, weil nur der Sketch die erzeugte `sketchyard_config.h` sieht
  (Bibliotheks-`.cpp` werden ohne sie übersetzt). Einzige `.cpp`: `verifyRollbackLater()` für ESP32.
  Eigener kleiner MQTT-3.1.1-Client (QoS 0, Last Will, Keepalive) – keine Fremdbibliothek.
- **Gerätedefinition** `sketchyard: { version, network, ota, status, logs }` → `SY_*`-Werte in
  `sketchyard_config.h` (Secrets aufgelöst, `SKETCHYARD_ID` = Topic-Name). Die Bibliothek wird
  als feste Version `libraries/local/Sketchyard@<version>` angehängt; die App bringt genau eine
  Version mit, ältere bleiben als Kopie (Sicherung nimmt sie mit). „aktualisieren“ im Reiter.
- **network:** WLAN (ESP8266, ESP32, Pico W) mit AP-Auswahl (stärkster zuerst, je AP 12 s, dann
  neu suchen), WLAN-Stromsparen am ESP32 aus; Ethernet über lwIP (W5500, W5100S, ENC28J60, CS
  wählbar). Hostname = Gerätename, Neustart nach 60 s ohne Netz (abschaltbar).
- **ota:** ArduinoOTA mit dem Passwort der Definition; `begin()` wartet das **OTA-Fenster** (30 s)
  ab und bedient nur Netzwerk + OTA; Watchdog (RP2040 `wdt_begin`, ESP32 Task-WDT auf dem
  Loop-Task, ESP8266 eingebauter Soft-WDT) wird während der Übertragung gefüttert. **Safe-Mode:**
  Bootzähler in Speicher, der Resets überlebt (RP2040/RP2350 Watchdog-Scratch 0–3, 4–7 nutzt der
  Bootrom; ESP8266 RTC ab Block 64, davor eboot; ESP32 `RTC_NOINIT`). Jeder Start ohne „60 s
  stabil mit Netz“ zählt, nach 3 → Safe-Mode (`begin()` kehrt nicht zurück). Neue Firmware per
  OTA, Befehl „normal“ und gewollter Neustart setzen den Zähler zurück. ESP32: neue Firmware wird
  erst nach 60 s stabil bestätigt (App-Rollback).
- **Stelle nach Reset:** `SY_MARK("…")` speichert die Adresse eines String-Literals + Prüfsumme;
  nach dem Reset wird sie nur angezeigt, wenn Adresse und Prüfsumme zur laufenden Firmware passen.
  Die Bibliothek setzt eigene Stellen (`sy:ota-fenster`, `sy:mqtt-verbinden`, `setup`, `loop`).
- **status:** `sketchyard/<id>/dev/state` (retained JSON), `…/dev/avail` (Last Will),
  Befehle `…/dev/cmd` (`restart`, `normal`, `safe`, `state`). ESP zusätzlich `sy_version` im
  mDNS-TXT. HA-Diagnose-Entitäten schickt die **App** (Version läuft, Laufzeit, IP, Letzter
  Neustart, Safe-Mode, Neustart-Knopf – nicht bei geschützten Geräten), gleiche `identifiers` wie
  das App-Gerät → M5 (`ha`-Baustein im Gerät) hängt eigene Entitäten an dasselbe HA-Gerät.
- **logs:** `node.log(SyLevel, fmt, …)` → Serial + `…/dev/log` (`L|s|text`), Ringpuffer 16 Zeilen
  bis MQTT steht, max. 10 Zeilen/s, verworfene werden gezählt. App: Ring 500 je Gerät, letzte
  2000–4000 Zeilen in `logs/<gerät>.log`, Live-Ansicht „Gerät live“ im Arbeitsplatz.
- **MQTT für Geräte** (Entscheidung Anwender 2026-12-02): eigener Geräte-Benutzer, Passwort als
  `!secret`, Broker-Adresse = IP von HA (Einstellungen). Wird in die Firmware gebaut.
- **Mehrere Instanzen am Broker:** Verfügbarkeit je Instanz `sketchyard/app/<id>/status`,
  Meldung `sketchyard/instance` (retained). Eine Nicht-HA-Instanz wird passiv, sobald eine
  HA-Instanz da ist (liest Gerätemeldungen, meldet nichts an HA, bedient keine HA-Befehle);
  Schalter „trotzdem melden“ für Entwicklung.
- **Gerätekarte:** „LÄUFT vX“ nur bei Meldung vom Gerät (status oder mDNS), sonst „GEFLASHT vX“;
  Safe-Mode, letzter Neustart mit Stelle, Hinweis bei Rollback (gemeldet ≠ geflasht).
- **Projektvorlage** mit Bibliothek (`node.begin()/loop()`, Bausteine automatisch an), für Boards
  ohne Bausteine ohne Bibliothek; Modul `net` entfällt.

## Umsetzung Meilenstein 4b „USB-Flash im Browser“ (0.4.0)

- **Aufteilung:** Der Server macht den Plan (welche Datei an welche Adresse), prüft Schutz und
  Board-Optionen wie beim OTA und führt eine Aufgabe „USB-Flash im Browser“; der Browser schreibt
  über Web Serial und meldet Log, Fortschritt und Ergebnis an die Aufgabe. Erfolg → „geflasht“,
  Fehler → „läuft/geflasht“ bleibt wie vorher. Der alte Weg „am Server-Rechner“ bleibt (ohne HA).
- **ESP32/ESP8266:** esptool-js 0.7.1 (Apache-2.0) lokal gebündelt. ESP32: Bootloader (Adresse je
  Chip), Partitionstabelle 0x8000, App an `factory`/`ota_0` aus der Tabelle, `otadata` leeren →
  erste App startet; **NVS bleibt** (kein `merged.bin`). Falscher Chip → nichts schreiben, normal
  neu starten. Neustart selbst gemacht: esptool-js setzt RTS beim Hard-Reset nie; USB-Serial-JTAG
  (C3/S3/C6/H2) bleibt nach RTS-Reset im Download-Modus → RTC-Watchdog-Reset wie esptool.py.
- **Pico/Pico2 (arduino-pico):** 1200-Baud-Reset → Laufwerk RPI-RP2/RP2350 → `.uf2` im
  Speichern-Dialog dorthin (File System Access API, zweiter Klick nötig). **Nicht PICOBOOT/WebUSB:**
  braucht unter Windows einen eigenen Treiber (Zadig). Board ohne arduino-pico-Programm: BOOTSEL
  halten, anstecken, „Board ist schon im BOOTSEL-Modus“. RP2350-UF2 beginnen mit einem
  „absolute“-Block (Erratum E10) → Family-Prüfung nimmt den ersten echten Block. Windows meldet beim
  1200-Baud-Öffnen oft einen Fehler, obwohl der Reset klappt → wird ignoriert.
- **AVR:** eigener STK500v1- (Optiboot, alter Nano-Bootloader) und STK500v2-Code (Mega/wiring),
  Signatur-Prüfung, Seiten schreiben + zurücklesen. Synchronisieren wie avrdude: je Versuch ein
  Sync mit langer Wartezeit, sonst Reset – schnelle Syncs lassen Optiboot ins alte Programm springen.
- **Grenzen:** nur mit Web Serial (Chrome, Edge, Firefox ab Mai 2026 – erkannt an der Funktion,
  nicht am Namen) und sicherem Kontext (https oder localhost); sonst Hinweis + Firmware-Download.
  **HA-Ingress:** das iframe des HA-Panels erlaubt nur `fullscreen` → kein Web Serial → Knopf
  „Sketchyard in neuem Tab öffnen“ (gleiche Ingress-Adresse, HA-Anmeldung gilt dort).
- **Tests:** Web-Serial-Adapter für Node (`tools/test/webserial-node.ts`) lässt denselben Code an
  echten Boards laufen (`usbflash-real.ts`): ESP8266, ESP32-C3 (geschützt), Nano/ENC28J60, Pico2
  (Reset- und BOOTSEL-Weg), falsches Board in beide Richtungen. Klicktest in Edge/Firefox durch den
  Anwender (Auswahl, Abbrechen, Kabel ziehen, geschützt, Firefox).

## Umsetzung Meilenstein 5 „Baustein ha“ (0.5.0)

- **Eigener Code (MIT):** ArduinoHA steht unter AGPL-3.0 → nichts übernommen, nur ähnliche Namen.
  Gleiches Schema (Discovery-Topic, unique_id `<gerät>_<schlüssel>`, optional nur Schlüssel wie
  `setExtendedUniqueIds(false)`) → Umstieg ohne neue IDs, HA behält Namen, Räume, Verlauf.
- **Wenig RAM:** Discovery wird gestreamt (Länge zählen, dann über 64-Byte-Puffer schreiben) und
  schrittweise im `loop()` gesendet. Gemessen mit 70 Entitäten: ESP32-C3 +24 KB Flash / +5 KB RAM,
  ESP8266 +11 KB / +8 KB, Pico2 +21 KB / +6 KB; Mega standalone (`SketchyardHA.h`) 15 Entitäten
  32 KB / 2,8 KB RAM.
- **Startwert vs. Wiederherstellen:** `setCurrentState` = Startwert (ein gespeicherter Wert vom
  Broker ersetzt ihn), `setState` = echter Wert (gewinnt). Start erst nach dem OTA-Fenster, nie im
  Safe-Mode; HA-Neustart (`homeassistant/status`) → alles neu gemeldet.
- **Fremde Topics:** `subscribe()` (Platzhalter, nach Neuverbindung neu abonniert), `onMessage()`,
  `publishTo()`, `onConnected()`. **Feste MAC** `SY_ETH_MAC` (Text) nur über die Gerätedefinition.
- **Fehler gefunden und behoben (Pico):** `Update.write(client)` von arduino-pico liest die ganze
  Firmware ohne Rückruf → > ~8 s Übertragung = Watchdog-Reset. Ein Timer füttert den Watchdog nur,
  solange Daten ankommen; 30 s Stillstand → Neustart mit alter Firmware. Getestet: 475 KB per OTA,
  Sender hängt bei 40 % → Gerät kommt allein zurück. Dabei in der App gefunden: der OTA-Sender
  wartete ewig, wenn das Gerät mitten drin neu startet → jetzt Abbruch mit Meldung.
- **Prüfwerkzeuge:** `tools/test/ha-check.ts` (verhält sich wie HA), `ha-compare.ts`
  (Discovery mitschneiden, Zwilling vergleichen, Einstellwerte beim Umzug übernehmen).
- **Vitocal-Umstieg:** Zwilling auf Test-Pico2 gegen Testbroker (unique_id 1:1, Parameter nach
  Neustart wieder da); der echte Umstieg folgt nach Vergleich mit dem HA-Broker und Freigabe.

## Offene Punkte

- Logs ohne Geräte-Bibliothek: Serial über Netzwerk ist nicht allgemein möglich → nur mit Bibliothek?
- USB am HA-Host (Durchreichen in die Proxmox-VM) zusätzlich zu Web Serial – lohnt sich das?
  (Web Serial im neuen Tab deckt den Alltag ab; offen bis jemand es braucht.)
- Eingebettete Dateipfade (`__FILE__` in Bibliotheken) machen Firmware je nach Ablageort ein paar
  Bytes größer/anders (Vitocal: +112 Bytes). `-ffile-prefix-map` erst ab gcc 8 → je Toolchain.
- Installation über GitHub (App-Repository): Image vorgebaut (GitHub Actions → ghcr.io) statt
  Bauen auf dem HA-Host – beim ersten Release entscheiden.
- ESP32-S2/S3 mit ULP-Code (RISC-V-Koprozessor) könnte zusätzliche Werkzeuge brauchen →
  dann `all_tools: true`; beobachten.
- Projekt-Import aus HA heraus (Ordner-Pfad gibt es dort nicht) → ZIP oder Sicherung; Git-Import
  der Projekte noch offen (mit Projekt-Git-Verlauf, Meilenstein 6).
- Firmware-Stände enthalten eingebaute Passwörter (WLAN/OTA) – Download-Links nur in der App, nie
  weitergeben; Sicherung ohne Secrets lässt sie weg.
