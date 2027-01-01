# Anforderungen Sketchyard

Stand: 1.3.0. Abgeleitet aus README, CHANGELOG, Code und bisherigen Entscheidungen. Mit **(Annahme)** markierte Punkte sind noch nicht vom Anwender bestätigt.

Diese Datei ist öffentlich: keine Namen echter Geräte, keine Adressen, Anschlüsse oder Zugangsdaten.

## A1 Grundsätze

- A1.1 Sketchyard baut und flasht normale Arduino-Sketches in C++. Alle Hilfen (Pin-Tabelle, Bausteine, Assistenten) sind freiwillig, der Editor geht immer ohne sie.
- A1.2 Die App ändert Code des Anwenders nur auf Knopfdruck und zeigt vorher den Unterschied.
- A1.3 Oberfläche, Gerätetexte und Doku gibt es vollständig in Deutsch und Englisch (`i18n-check` und `docs-check` ohne Fehler).
- A1.4 Die Oberfläche ist am PC und bei 360 px Breite bedienbar, ohne seitliches Scrollen der Seite. **(Annahme: 360 px)**
- A1.5 Was nicht an echter Hardware getestet ist, steht im CHANGELOG oder in der Doku ausdrücklich als nicht getestet.

## A2 Bauen und Flashen

- A2.1 Jede unterstützte Platine erfüllt alle Punkte in `docs/board-checklist.md`, auch das Flashen vom Android-Handy per USB in Chrome. Ausnahmen stehen dort.
- A2.2 Beim Flashen per USB meldet die App erst dann Erfolg, wenn das Ergebnis geprüft ist (z. B. Prüfsumme beim ESP).
- A2.3 Nach dem ersten Flashen gehen Updates über das Netzwerk. Startet eine neue Firmware nicht richtig, greifen je nach Plattform Safe Mode, Watchdog oder Rückfall auf die alte Version.
- A2.4 Geschützte Geräte lassen sich nur nach Eintippen des Gerätenamens flashen.
- A2.5 Versionen von Core, Bibliotheken und Geräte-Bibliothek sind je Gerät festgelegt und ändern sich nur durch den Anwender.
- A2.6 Vor jeder Veröffentlichung läuft die Build-Matrix (`tools/test/lib-matrix.mjs`) über alle Bausteine und Schalter ohne Fehler.
- A2.7 Bringt die App eine neuere Geräte-Bibliothek mit Änderungen für ein Gerät, zeigt sie das bei diesem Gerät an und nennt die Änderungen. Maßgeblich ist die Bibliothek, die auf dem Gerät läuft. Der Anwender entscheidet beim Installieren, ob das Gerät sie bekommt. Schlägt der Bau fehl, bleibt die festgelegte Version.
- A2.8 Verlauf: Eine leere oder unlesbare Branch-Datei gilt immer als beschädigt, auch wenn ein anderes Git-Programm die Branches gepackt hat (`git gc`). Die Reparatur meldet sich und stellt den neuesten eigenen Eintrag her. Fremde Einträge aus `git fetch` nimmt sie nur, wenn es keine eigenen gibt.
- A2.9 Ein ESP32 mit ESPHome lässt sich aus der App per OTA auf Sketchyard umstellen. Der Anwender wählt das im Flash-Dialog ausdrücklich. Das ESPHome-Passwort dient nur zur Anmeldung, wird nicht gespeichert und steht in keinem Protokoll. Die App meldet erst dann den fertigen Umstieg, wenn sich die neue Firmware gemeldet hat und danach ohne Unterbrechung online bleibt (mindestens 90 s, beim LoRa-Gateway länger als dessen Prüf-Frist), und sagt es, wenn das Gerät zu ESPHome zurückgekehrt ist oder sich nicht meldet.

## A3 Geräte-Bibliothek und Home Assistant

