# Variablen beobachten (SY_WATCH)

Eine Live-Tabelle der Variablen deines Sketches – wie eine Beobachtungstabelle im SPS-Programm. Als schreibbar markierte Variablen lassen sich im laufenden Betrieb aus der App ändern. Neu in der Bibliothek 0.21.

## Im Sketch

```cpp
float level;                SY_WATCH(level, "Pegel");                 // nur lesen
int setpoint = 50;          SY_WATCH_RW(setpoint, "Sollwert", 0, 100); // schreibbar, 0…100
bool pumpOn;                SY_WATCH(pumpOn, "Pumpe");
char state[24] = "start";   SY_WATCH(state, "Zustand");              // Text, nur lesen
```

- Nur **globale oder `static`** Variablen (die Adresse muss gültig bleiben).
- Typen: `bool`, alle Ganzzahltypen, `float`, `double`, `char[]` (Text, nur lesen, bis 32 Zeichen angezeigt).
- `SY_WATCH_RW(var, "Name", min, max)`: das **Gerät** prüft die Grenzen und lehnt alles außerhalb ab. Für `bool`: `0, 1`.
- Namen: bis 39 Zeichen, jeder Name einmal. Höchstens 32 Variablen (`SY_WATCH_MAX`); weitere meldet das Log und zeigt sie nicht.
- In eigenen Modulen (`src/*.cpp`): `#include "../sketchyard_config.h"` und `#include <SketchyardWatch.h>`.

**Nie Passwörter, Schlüssel oder Tokens:** die Werte gehen im Klartext über MQTT.

## Welche Geräte

ESP32, ESP8266 und Pico W mit WLAN oder Ethernet, mit einem der Bausteine *logs*, *status* oder *ha* (sie bringen die MQTT-Verbindung). Nicht auf LoRa-Geräten (Sendezeit) und nicht auf AVR-Boards (Mega, Uno) – das Bauen bricht dann mit einer klaren Meldung ab.

## In der App

Arbeitsbereich → **Log** unten → **Beobachten**.

- Das Gerät sendet nur, solange die Tabelle offen ist: die App fordert 60 s an und erneuert alle 30 s. Nach dem Schließen hört das Gerät spätestens nach 60 s von selbst auf.
- Nur geänderte Werte, höchstens zweimal pro Sekunde.
- Der Punkt neben dem Namen zeigt *live*, wenn in den letzten 3 s Werte kamen.

## Wert ändern

1. **Steuern freigeben** – einmal je Sitzung (Browser-Tab) kommt eine Warnung.
2. Zahlen: Wert eingeben → **Schreiben** (Komma oder Punkt). `bool`: **TRUE** / **FALSE**.
3. Das Gerät antwortet: *gesetzt* oder *abgelehnt* (außerhalb der Grenzen, unbekannt, nur lesen).

Jede Änderung steht im Geräte-Log: `Watch: Sollwert 50 -> 70 (by Anna)`. *by* ist der Name, den die App mitschickt (HA-Benutzer, `admin` mit Passwort, `local` vom selben Rechner) – das Gerät prüft ihn nicht.

**Änderungen werden nicht gespeichert.** Nach einem Neustart beginnt der Sketch wieder mit seinen eigenen Werten. Wichtige Einstellungen gehören in den Sketch, in [persist](block-persist.html) oder als [Werte aus Home Assistant](block-ha_values.html).

## Wer darf schreiben

| Betrieb | Schreiben |
|---|---|
| Home-Assistant-App | jeder HA-Benutzer, der Sketchyard öffnen kann; *by* = HA-Benutzername |
| Docker mit Passwort (Standard) | nach dem Anmelden; *by* = `admin` |
| ohne Passwort (`SKETCHYARD_AUTH` nicht `1`, z. B. von Hand gestartet) | nur vom selben Rechner (127.0.0.1) |
| KI-Schnittstelle (MCP) | nie – `get_watch` liest nur |

Schreiben ganz abschalten:

- **Home Assistant:** Einstellungen → Apps → Sketchyard → **Konfiguration** → *watch_write* aus, App neu starten.
- **Docker:** `SKETCHYARD_WATCH_WRITE=0` in der `docker-compose.yml`, dann `docker compose up -d`.

Beobachten geht in beiden Fällen weiter.

**Docker ohne Passwort:** ein Reverse-Proxy auf demselben Rechner leitet alles von 127.0.0.1 weiter – dann darf jeder schreiben, der den Proxy erreicht. Passwort einschalten oder `SKETCHYARD_WATCH_WRITE=0` setzen. Bei normalem Port-Mapping (`6062:6062`) kommen die Anfragen aus dem Docker-Netz (z. B. 172.17.x.x), Schreiben ist dort also aus.

## Beispiel

*WatchValues* (Beispiele → Grundlagen): eine Pumpe gießt im Intervall, Lauf- und Pausenzeit lassen sich live ändern.
