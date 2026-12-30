# FAQ

## Warum nicht einfach ESPHome?

ESPHome ist hervorragend, wenn ein Gerät aus Komponenten besteht, die ESPHome schon hat – dann nimm ESPHome. Wird die Logik länger (eine Schrittkette, ein Rollladen mit Laufzeit und Verriegelung, ein eigenes Protokoll), schreibt man am Ende C++ in YAML-Lambdas. Sketchyard fängt von der anderen Seite an: Der Sketch gehört dir, normales Arduino-C++, und die Bibliothek bringt mit, was ESPHome einem schenkt – Netzwerk, OTA, Safe-Mode, Status, Logs, Entitäten. Du kannst jede Arduino-Bibliothek nutzen und den Code jederzeit in die Arduino-IDE oder PlatformIO mitnehmen.

## Kann ich ein Gerät per OTA von ESPHome oder Tasmota umstellen?

Ja. ESP32-Builds laufen im DIO-Modus, damit funktioniert die Firmware mit jedem Bootloader – auch mit dem,
den ESPHome oder Tasmota auf dem Gerät hinterlassen hat (ein OTA-Update tauscht den Bootloader nicht).
Am Gerät geprüft mit ESP32-S3 und ESP32-C3; auf dem klassischen ESP32 ist DIO ebenfalls Standard, dort aber
nicht am Gerät geprüft.
Baust du außerhalb der App (Arduino IDE, arduino-cli mit der `sketch.yaml` aus dem Build-Ordner), steht
`FlashMode=dio` schon in der FQBN. Hat das Board kein solches Menü, steht in der `sketch.yaml` ein Hinweis –
dann mit den dort genannten `--build-property`-Werten bauen, sonst läuft die Firmware hinter einem ESPHome- oder Tasmota-Bootloader nicht.

**Von ESPHome (nur ESP32):** So geht es aus der App, ohne USB-Kabel:

1. Gerät in Sketchyard anlegen, mit WLAN und MQTT. Unter **OTA-Adresse** die IP eintragen, die das Gerät jetzt mit ESPHome hat.
2. **Installieren** → **Übers WLAN (OTA)**. Im Dialog **Auf dem Gerät läuft noch ESPHome** anhaken und das OTA-Passwort aus der ESPHome-Konfiguration eingeben. Es dient nur zur Anmeldung und wird nicht gespeichert.
3. Sketchyard wartet, bis sich die neue Firmware meldet und danach gut 2 Minuten ohne Unterbrechung online bleibt, beim LoRa-Gateway gut 6 Minuten. Erst dann ist der Umstieg fertig. Schaltet das Gerät auf ESPHome zurück, steht das im Protokoll. Ein Gerät mit dem Baustein sleep hält Sketchyard in dieser Zeit wach. Startet die neue Firmware nur im Safe Mode, meldet Sketchyard das als Fehler; dazu braucht das Gerät den Baustein status.

Der Rückfall auf ESPHome hängt vom Bootloader auf dem Gerät ab. Verlass dich bei schwer erreichbaren Geräten nicht darauf: Probiere die Firmware vorher an einem gleichen Board am Tisch und halte ein USB-Kabel bereit.
Den ESP8266 stellst du einmal per USB um. In Home Assistant entstehen neue Entitäten, die von ESPHome löschst du danach selbst.

## Warum MQTT und keine native API?

