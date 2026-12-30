# Flashen vom Handy

Mit **Chrome für Android** lässt sich ein Board direkt am Handy flashen – ohne Rechner. Das Board hängt per USB-OTG-Kabel (oder Adapter USB-C auf USB-A) am Handy. Chrome zeigt dort keine seriellen Schnittstellen (Web Serial), darum spricht Sketchyard das Board per **WebUSB** an. Das passiert von selbst, sobald die Seite am Android-Handy offen ist.

## Was du brauchst {#voraussetzungen}

- Chrome für Android. Andere Browser und die **Home-Assistant-App** können kein WebUSB – dort zeigt Sketchyard den Knopf **In Chrome öffnen** (siehe [unten](#chrome)).
- Sketchyard über **HTTPS**: Home Assistant über seine HTTPS-Adresse öffnen (Nabu Casa, eigenes Zertifikat oder Tailscale `https://…ts.net`). Bei [Docker](docker.html#usb): ein Reverse-Proxy mit HTTPS (z. B. Caddy) vor Sketchyard. Über `http://` geht es nicht.
- Ein USB-OTG-Kabel oder -Adapter und ein USB-**Daten**kabel.
- Bildschirm anlassen: Sketchyard hält ihn während des Flashens wach. Nicht zu einer anderen App wechseln, bis „fertig“ erscheint.

## Welche Boards {#boards}

| Board | USB am Board | Vom Handy |
|---|---|---|
| ESP32-C3, ESP32-S3 | USB direkt am Chip | geht (getestet) |
| ESP8266 (NodeMCU, D1 mini) | CH340 | geht (getestet) |
| Raspberry Pi Pico 2 / Pico 2 W | USB direkt am Chip | geht (getestet) |
| ESP32-C6 | USB direkt am Chip | gleicher Weg wie C3/S3, ungetestet |
| ESP32 klassisch | CH340 | gleicher Weg wie ESP8266, ungetestet |
| Raspberry Pi Pico / Pico W (RP2040) | USB direkt am Chip | geht (getestet) |
| Boards mit CH343/CH9102 (z. B. neuere ESP32-DevKits) | USB-Seriell-Wandler, meldet sich als USB-CDC | gleicher Weg wie C3/S3, ungetestet. Klappt der automatische Reset nicht: BOOT-Knopf (siehe unten) |
| Boards mit CP2102/CP210x (z. B. ESP32-DevKit V1) | USB-Seriell-Wandler (Silicon Labs) | geht (ab 0.26, eigener Treiber in Sketchyard) |
| Boards mit FTDI (FT232R, FT231X) | USB-Seriell-Wandler | geht (ab 0.26, eigener Treiber in Sketchyard) |
| Arduino Nano (Optiboot) | CH340 oder FTDI | geht (ab 0.26) |
| Arduino Uno, Mega 2560 (Original) | ATmega16U2, meldet sich als USB-CDC | geht (ab 0.26) |
| Arduino Uno/Mega-Nachbauten | CH340 | geht (ab 0.26) |
| Arduino Leonardo, Micro (ATmega32U4) | USB direkt am Chip | geht (ab 0.26). Das Board startet in den Bootloader und meldet sich als neues Gerät – beim ersten Mal fragt Chrome danach: innerhalb von 8 Sekunden das Board nochmal wählen. Zu langsam? Dann startet das Board von selbst nochmal in den Bootloader – gleich nochmal „Board wählen“ tippen |
| Arduino Due (SAM3X8E) | Programming Port (ATmega16U2) | geht (ab 0.26, getestet). Die Schnittstelle „Arduino Due Prog. Port“ wählen – das Board wird gelöscht, beschrieben und geprüft |
| Arduino Due, Native USB Port | USB direkt am Chip | geht (ab 0.26, Schreiben am PC getestet, am Handy noch nicht). Board „Arduino Due (Native USB Port)“ wählen; der Bootloader meldet sich als neues Gerät – wie beim Leonardo nochmal wählen |

Welcher Wandler auf dem Board sitzt, steht meist auf dem kleinen Chip neben der USB-Buchse.

**Due: Board vorher richtig wählen.** Beim Due löscht schon der Start des Bootloaders (1200-Baud-Reset) den ganzen Chip – noch bevor Sketchyard prüft, ob es der richtige Chip ist. Wie in der Arduino IDE: Ist versehentlich ein anderer Due gewählt, ist dessen Programm weg (es wird aber nichts Falsches geschrieben). Stecken mehrere Due an, nur den gewünschten anstecken.

Ein alter Nano-Bootloader (vor Optiboot) wird nicht unterstützt – einmal am Rechner den Bootloader neu brennen (Optiboot), danach geht auch das Handy.

## So geht's {#ablauf}

1. Board per OTG-Kabel ans Handy stecken.
2. Geräte-Panel → Reiter **Firmware** → **Per USB flashen** (falls gefragt: *Über den Browser*) → **Flashen starten**.
3. Chrome fragt nach dem Board – wählen. Die Erlaubnis merkt sich Chrome für dieses Board.
4. Arduino (AVR): Sketchyard setzt das Board zurück, spricht den Bootloader an, prüft die Chip-Signatur und schreibt die Firmware.
5. ESP: Sketchyard schreibt die Firmware und prüft sie (MD5). Klappt die erste Verbindung nicht, weil sich das Board gerade neu anmeldet, versucht es Sketchyard selbst ein zweites Mal.
   Dabei nimmt Sketchyard das Board nur von selbst, wenn es eindeutig dasselbe ist. Stecken mehrere gleiche Boards an, erscheint **Board wählen**.
   Vor dem Schreiben vergleicht Sketchyard Chip und Kennung mit dem ersten Verbinden. Passt etwas nicht, bricht es ab, ohne zu schreiben.
6. Danach geht wie am Rechner *WLAN einrichten* (Improv) über dasselbe Kabel.

## Aus der Home-Assistant-App: „In Chrome öffnen“ {#chrome}

Die Home-Assistant-App (und z. B. Firefox oder Samsung Internet) kann nicht auf USB zugreifen. Sketchyard zeigt dort den Knopf **In Chrome öffnen**. Er öffnet dieselbe Seite in Chrome:

1. **In Chrome öffnen** tippen.
2. Nur beim ersten Mal: in Chrome bei Home Assistant **anmelden** – Chrome hat eine eigene Anmeldung, die der App gilt dort nicht.
3. Weiter wie unten unter *So geht's*.

Der Knopf braucht die **HTTPS-Adresse** von Home Assistant. Ist die App über `http://` verbunden, steht statt des Knopfs ein Hinweis – über `http://` kann auch Chrome kein USB.

## Pico am Handy {#pico}

Am Rechner wird der Pico als Laufwerk beschrieben. Am Handy geht das nicht – dort schreibt Sketchyard die Firmware direkt über die BOOTSEL-Schnittstelle des Pico (PICOBOOT):

1. **Flashen starten** und den Pico wählen. Er startet im BOOTSEL-Modus neu (1200-Baud-Reset).
2. Der Pico im BOOTSEL-Modus ist für Chrome ein anderes Gerät. **Nur beim ersten Mal** (oder wenn mehr als ein Pico im BOOTSEL-Modus ansteckt) erscheint der Knopf **Board wählen** – tippen und **RP2 Boot** (Pico) oder **RP2350 Boot** (Pico 2) wählen.
3. Sketchyard schreibt die Firmware, **liest sie zur Prüfung zurück** und startet den Pico neu.

Neuer Pico oder ein Programm ohne arduino-pico drauf? *BOOTSEL* halten, USB einstecken, dann **Flashen starten** und gleich „RP2 Boot“ / „RP2350 Boot“ wählen.

Sketchyard löscht und beschreibt nur die 4-KB-Abschnitte des Flash, die in der Firmware-Datei vorkommen; Teile davon, die die Datei nicht abdeckt, werden mit 0xFF gefüllt. Alle anderen Abschnitte bleiben unberührt. Weicht beim Zurücklesen etwas ab, bricht Sketchyard mit der Adresse ab und startet den Pico **nicht** neu – er bleibt im BOOTSEL-Modus, einfach gleich noch einmal flashen.

## Wenn es nicht klappt {#probleme}

- *Diese App bzw. dieser Browser kann nicht per USB flashen*: **In Chrome öffnen** tippen (siehe [oben](#chrome)). Fehlt der Knopf: keine HTTPS-Adresse.
- Board fehlt in der Auswahl: Datenkabel und OTG-Adapter prüfen; manche Handys schalten OTG erst in den Einstellungen ein.
- Arduino: *Kein Bootloader gefunden*: noch einmal flashen; hilft das nicht, Board kurz abstecken. Alter Nano-Bootloader → siehe oben (Optiboot).
- ESP32 ohne Auto-Reset (auch bei CH343/CH9102, falls *Kein ESP-Chip gefunden* erscheint): *BOOT* halten, *RESET* drücken, *BOOT* loslassen, dann flashen.
- Im Log steht bei einem CH340-Board *Flash ID: 0* und *WARNING: Failed to communicate with the flash chip*: harmlos. Entscheidend ist die MD5-Prüfung am Ende (*Hash of data verified*).
- Mitten im Flashen abgebrochen (Bildschirm aus, App gewechselt): noch einmal flashen. Ein ESP startet mit der alten oder gar keiner Firmware, ein Pico bleibt im BOOTSEL-Modus – beides lässt sich einfach neu beschreiben.
