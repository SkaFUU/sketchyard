# Sketchyard – Konzept

Stand: 2026-11-30 · Status: Entwurf, noch kein Code

## Idee

Sketchyard ist eine Home-Assistant-App (Add-on), mit der man eigene Arduino-C++-Programme
für mehrere Geräte zentral verwaltet, kompiliert und per OTA flasht – so bequem wie ESPHome,
aber mit freiem C++ statt YAML-Komponenten.

| | ESPHome | Arduino IDE | Sketchyard |
|---|---|---|---|
| Code | YAML (+ C++-Lambdas) | freies C++ | freies C++ |
| Bibliotheken / Boards | nur unterstützte | alle | alle (über `arduino-cli`) |
| Läuft | HA-App | lokal am PC | HA-App |
| Geräteübersicht, Updates in HA | ja | nein | ja |
| Netzwerk/OTA/Safe-Mode fertig | ja | selbst bauen | Basis-Bibliothek |
| KI-Anbindung (MCP) | nein | nein | ja |

Zielgruppe: Leute mit eigener Logik (z. B. aus der SPS-Welt), Hardware, die ESPHome nicht
abdeckt (Pico + W5500, Arduino-Boards), oder bestehendem Arduino-Code.

## Bestandteile

```
HA-App „Sketchyard" (Docker, Ingress)
├─ Web-UI in der HA-Seitenleiste (eigene Optik, passend zu HA)
│   ├─ Geräteliste: online/offline, Version, Update verfügbar, Safe-Mode
│   ├─ Editor (Monaco) pro Projekt, mehrere Dateien
│   └─ Kompilieren · Flashen · Live-Logs
├─ Build: arduino-cli, Board-Pakete, Bibliotheken
│   └─ pro Projekt fixierte Versionen (sketch.yaml-Profile)
├─ Projekte als Git-Repos (Verlauf, Zurückrollen)
├─ Firmware-Server (HTTP) für Pull-Updates
├─ MQTT: Update-Entitäten + Gerätestatus in HA
└─ MCP-Server für KI-Clients

Gerät
└─ Bibliothek „Sketchyard" (Arduino-Library)
    Netzwerk · OTA · MQTT/HA-Discovery · Logs · Watchdog · Safe-Mode · Versionsmeldung
```

## Geräte-Konfiguration

Pro Gerät eine kurze YAML-Datei für das, was ESPHome sonst automatisch macht.
Daraus erzeugt die App eine `sketchyard_config.h`. Der Sketch bleibt normales C++.

```yaml
name: vitocal
board: rp2040:rp2040:wiznet_5500_evb_pico2
network: { type: ethernet, chip: w5500, cs: 17 }
mqtt: { broker: !secret mqtt_host, user: !secret mqtt_user, password: !secret mqtt_pw }
ota: { password: !secret ota_pw }
ai_flash: false        # darf ein KI-Client dieses Gerät flashen?
```

```cpp
#include <Sketchyard.h>
#include "sketchyard_config.h"
Sketchyard node;

void setup() { node.begin(); /* eigene Initialisierung */ }
void loop()  { node.loop();  /* eigene Logik, nicht blockieren */ }
```

Passwörter in `secrets.yaml` (wie ESPHome), nie im Projekt-Repo.

## Unterstützte Boards (Stufen)

| Stufe | Boards | Netzwerk | OTA | Safe-Mode |
|---|---|---|---|---|
| 1 | RP2040 / RP2350 (arduino-pico) | W5500, Pico W/2W WLAN | HTTP-Pull, espota | Watchdog-Scratch-Register |
| 1 | ESP32 | WLAN, W5500/LAN8720 | HTTP-Pull, espota | OTA-Rollback (2 Partitionen) |
| 1 | ESP8266 | WLAN | HTTP-Pull, espota | RTC-Speicher-Zähler |
| 2 | SAMD (MKR, Nano 33 IoT), Uno R4 WiFi | WiFiNINA/WiFiS3, Ethernet | JAndrassy ArduinoOTA | Zähler im Flash |
| 3 | AVR Mega + Ethernet-Shield | W5100/W5500 | eingeschränkt | nein |
| – | AVR Uno | zu wenig RAM für MQTT+Discovery+OTA | – | – |

## OTA-Strategie

- **Standard: Pull.** Die App baut die Firmware und meldet über MQTT „Version X verfügbar"
  (HA-Update-Entität). Bei „Installieren" bekommt das Gerät per MQTT die URL und lädt die
  `.bin` selbst per HTTP. Einheitlich über alle Boards, keine Rückverbindung in den Container.