Die MQTT-Discovery von Home Assistant ist eine dokumentierte, stabile Schnittstelle. Sie geht mit jedem Board (sogar einem Arduino Mega mit Ethernet-Shield), braucht keine eigene Integration in Home Assistant, und andere Werkzeuge können dieselben Daten lesen. Der Preis ist ein Broker: in Home Assistant die App **Mosquitto broker** plus die MQTT-Integration – siehe [Erste Schritte](getting-started.html#broker). Sketchyard findet den Broker selbst; Geräte melden sich mit einem eigenen Benutzer an.

## Ändert Sketchyard meinen Code?

Nein. Erzeugte Dateien (`sketchyard_config.h`, `sketchyard_io.h`) liegen im Build-Ordner. Helfer wie **+ Modul** zeigen die Änderung zuerst und schreiben erst auf Klick.

## Kann ich vorhandene Sketche und Bibliotheken nutzen?

Ja. Jede Bibliothek aus dem Arduino-Bibliotheksverwalter, als ZIP oder aus Git, in fester Version je Gerät. Vorhandene Sketche werden unter *Projekte* importiert; die Bausteine sind freiwillig.

## Geht das ohne Home Assistant?

Ja, als lokale Web-App (Node.js 22 oder neuer) unter Windows oder Linux – siehe [README](https://github.com/SkaFUU/sketchyard#readme). Für Entitäten braucht es trotzdem einen MQTT-Broker.

## Welche Browser können per USB flashen?

Chrome, Edge und ein aktueller Firefox (Web Serial), über HTTPS oder localhost – auch im Home-Assistant-Fenster. Am Android-Handy Chrome über HTTPS (WebUSB, [Flashen vom Handy](phone-flash.html)). Safari kann es nicht: die Firmware-Datei herunterladen (Reiter **Firmware**) und mit einem anderen Werkzeug flashen.

## Der Browser zeigt mein Board nicht an

- Ein USB-**Daten**kabel nehmen – viele Kabel laden nur.
- Windows: Boards mit CH340- oder CP210x-Chip brauchen den Treiber des Chip-Herstellers.
- ESP32 ohne Auto-Reset: *BOOT* halten, *RESET* drücken, *BOOT* loslassen, dann flashen.
- Pico: beim Anstecken *BOOTSEL* halten.
- Ein anderes Programm (serieller Monitor der Arduino-IDE, ein anderer Tab) hält die Schnittstelle vielleicht fest.

## Mein Sensor zeigt „nicht verfügbar“

Der Sensor hat dreimal hintereinander nicht geantwortet. Verdrahtung und Pull-up prüfen (DS18B20: 4,7 kΩ von DATA nach 3,3 V), den Pin in der Pin-Tabelle und – bei I2C – die Adresse (ein I2C-Scanner-Sketch hilft). Sobald er wieder antwortet, kommt der Wert von selbst zurück.

## Das Gerät ist nach dem Flashen offline

30 s warten ([OTA-Fenster](block-ota.html)). Taucht es dann nicht auf: **Log → Gerät live** öffnen, oder USB anstecken und die serielle Ausgabe ansehen (115200 Baud). Falsche WLAN-Daten? *WLAN über USB einrichten* oder den *WLAN-Notfall-Hotspot* einschalten ([network](block-network.html)).

## Kann ich Geräte gefahrlos flashen, die echte Lasten schalten?

Als **geschützt** markieren: Flashen braucht dann den in der App eingetippten Gerätenamen, und Home Assistant bietet kein *Installieren*. Während OTA und im Safe-Mode gehen alle Ausgänge der Pin-Tabelle in den Ruhepegel. Ein Flashen startet das Board trotzdem neu – Updates dann planen, wenn ein Neustart unkritisch ist. Ausgänge, die beim Hochfahren nicht einschalten dürfen, brauchen einen Widerstand in ihren Ruhepegel (die Firmware steuert die Pins erst ab `node.begin()`).

## Wie viel Speicherplatz braucht es?

Es werden nur die Teile der Toolchain geladen, die deine Boards brauchen (z. B. klassischer ESP32: etwa 1,7 GB statt 7 GB). Sie sind von Home-Assistant-Backups ausgenommen und werden bei Bedarf neu geladen.

Platz für ein Gerät freigeben: Gerät → **⋯** → **Build-Dateien leeren …**. Nur die Build-Dateien verschwinden; der nächste Build übersetzt alles neu und dauert länger. Gespeicherte Firmware-Versionen bleiben, der Weg zurück geht also weiter. Nicht möglich, solange das Gerät gebaut oder geflasht wird.

## Kann ich ein Gerät umbenennen? {#rename}

Ja, den Namen, den Sketchyard anzeigt: Gerät → **⋯** → **Umbenennen …** (im YAML: `friendly_name: Pumpe Keller`). Ein leerer Name zeigt wieder den Gerätenamen. Der Gerätename selbst (`name`) bleibt: MQTT-Topics, Netzwerkname, Home-Assistant-Einträge und gespeicherte Firmware hängen daran. In Home Assistant ändert sich dadurch nichts, ein neuer Build ist nicht nötig.

## Unter Windows bricht der ESP8266-Build ab („stdlib.h: No such file“) {#windows-path}

Unter Windows sind Pfade auf 260 Zeichen begrenzt (MAX_PATH). Die ESP8266-Toolchain legt sehr tiefe Ordner an; liegt der Datenordner schon tief (z. B. im Benutzerprofil), findet der Compiler seine eigenen Dateien nicht mehr. Lege den Datenordner auf einen kurzen Pfad, z. B. `C:\sy`, mit der Umgebungsvariable `SKETCHYARD_DATA` und starte Sketchyard neu. Docker und die Home-Assistant-App sind nicht betroffen.

## Wie stelle ich ein Gerät auf eine neuere Core-Version um? {#core-update}

Jedes Gerät behält seine Core-Version, bis du sie selbst änderst – Sketchyard stellt nie automatisch um. Unter Gerät → Definition → Board steht „neuere Version verfügbar“; mit „Core-Version ändern …“ wählst du die Version. Sketchyard baut zuerst einmal damit (Probebau). Nur wenn das klappt, wird das Gerät umgestellt; geflasht wird erst, wenn du flashst. Solange die alte Version installiert ist, bringt „Alte Version … wieder verwenden“ das Gerät zurück. Versionen mit bekanntem Problem (z. B. W5500 ab Pico-Core 6.x – betrifft nur Geräte mit W5500-Ethernet) zeigen den Grund und lassen sich nur bewusst wählen.

## Wie bekommt ein Gerät die neue Geräte-Bibliothek? {#library-update}

Mit der App kommt oft auch eine neue Version der Geräte-Bibliothek. Auf den Geräten ändert sich dadurch nichts, bis du sie neu installierst. Hat die neue Version Änderungen für ein Gerät, steht auf seiner Karte **Neue Geräte-Bibliothek** mit alter und neuer Version und was neu ist. Betreffen die Änderungen das Gerät nicht, erscheint kein Hinweis. Verglichen wird mit der Bibliothek, die auf dem Gerät läuft (gemeldet über den Baustein *status*, sonst aus der zuletzt geflashten Firmware).

*Aktualisieren* → **Neue Geräte-Bibliothek übernehmen** (angehakt) → *Installieren*. Sketchyard baut zuerst damit. Nur wenn das klappt, wird die neue Version für das Gerät festgelegt und geflasht. Ohne den Haken bleibt das Gerät bei seiner Version.

## Kann ich mehrere Geräte auf einmal aktualisieren? {#update-all}

Übersicht → **Alle aktualisieren …**: Geräte wählen, Sketchyard baut zuerst alle. Schlägt ein Build fehl, wird nichts geflasht. Danach werden die Geräte übers Netz nacheinander geflasht, nie gleichzeitig; Geräte, die offline sind, werden übersprungen. Mit *Erst ein Gerät, dann der Rest* (standardmäßig an) muss das erste Gerät nach dem Flashen zurückkommen (meldet sich, nicht im abgesicherten Modus), bevor die anderen folgen; welches Gerät zuerst kommt, kannst du wählen. Mit *Neue Geräte-Bibliothek übernehmen* bekommen die Geräte mit diesem Hinweis auch die neue Bibliothek. Solange das läuft, lassen sich seine Geräte nicht einzeln flashen (erst abbrechen); Einzel-Flashes anderer Geräte warten, bis es fertig ist. Nie in der Liste: geschützte Geräte, Geräte ohne OTA (nur USB), Boards mit HTTP-OTA (Arduino Mega & Co.) sowie LoRa-Geräte und -Gateways – die bitte einzeln aktualisieren.

## Wie gebe ich ein Projekt an jemand anderen weiter? {#package}

*Projekte → Projekt-Paket*: Projekt wählen, Geräte anhaken, *Prüfen*, dann *Paket herunterladen*. Das Paket enthält den Projektordner, die Gerätedateien, eine Lock-Datei (Core, Board, Bibliotheken je Gerät), die eigenen Bibliotheken der Geräte und auf Wunsch die fertige Firmware. **Nie im Paket:** Secret-Werte, WLAN-Daten und LoRa-Schlüssel. Steht ein Passwort wörtlich in einer Gerätedatei, wird daraus ein `!secret`-Platzhalter. Danach wird jede Datei nach allen Secret-Werten durchsucht – auch als Hex, `0x`-Liste, mit `:` getrennt oder base64 (z. B. in „Basic …“): Ein Treffer in einer Projektdatei bricht den Export ab und nennt Datei und Secret-Namen. Firmware mit eingebauten Zugangsdaten (z. B. WLAN-Geräte) bleibt draußen und wird beim Empfänger neu gebaut. Beim **Import** zeigt Sketchyard zuerst eine Vorschau und fragt fehlende Secrets ab. Ein Gerät mit gleichem Namen – auch wenn nur Groß/Klein abweicht – wird nie still überschrieben: überspringen, ersetzen oder unter anderem Namen übernehmen. Geschützte Geräte ersetzt ein Paket nie, ein Projekt mit geschützten Geräten ebenso wenig. Ersetzt du ein Projekt, löscht Sketchyard Dateien, die es nur hier gibt, erst nach deiner Bestätigung; `.git` und `build` bleiben. Secrets, die es hier schon gibt, ändert ein Paket nie. Danach baut Sketchyard jedes Gerät einmal zur Probe und installiert dabei Core und Bibliotheken. Ein Paket enthält nie den Verlauf (`.git`), ein Paket mit `.git`-Ordner wird abgelehnt.

## Kann ich auf einen früheren Stand meines Codes zurück? {#history}

Ja – **Verlauf** in der Kopfzeile des Editors. Jedes Projekt hat einen eigenen, lokalen Verlauf (Git im Projektordner, keine Git-Installation nötig, nichts wird irgendwohin geschickt). Ein Eintrag entsteht automatisch nach jedem erfolgreichen Flashen („Geflasht auf pumpe (1.4)“, immer der Stand, aus dem die Firmware gebaut wurde, auch wenn du danach weiter geändert hast) und von Hand mit **Stand merken** (Notiz freiwillig). Zu jedem Eintrag siehst du die geänderten Dateien und den Unterschied je Datei; eine Marke zeigt, welcher Stand auf welchem Gerät läuft. **Auf diesen Stand zurück** setzt die Projektdateien zurück; der aktuelle Stand wird vorher gemerkt, du kommst also immer wieder hin.

**Nie im Verlauf:** Build-Ordner, `secrets.yaml`, Dateien wie `arduino_secrets.h` oder `wifi_credentials.h`, `.env`, Schlüsseldateien und die erzeugte `sketchyard_config.h` – diese Liste ist fest, eine `.gitignore` ändert daran nichts. Vor jedem Eintrag werden alle Dateien und die Notiz nach deinen Secret-Werten durchsucht (wie beim Projekt-Paket): Ein Treffer verhindert den Eintrag, nennt Datei und Secret-Namen, und es wird nichts geschrieben. Dateien über 10 MB bleiben draußen und werden aufgelistet. Hat ein Projekt schon ein eigenes `.git` (z. B. ein geklontes Repository), zeigt Sketchyard dessen Verlauf nur an und schreibt nie hinein. Die Sicherung enthält den Verlauf; stellst du ein Projekt aus einer älteren Sicherung ohne Verlauf wieder her, bleibt der Verlauf hier erhalten. Aus dem Verlauf einer Sicherung kommen nur die gespeicherten Stände zurück – nie Hooks oder die Git-Konfiguration (die schreibt Sketchyard selbst). Spielst du so ein Projekt mit eigenem Git-Repository ein, fehlen danach dessen Remote- und Branch-Einstellungen – das ist aus Sicherheitsgründen Absicht; setze sie danach mit Git neu. Ist der Verlauf in der Sicherung unbrauchbar, zeigt die Vorschau das an und er wird nicht übernommen; ein beschädigter Verlauf hier wird beim Öffnen repariert. Geht der Verweis auf den neuesten Eintrag verloren (z. B. Stromausfall beim Schreiben), macht Sketchyard beim letzten lesbaren Eintrag weiter, statt still einen neuen Verlauf zu beginnen; fehlen ältere Einträge, sagt der Verlauf das. Vor **Auf diesen Stand zurück** prüft Sketchyard alle Dateinamen des Eintrags (auch Namen, die Windows nicht speichern kann, und Namen, die sich nur in Groß/Klein unterscheiden) – ist einer ungültig, wird nichts geändert.

## Welche Boards?

ESP32 (klassisch, C3, S3 …), ESP8266, Raspberry Pi Pico W / Pico 2 W und RP2040/RP2350-Boards mit W5500-Ethernet bekommen alle Bausteine. Ein Arduino Mega mit Ethernet-Shield bekommt Entitäten ([wie](migrate-arduinoha.html#mega)). Jedes andere Board, das arduino-cli kennt, lässt sich bauen und per USB flashen.

## Wo melde ich einen Fehler oder stelle eine Frage?

[GitHub-Issues](https://github.com/SkaFUU/sketchyard/issues). Sicherheitsprobleme bitte vertraulich: [Security Advisory](https://github.com/SkaFUU/sketchyard/security/advisories/new).

## Welche Lizenz? Gilt die AGPL für meine Firmware? {#license}

Die App (Server und Oberfläche) steht unter der [GNU AGPL-3.0](https://github.com/SkaFUU/sketchyard/blob/main/LICENSE), die Geräte-Bibliothek unter [MIT](https://github.com/SkaFUU/sketchyard/blob/main/device-lib/Sketchyard/LICENSE). Dein Sketch nutzt nur die Geräte-Bibliothek, deshalb **bleibt deine Firmware deine**: privat behalten, unter beliebiger Lizenz veröffentlichen oder Geräte damit verkaufen. Die AGPL spielt nur eine Rolle, wenn du die App selbst änderst und für andere betreibst – dann musst du ihnen den geänderten Quellcode anbieten. Ab 0.8.0 gilt für die App ein Zusatz nach AGPL §7(b): Die Namensnennung *Sketchyard by MT-Automation (Michael Thallmayer)* bleibt im Info-Bereich erhalten, auch in veränderten Fassungen ([NOTICE](https://github.com/SkaFUU/sketchyard/blob/main/NOTICE)). Versionen bis 0.6.1 sind unter MIT erschienen.