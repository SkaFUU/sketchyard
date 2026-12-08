# MP3-Player mit DFPlayer Mini

Ein DFPlayer Mini spielt MP3-Dateien von einer microSD-Karte und treibt einen kleinen Lautsprecher
direkt. Das Gerät spricht mit ihm über einen UART (9600 Baud) mit einem eigenen kurzen Protokoll und
wartet nie auf eine Antwort.

**Pin-Tabelle** (Gerät → Reiter E/A) – wird beim Anlegen passend zum Board ausgefüllt:

| Name | Typ | Pin (ESP32 / C3 / ESP8266 / Pico) | Einstellung |
|---|---|---|---|
| MP3 | DFPlayer | RX 26 / 6 / 14 (D5) / 1, TX 25 / 7 / 12 (D6) / 0, BUSY 4 / 3 / 13 (D7) / 2 | Startlautstärke 15 |
| TASTER | Taster | 27 / 10 / 5 (D1) / 14 | |

**Verdrahtung:**

- DFPlayer VCC an **5 V**, GND an GND, 100–470 µF zwischen VCC und GND nahe am Modul.
- Board-TX → **1 kΩ** → DFPlayer-RX. Ohne Widerstand brummt es oft, und das 5-V-Modul hängt direkt
  an einem 3,3-V-Pin.
- DFPlayer-TX → Board-RX direkt (3,3-V-Pegel).
- DFPlayer-BUSY → BUSY-Pin (optional; LOW, solange er spielt).
- Lautsprecher (4–8 Ω, max. 3 W) an SPK1 und SPK2 – nie einen davon an GND.
- Taster zwischen Taster-Pin und GND.

**SD-Karte:** FAT32, Dateien `/mp3/0001.mp3`, `/mp3/0002.mp3` … für `play(n)`; oder Ordner
`/01/001.mp3` … für `playFolder(1, 1)`. Es zählt die Nummer im Dateinamen, danach darf Text folgen
(`0001-klingel.mp3`).

**Home Assistant:** *Track* (und *Ordner*, 0 = /mp3) einstellen, dann *Play* drücken. *Lautstärke*
(0–30) und *Klang* bleiben am Gerät gespeichert. *MP3* ist an, solange er spielt. In einer
Automation: `number.set_value` auf Track, danach `button.press` auf Play.

**Im Code:** `io.MP3.play(3)`, `io.MP3.playFolder(2, 15)`, `io.MP3.stop()`, `io.MP3.toggle()`,
`io.MP3.next()`, `io.MP3.volume(20)`, `io.MP3.playing()`, `io.MP3.doneCount()`, `io.MP3.error()`.

Antwortet das Modul nach dem Einschalten nicht (TX/RX vertauscht, keine SD-Karte, keine 5 V) oder
fehlt eine Datei, steht das einmal im Log.

Bausteine: *ha* wird beim Anlegen eingeschaltet.