- A3.1 Entitäten erscheinen über MQTT Discovery. Nach einem Neustart von Gerät oder Broker stimmen Zustand und Verfügbarkeit wieder, ohne Zutun.
- A3.2 Auf dem ESP32 (ohne Tiefschlaf) läuft `loop()` weiter, wenn der Broker fehlt.
- A3.3 Gespeicherte Werte (Persist) bleiben in späteren Versionen lesbar. Das Format ist seit 1.0 fest.
- A3.4 Geräte mit älterer Bibliothek laufen mit einer neueren App unverändert weiter.
- A3.5 Aufräumen verwaister Einträge entfernt nur Einträge des gewählten Geräts, nie die anderer Geräte.
- A3.6 Der Hotspot eines Geräts ist nie offen, ohne Passwort wird nicht gebaut.

## A4 LoRa

- A4.1 Alle Pakete sind verschlüsselt und signiert (AES-CCM), wiederholte Pakete werden abgelehnt.
- A4.2 Sendezeit und Leistung bleiben in den Grenzen von EU868, auch in Tests.
- A4.3 Nach einem Ausfall des Brokers fordert das Gateway fehlende Einträge selbst nach, auch wenn es zwischendurch neu gestartet wurde. Dasselbe gilt für ein Funkgerät, das schon lief, bevor das Gateway es zum ersten Mal gehört hat.
- A4.4 Ein Befehl aus Home Assistant ist bei gutem Empfang (SF7, Band mit 10 %, bis zu 3 wache Funkgeräte) in höchstens 10 Sekunden am Funkgerät ausgeführt, wenn es wach ist. Das gilt, wenn Gateway und Funkgerät die Geräte-Bibliothek 1.3.0 oder neuer haben; sonst kommt der Befehl mit dem nächsten Paket des Funkgeräts an.
- A4.5 Der Sketch eines Gateways kann lesen, welches Funkgerät zuletzt gehört wurde, mit Name, Empfang und Alter (z. B. für ein Display).
- A4.6 Der Abstand, in dem ein Funkgerät nach Befehlen fragt, ist je Gerät einstellbar (Standard 5 Sekunden, 0 = aus). Die Abfragen brauchen höchstens ein Viertel der erlaubten Sendezeit des Geräts, die Bestätigungen dafür höchstens 40 % der Sendezeit des Gateways. Reicht das nicht, wird der Abstand von selbst länger.
- A4.7 Das Gateway wiederholt einen Befehl, bis das Funkgerät ihn bestätigt oder seine Gültigkeit abgelaufen ist (einstellbar am Gateway, Standard 60 Minuten, 0 = ohne Grenze). Danach zählt er als verloren. Zu jeder Entität gilt nur der neueste Befehl, und jeder Befehl wird höchstens einmal ausgeführt. Ein abgelaufener Befehl wird nicht mehr gesendet. Startet das Gateway neu, gehen wartende Befehle verloren. Startet das Funkgerät neu, wird ein schon gesendeter, unbestätigter Befehl nicht wiederholt (er könnte ausgeführt sein) und zählt als verloren.
- A4.8 Je Funkgerät ist einstellbar, dass Home Assistant einen Befehl sofort als neuen Zustand zeigt (Schalter springt nicht zurück). Den echten Zustand meldet das Gerät spätestens alle 5 Minuten erneut. Für Tore, Rollläden und Schlösser gilt das nie. Standard: aus.
- A4.9 Die Abfragen schreiben nicht in den Flash des Gateways. Trotzdem wird nach einem Neustart des Gateways kein mitgeschnittenes Paket als Anlass für einen Befehl angenommen. Bekannte Abweichung: O19.
- A4.10 Ein Gateway oder Funkgerät mit älterer Geräte-Bibliothek arbeitet mit einem neueren zusammen wie bisher.

## A5 Sicherheit

