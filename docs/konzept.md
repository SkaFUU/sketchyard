# Sketchyard – Konzept

Stand: 2026-12-01 · Status: Meilenstein 1 umgesetzt und an echten Boards per OTA getestet;
Meilenstein 2 (HA-App, MQTT) gebaut, Installation in HA steht aus – siehe „Umsetzung …“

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
  „Per USB flashen (lokal)“ (arduino-cli upload, wenn das Board an dem Rechner steckt, auf dem
  Sketchyard läuft) und später Flashen über den Browser (Web Serial, wie ESPHome).
- **Prüfungen vor jedem Flash:** Board-Optionen passen zur Gerätedefinition; neue Firmware kann
  wieder OTA: arduino-pico mit Dateisystem, und die Firmware muss hineinpassen (OTA legt sie dort
  zwischen); ESP32 mit Partitionsschema, das OTA hat. Lehrgeld 2026-11-30: Build mit „no FS" lief,
  danach kein OTA mehr → USB. Boards ohne OTA (AVR) zeigen „nur USB“ statt eines Flash-Knopfs.
- **OTA-Anmeldung:** ESP8266, arduino-pico und ESP32 < 3.3.1 mit MD5; ESP32 ab 3.3.1 mit
  PBKDF2-HMAC-SHA256 (Rückfall auf MD5-Passwort-Hash wie `espota.py`).
- **Zurückrollen:** die letzten Firmware-Stände pro Gerät bleiben liegen → alten Stand mit
  einem Klick wieder flashen, ohne neu zu kompilieren.
- **Notfall im Browser:** [AsyncWebOTA](https://github.com/SkaFUU/AsyncWebOTA) als optionaler Baustein.

## Geräte-Bibliothek „Sketchyard" (optional)

```cpp
#include <Sketchyard.h>
#include "sketchyard_config.h"
Sketchyard node;
void setup() { node.begin(); /* eigene Initialisierung */ }
void loop()  { node.loop();  /* eigene Logik, nicht blockieren */ }
```

Bringt: Netzwerk, OTA, Watchdog, Logs, Statusmeldung (Version, Uptime, Reset-Grund), Pull-OTA.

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
- Später: ESPHome Native API (Port 6053) in der Geräte-Bibliothek als Alternative zu MQTT.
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
| 3 | Projekt-Import mit Bibliotheksvorschlag, Git-Verlauf, Firmware-Stände zurückrollen, Core-Updates pro Gerät mit Warnliste | Alltag ohne IDE |
| 4 | Geräte-Bibliothek RP2040 + W5500 (Safe-Mode, Logs, Pull-OTA); erstes Gerät umstellen | Komfort wie ESPHome-Geräte |
| 5 | MCP-Server | KI kann bauen und (mit Freigabe) flashen |
| 6 | ESP32/ESP8266 in Bibliothek, Web-Serial-Erstinstallation, clangd | Stufe 1 komplett |
| 7 | SAMD / Uno R4, Doku, erstes Release | öffentlich nutzbar |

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

## Offene Punkte

- Logs ohne Geräte-Bibliothek: Serial über Netzwerk ist nicht allgemein möglich → nur mit Bibliothek?
- USB am HA-Host (Durchreichen in die Proxmox-VM) zusätzlich zu Web Serial – lohnt sich das?
- Eingebettete Dateipfade (`__FILE__` in Bibliotheken) machen Firmware je nach Ablageort ein paar
  Bytes größer/anders (Vitocal: +112 Bytes). `-ffile-prefix-map` erst ab gcc 8 → je Toolchain.
- Installation über GitHub (App-Repository): Image vorgebaut (GitHub Actions → ghcr.io) statt
  Bauen auf dem HA-Host – beim ersten Release entscheiden.
- Geräte schützen (z. B. `protected: true` → Flashen nur mit zusätzlicher Bestätigung) für
  Geräte wie die Heizungssteuerung.
- ESP32-S2/S3 mit ULP-Code (RISC-V-Koprozessor) könnte zusätzliche Werkzeuge brauchen →
  dann `all_tools: true`; beobachten.
- Projekt-Import aus HA heraus (Ordner-Pfad gibt es dort nicht) → ZIP/Git; Git-Import der
  Projekte kommt mit Meilenstein 3.
