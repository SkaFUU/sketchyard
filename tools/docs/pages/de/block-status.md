# Baustein status

Das Gerät meldet, was es tut – in der App und als Diagnose-Entitäten in Home Assistant. Einmal pro Minute und auf Anfrage, über MQTT (`sketchyard/<gerät>/dev/state`).

Geräte-Panel → Reiter **Bausteine** → *Status*. Neue Geräte haben ihn eingeschaltet. Braucht den Broker (*Einstellungen → MQTT für Geräte*).

## In Home Assistant

Die App legt die Entitäten am Gerät in Home Assistant an (Namen in der Gerätesprache, *Einstellungen → Sprache*):

| Entität | Inhalt |
|---|---|
| Version (läuft) | `FW_VERSION` der laufenden Firmware |
| Laufzeit | Sekunden seit dem Start |
| IP-Adresse | |
| Letzter Neustart | Grund und – nach einem Watchdog-Reset – die letzte `SY_MARK` |
| Safe-Mode | Problem-Sensor, an im [Safe-Mode](block-ota.html) |
| WLAN-Signal, WLAN-Signal (%), WLAN-Neuverbindungen | nur WLAN-Geräte |
| Chip-Temperatur | Chips, die sie messen können (ESP32-C3/S2/S3/C6, RP2040/RP2350 – nicht ESP8266 und klassischer ESP32) |
| Freier RAM | |
| Neustart | Knopf (nicht bei geschützten Geräten) |

Unabhängig von diesem Baustein hat jedes Gerät **Online**, **Firmware** (Update-Entität) und **Bauen** – die kommen von der App.

## In der App

Übersicht und Arbeitsplatz zeigen Online-Zustand, Version, Laufzeit und den letzten Neustart. **Neustart** und **Normal starten** (Safe-Mode verlassen) gehen über MQTT – sie brauchen einen Baustein mit Broker-Verbindung (status, logs oder ha).