- A5.1 Secrets werden in Oberfläche, Protokollen, Projekt-Paketen und der KI-Schnittstelle nie im Klartext ausgegeben, außer der Anwender lässt sie sich selbst anzeigen.
- A5.2 Ein Import mit einem MQTT-Passwort im Klartext wird abgelehnt, erlaubt ist nur `!secret`.
- A5.3 Die KI-Schnittstelle (MCP) geht nur mit Schlüssel. Sie kann nichts löschen, Flash-Anfragen müssen eigens erlaubt sein.
- A5.4 Ändernde Anfragen von fremden Webseiten werden abgewiesen.

## A6 Veröffentlichung

- A6.1 `npm test`, `npm run check`, `npm run build` und die Host-Tests der Bibliothek laufen ohne Fehler.
- A6.2 Das Release-Paket enthält nur versionierte Dateien und bekannte Build-Ergebnisse, sonst bricht das Packen ab.
- A6.3 Repository und Paket enthalten keine Zugangsdaten, privaten Adressen, Gerätenamen oder persönlichen Pfade.
- A6.4 Nach der Veröffentlichung wird geprüft: Tag, Release-Dateien, Docker-Image und Webseite haben dieselbe Version.
- A6.5 arduino-cli wird nur als eigenes Programm aufgerufen. Fremde Bestandteile stehen in `THIRD_PARTY.md`.

## Offene Punkte

Noch nicht getestet:

- O1 LoRa über Funk: mehrere Funkgeräte an einem Gateway, und das Fortsetzen eines halb gesendeten Eintrags im nächsten Wachzyklus (nur simuliert). Fortsetzen der Discovery mit ganzen Einträgen und der Mindestabstand von 30 Minuten zwischen Nachforderungen sind über Funk getestet.
- O2 Arduino Due, nativer USB-Port: Auswahl des Bootloaders im Browser und Flashen am Handy. Reset, Schreiben, Prüfen und Neustart sind am Board getestet.
- O17 Umstieg von ESPHome per OTA (A2.9): an einem ESP32-S3 als LoRa-Gateway getestet (auch Rückkehr zu ESPHome bei falschem WLAN), andere ESP32-Typen noch nicht.

Bekannte Schwächen:

- O15 SY_WATCH: Dass das Gerät die Anfrage der App vor der Online-Meldung abonniert, sichert der automatische Test nur über die Reihenfolge im Quelltext ab, nicht im Ablauf (am ESP32-C3 geprüft).
- O16 LoRa mit Tiefschlaf: Ein Eintrag für Home Assistant gilt auch dann als gesendet, wenn der Funk ihn nach 3 Versuchen verloren hat oder das Gateway mitten darin neu gestartet ist. Er fehlt dann bis zum Befehl `discovery` oder einem Neustart des Geräts.
- O18 LoRa: Starten zwei Funkgeräte fast gleichzeitig, können Einträge für Home Assistant in der Funkkollision verloren gehen (über Funk beobachtet, Ursache noch nicht nachgewiesen). Sie fehlen dann bis zum Befehl `discovery` oder einem Neustart des Geräts.
- O19 LoRa (A4.9): Ein Messwert, den das Gateway nie empfangen hat (es war aus), kann mitgeschnitten und nach dem Neustart abgespielt werden. Das Gateway sendet darauf einen wartenden Befehl. Im Test ging der Befehl nicht verloren und wurde genau einmal ausgeführt. Für Abfragen gilt das nicht.
- O6 Pico 2: Zählerstände seit dem letzten Speichern gehen bei Absturz oder Watchdog verloren. Eine Lösung braucht Versuche mit einem echten Pico 2.

Ideen für später, nicht beauftragt:

- O8 Pico W mit W5500: Rückfall von LAN auf WLAN. Zurückgestellt, weil keine passende Hardware zum Testen da ist.
- O9 LoRa: mehrere Gateways.
- O10 Arduino Due: USB-Host, CAN, DAC.
- O11 Mehrere Broker, Webserver in der Bibliothek, Discovery-Schlüssel auf AVR im Flash statt im RAM.
- O12 Infrarot empfangen und senden als Baustein.
