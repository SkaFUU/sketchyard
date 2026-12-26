# Baustein ota

Updates übers Netz – und das Sicherheitsnetz, das ein Gerät erreichbar hält, wenn neue Firmware Unsinn macht.

Geräte-Panel → Reiter **Bausteine** → *OTA + Safe-Mode*. Neue Geräte haben ihn eingeschaltet.

## Was bei jedem Start passiert

1. `node.begin()` setzt alle Ausgänge der Pin-Tabelle in den Ruhepegel.
2. **OTA-Fenster:** In den ersten **30 s** laufen nur Netzwerk und OTA – dein Code in `setup()` nach `node.begin()` hat noch nicht begonnen. So kannst du eine Korrektur flashen, auch wenn dein Code gleich am Anfang hängt. In dieser Zeit schaltet nichts aus deinem Code: Ein Präsenzmelder oder Thermostat reagiert erst rund 30 s nach dem Start, die Ausgänge bleiben so lange im Ruhepegel. Kürzer geht mit `window_s`.
3. Dann läuft dein Code.

| Einstellung | Bedeutung | Standard |
|---|---|---|
| `window_s` | Länge des OTA-Fensters in Sekunden | 30 |
| `watchdog_s` | Neustart, wenn `loop()` so lange nicht zurückkommt | 8 |
| `safe_boots` | Fehlstarts hintereinander bis zum Safe-Mode | 3 |

Ein Neustart gilt als **Fehlstart**, wenn das Gerät davor keine 60 s mit Netzwerk gelaufen ist. Nach `safe_boots` Fehlstarts bleibt es im **Safe-Mode**: Dein Code läuft nicht, alle Ausgänge bleiben im Ruhepegel; Netzwerk, Status und OTA laufen. Eine korrigierte Version flashen – oder im Arbeitsplatz **Normal starten** klicken, um es noch einmal zu versuchen. Aus- und wieder Einstecken (Einschalten) beendet den Safe-Mode ebenfalls.

Der Safe-Mode schaltet **alle** Ausgänge ab – auch die Versorgung aus dem Hardware-Profil (Vext) und damit Display und GPS. Das ist gewollt: Ein dunkles Display kann also Safe-Mode bedeuten; *Letzter Neustart* und der Problem-Sensor im [Status](block-status.html) zeigen es.

Welcher Neustart zählt:

| Grund | Zählt als Fehlstart? |
|---|---|
| Einschalten (Strom) | nein – setzt den Zähler zurück |
| Absturz, Watchdog, Brownout (Spannungseinbruch) | ja |
| `ESP.restart()` / `rp2040.reboot()` aus deinem Code | ja – `node.restart()` nimmt, wer gewollt neu startet |
| `node.restart()`, Neustart-Befehl, nach OTA, nach neuem WLAN | nein – setzt den Zähler zurück |
| Neustart nach langer Zeit ohne Netz | nein – der Zähler bleibt; ein Safe-Mode bleibt bestehen (er endet mit **Normal starten**, Neustart-Befehl, Einschalten oder neuer Firmware) |
| Monitor öffnen (USB) und Reset-Taste | je Chip, siehe unten |

Monitor und Reset-Taste zählen nur dort nicht, wo der Chip den Grund sicher meldet:

