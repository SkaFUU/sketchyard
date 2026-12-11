# Flashen vom Handy

Mit **Chrome für Android** lässt sich ein Board direkt am Handy flashen – ohne Rechner. Das Board hängt per USB-OTG-Kabel (oder Adapter USB-C auf USB-A) am Handy. Chrome zeigt dort keine seriellen Schnittstellen (Web Serial), darum spricht Sketchyard das Board per **WebUSB** an. Das passiert von selbst, sobald die Seite am Android-Handy offen ist.

## Was du brauchst {#voraussetzungen}

- Chrome für Android (andere Browser am Handy können kein WebUSB).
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
| Boards mit CP2102/CP210x, FTDI | USB-Seriell-Wandler | geht nicht – der Browser hat dafür keinen Treiber. Vom Rechner aus flashen |
| Arduino Uno, Mega, Nano (AVR) | – | nicht unterstützt. Vom Rechner aus flashen oder die Firmware herunterladen |

Welcher Wandler auf dem Board sitzt, steht meist auf dem kleinen Chip neben der USB-Buchse.

## So geht's {#ablauf}

1. Board per OTG-Kabel ans Handy stecken.
2. Geräte-Panel → Reiter **Firmware** → **Per USB flashen** (falls gefragt: *Über den Browser*) → **Flashen starten**.
3. Chrome fragt nach dem Board – wählen. Die Erlaubnis merkt sich Chrome für dieses Board.
4. ESP: Sketchyard schreibt die Firmware und prüft sie (MD5). Klappt die erste Verbindung nicht, weil sich das Board gerade neu anmeldet, versucht es Sketchyard selbst ein zweites Mal.
   Dabei nimmt Sketchyard das Board nur von selbst, wenn es eindeutig dasselbe ist. Stecken mehrere gleiche Boards an, erscheint **Board wählen**.
   Vor dem Schreiben vergleicht Sketchyard Chip und Kennung mit dem ersten Verbinden. Passt etwas nicht, bricht es ab, ohne zu schreiben.
5. Danach geht wie am Rechner *WLAN einrichten* (Improv) über dasselbe Kabel.

## Pico am Handy {#pico}

Am Rechner wird der Pico als Laufwerk beschrieben. Am Handy geht das nicht – dort schreibt Sketchyard die Firmware direkt über die BOOTSEL-Schnittstelle des Pico (PICOBOOT):

1. **Flashen starten** und den Pico wählen. Er startet im BOOTSEL-Modus neu (1200-Baud-Reset).
2. Der Pico im BOOTSEL-Modus ist für Chrome ein anderes Gerät. **Nur beim ersten Mal** (oder wenn mehr als ein Pico im BOOTSEL-Modus ansteckt) erscheint der Knopf **Board wählen** – tippen und **RP2 Boot** (Pico) oder **RP2350 Boot** (Pico 2) wählen.
3. Sketchyard schreibt die Firmware, **liest sie zur Prüfung zurück** und startet den Pico neu.

Neuer Pico oder ein Programm ohne arduino-pico drauf? *BOOTSEL* halten, USB einstecken, dann **Flashen starten** und gleich „RP2 Boot“ / „RP2350 Boot“ wählen.

Sketchyard löscht und beschreibt nur die 4-KB-Abschnitte des Flash, die in der Firmware-Datei vorkommen; Teile davon, die die Datei nicht abdeckt, werden mit 0xFF gefüllt. Alle anderen Abschnitte bleiben unberührt. Weicht beim Zurücklesen etwas ab, bricht Sketchyard mit der Adresse ab und startet den Pico **nicht** neu – er bleibt im BOOTSEL-Modus, einfach gleich noch einmal flashen.

## Wenn es nicht klappt {#probleme}

- *Dieser Browser kann nicht per USB flashen*: kein Chrome oder keine HTTPS-Adresse (siehe oben).
- Board fehlt in der Auswahl: Datenkabel und OTG-Adapter prüfen; manche Handys schalten OTG erst in den Einstellungen ein.
- *Dieser USB-Chip … geht vom Handy aus nicht*: CP210x oder FTDI – vom Rechner aus flashen.
- ESP32 ohne Auto-Reset (auch bei CH343/CH9102, falls *Kein ESP-Chip gefunden* erscheint): *BOOT* halten, *RESET* drücken, *BOOT* loslassen, dann flashen.
- Im Log steht bei einem CH340-Board *Flash ID: 0* und *WARNING: Failed to communicate with the flash chip*: harmlos. Entscheidend ist die MD5-Prüfung am Ende (*Hash of data verified*).
- Mitten im Flashen abgebrochen (Bildschirm aus, App gewechselt): noch einmal flashen. Ein ESP startet mit der alten oder gar keiner Firmware, ein Pico bleibt im BOOTSEL-Modus – beides lässt sich einfach neu beschreiben.
