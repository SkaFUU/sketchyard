# Baustein ota

Updates übers Netz – und das Sicherheitsnetz, das ein Gerät erreichbar hält, wenn neue Firmware Unsinn macht.

Geräte-Panel → Reiter **Bausteine** → *OTA + Safe-Mode*. Neue Geräte haben ihn eingeschaltet.

## Was bei jedem Start passiert

1. `node.begin()` setzt alle Ausgänge der Pin-Tabelle in den Ruhepegel.
2. **OTA-Fenster:** In den ersten **30 s** laufen nur Netzwerk und OTA – dein Code in `setup()` nach `node.begin()` hat noch nicht begonnen. So kannst du eine Korrektur flashen, auch wenn dein Code gleich am Anfang hängt.
3. Dann läuft dein Code.

| Einstellung | Bedeutung | Standard |
|---|---|---|
| `window_s` | Länge des OTA-Fensters in Sekunden | 30 |
| `watchdog_s` | Neustart, wenn `loop()` so lange nicht zurückkommt | 8 |
| `safe_boots` | Fehlstarts hintereinander bis zum Safe-Mode | 3 |

Ein Start gilt als **Fehlstart**, bis das Gerät 60 s mit Netzwerk gelaufen ist. Nach `safe_boots` Fehlstarts bleibt es im **Safe-Mode**: Dein Code läuft nicht, alle Ausgänge bleiben im Ruhepegel; Netzwerk, Status und OTA laufen. Eine korrigierte Version flashen – oder im Arbeitsplatz **Normal starten** klicken, um es noch einmal zu versuchen.

Der Neustart nach langer Zeit ohne Netz zählt nicht als Fehlstart – ein Router-Ausfall bringt das Gerät nicht in den Safe-Mode. Einen bestehenden Safe-Mode beendet er aber auch nicht – der endet nur mit **Normal starten**, dem Neustart-Befehl, Aus- und Einstecken oder einer neuen Firmware.

**ESP32:** Stürzt eine neue Firmware ab, bevor sie 60 s mit Netzwerk lief, startet der Bootloader wieder die vorige (Rollback).

## Flashen

- In der App: **Bauen**, dann **Flashen**. Adresse und Passwort: Geräte-Panel → Reiter **Definition** → OTA (`<gerät>.local` geht in den meisten Netzen).
- Aus Home Assistant: Die Entität **Firmware** bietet *Installieren* an, wenn der letzte Build neuer ist als die laufende Version – mit denselben Prüfungen wie in der App.
- **Geschützte** Geräte (Rollläden, Heizung …): Flashen nur in der App nach Eintippen des Gerätenamens; Home Assistant zeigt die Version, bietet aber kein *Installieren*.

Das OTA-Passwort kommt aus der Gerätedefinition (`ota: password: !secret ota_password`); der Sketch bekommt es automatisch als `SKETCHYARD_OTA_PASSWORD`.

Während eines Updates gehen alle Ausgänge der Pin-Tabelle in den Ruhepegel und Impulszähler werden in den Flash gesichert. Nach dem Update startet das Gerät mit der neuen Firmware.

## Im Code

| Aufruf | Bedeutung |
|---|---|
| `SY_MARK("filling")` | eine Stelle merken – nach einem Watchdog-Reset zeigt *Letzter Neustart* sie an, z. B. `watchdog (filling)` |
| `node.feed()` | den Watchdog füttern, wenn etwas einmal länger dauert |
| `node.safeMode()` | true im Safe-Mode (dein Code läuft dann nicht – nur in Modulen nützlich, die auch andere Sketche nutzen) |
| `node.resetReason()`, `node.lastMark()` | Grund des letzten Neustarts und die letzte Marke |