| Chip | Monitor öffnen (USB) | Reset-Taste |
|---|---|---|
| ESP32-S3, -C3, -C6 (USB direkt am Chip) | zählt nicht (Grund „USB") | zählt nicht |
| ESP32, ESP32-S2 mit USB-Seriell-Wandler | zählt nicht (der Chip meldet es wie Einschalten) | zählt nicht |
| ESP8266 | zählt (Grund nicht sicher unterscheidbar) | zählt |
| RP2040, RP2350 (Pico) | Monitor öffnen startet nicht neu | zählt (Grund nicht sicher unterscheidbar) |

Den Rücksprung nach OTA (unten) ändert das nicht: Eine neue Firmware bleibt ungeprüft, bis sie Netz hatte – auch wenn dazwischen Monitor oder Reset-Taste neu starten.

**ESP32:** Stürzt eine neue Firmware ab, bevor sie 60 s mit Netzwerk lief, startet der Bootloader wieder die vorige (Rollback).

**LoRa-Gateway (ESP32):** Eine neue Firmware gilt erst als gut, wenn WLAN, MQTT-Broker und Funkchip gleichzeitig laufen. Schafft sie das nicht innerhalb von 5 Minuten (`SY_LORA_GW_VERIFY_S`, Standard 300), schreibt sie den Grund ins Log und startet wieder die vorige Firmware. Bis dahin nimmt das Gateway kein weiteres OTA an und ist auch per mDNS nicht sichtbar – Flashen meldet dann „Gateway prüft noch das letzte Update, bitte bis zu 5 min warten“; nach höchstens 5 Minuten noch einmal versuchen. Ist der Broker während eines Updates länger als 5 Minuten weg, fällt das Gateway deshalb absichtlich auf die vorige Firmware zurück; danach einfach noch einmal flashen. Ein Neustart (Befehl, Safe-Mode) oder Stromausfall in dieser Zeit führt ebenfalls zur vorigen Firmware.

## Flashen

- In der App: **Bauen**, dann **Flashen**. Adresse und Passwort: Geräte-Panel → Reiter **Definition** → OTA (`<gerät>.local` geht in den meisten Netzen).
- Aus Home Assistant: Die Entität **Firmware** bietet *Installieren* an, wenn der letzte Build neuer ist als die laufende Version – mit denselben Prüfungen wie in der App.
- **Geschützte** Geräte (Rollläden, Heizung …): Flashen nur in der App nach Eintippen des Gerätenamens; Home Assistant zeigt die Version, bietet aber kein *Installieren*.

Das OTA-Passwort kommt aus der Gerätedefinition (`ota: password: !secret ota_password`); der Sketch bekommt es automatisch als `SKETCHYARD_OTA_PASSWORD`.

**Passwort wechseln geht per OTA:** Secret ändern, **Bauen**, **Flashen**. Das Gerät nimmt nur das Passwort an, das in seiner laufenden Firmware steckt – Sketchyard merkt sich deshalb, welches Passwort in welchem Build steckt, meldet sich mit dem bisherigen an und überträgt die neue Firmware mit dem neuen. Bis sich das Gerät mit der neuen Firmware zurückmeldet, zeigt die Übersicht **Passwortwechsel ausstehend**; wird ein Passwort abgelehnt, versucht Sketchyard das andere bekannte. Kennt Sketchyard das Passwort auf dem Gerät nicht (z. B. vorher mit der Arduino IDE geflasht), im Flash-Dialog unter **Bisheriges OTA-Passwort (nur falls geändert)** eintragen – es dient nur zur Anmeldung. Nach einer Wiederherstellung aus der Sicherung gilt wieder nur das Passwort aus der Definition (die Zuordnung ist nicht in der Sicherung).

Während eines Updates gehen alle Ausgänge der Pin-Tabelle in den Ruhepegel und Impulszähler werden in den Flash gesichert. Nach dem Update startet das Gerät mit der neuen Firmware.

## Im Code

| Aufruf | Bedeutung |
|---|---|
| `SY_MARK("filling")` | eine Stelle merken – nach einem Watchdog-Reset zeigt *Letzter Neustart* sie an, z. B. `watchdog (filling)` |
| `node.feed()` | den Watchdog füttern, wenn etwas einmal länger dauert |
| `node.safeMode()` | true im Safe-Mode (dein Code läuft dann nicht – nur in Modulen nützlich, die auch andere Sketche nutzen) |
| `node.resetReason()`, `node.lastMark()` | Grund des letzten Neustarts und die letzte Marke |