- **Fallback: Push** (espota bzw. JAndrassy-HTTP) für Geräte ohne Basis-Bibliothek
  und für die Erstinstallation über Netzwerk.
- **Notfall im Browser:** [AsyncWebOTA](https://github.com/SkaFUU/AsyncWebOTA) als optionaler Baustein.

## Safe-Mode (wichtigster Baustein)

Ein Absturz direkt nach einem Update darf nie bedeuten, dass man zum Gerät muss.

1. Beim Start wird ein Bootzähler erhöht (Speicher, der einen Reset überlebt).
2. Läuft das Gerät 60 s stabil mit Netzwerk, wird er zurückgesetzt.
3. Bei 3 Fehlstarts hintereinander: Safe-Mode – nur Netzwerk, MQTT-Status und OTA,
   Anwender-`setup()`/`loop()` werden nicht ausgeführt. HA zeigt „Safe-Mode".
4. ESP32 zusätzlich: Rollback auf die vorherige Partition.

Dazu Watchdog in der Basis-Bibliothek, der während OTA weiter gefüttert wird.

## Home Assistant

- Läuft als App auf HA OS / Supervised (Ingress, `host_network`), alternativ als
  eigenständiger Docker-Container für HA-Container-Installationen.
- Kommunikation über MQTT (Mosquitto-App). Keine eigene HA-Integration nötig.
- Pro Gerät: Update-Entität, Online-Status, Safe-Mode, IP, Firmware-Version, Uptime.
- Board-Pakete liegen außerhalb des HA-Backups (`backup_exclude`), Projekte und
  Secrets werden gesichert.
- Ressourcen: ESP32-Paket ca. 2–3 GB, RP2040 ca. 1 GB → VM-Disk entsprechend.

## KI / MCP

Die App stellt einen MCP-Server bereit (Token-geschützt):

| Tool | Zweck |
|---|---|
| `list_devices` | Geräte, Status, Versionen |
| `read_file` / `write_file` / `list_files` | Projektcode |
| `compile` | Bauen, Fehler strukturiert zurück |
| `get_logs` | Live-/letzte Logs eines Geräts |
| `flash` | nur wenn `ai_flash: true`, sonst Freigabe in der UI nötig |
| `list_libraries` / `install_library` | Bibliotheken |

Damit kann ein KI-Client (z. B. Claude) Code ändern → kompilieren → Fehler beheben →
nach Freigabe flashen → in den Logs prüfen. Zusammen mit der HA-eigenen MCP-Integration
sieht die KI Messwerte und Code.

## Technik

- Backend: TypeScript / Node (Fastify), offizielles MCP-TypeScript-SDK
- Frontend: Svelte + Vite, Monaco-Editor, eigenes Design angelehnt an HA
- Build: `arduino-cli` im Container
- Geräte-Bibliothek: C++ (Arduino-Library, plattformabhängige Teile getrennt)
- Lizenz: MIT · Repo: github.com/SkaFUU/sketchyard (öffentlich)
- Orientierung am Konzept von ESPHome, kein Code und keine Optik übernommen.
  „Arduino" nur beschreibend („für Arduino-kompatible Boards"), nicht im Namen.

## Phasen

| Phase | Inhalt | Ergebnis |
|---|---|---|
| 1 | Geräte-Bibliothek für RP2040 + W5500: Netzwerk, MQTT/HA, OTA, Watchdog, Safe-Mode, Logs. Vitocal-Pico umstellen | erstes Gerät läuft auf Sketchyard |
| 2 | Container: arduino-cli, Build-API, Firmware-Server, Push-OTA, Geräteliste | Flashen ohne IDE |
| 3 | MQTT-Update-Entitäten, Pull-OTA | Updates aus HA wie ESPHome |
| 4 | MCP-Server | KI kann bauen und (mit Freigabe) flashen |
| 5 | Web-UI (Editor, Logs, Geräte) als HA-App mit Ingress | alles im Browser |
| 6 | ESP32, ESP8266, Pico W WLAN | Stufe 1 komplett |
| 7 | SAMD / Uno R4, Doku, erstes Release | öffentlich nutzbar |

## Offene Punkte

- Logs: über MQTT oder eigener TCP-Port (Telnet-artig)?
- Mehrere Projekte pro Gerät / gemeinsame Dateien zwischen Projekten?
- Erstinstallation: Gerät per USB am HA-Host (wie ESPHome) oder nur über Netzwerk?
