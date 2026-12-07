# Eigene Module

Ein eigenes Modul bringt eine neue Art in die Pin-Tabelle – zum Beispiel einen Sensor, den Sketchyard noch
nicht kennt. Es steht in der Auswahl der Art mit dem Zusatz *(eigenes Modul)* und funktioniert wie die
eingebauten Arten: Pin-Prüfung, Konstruktor in `sketchyard_io.h`, Home-Assistant-Entitäten.

**Ein eigenes Modul ist Code, der auf deinem Gerät läuft.** Nimm nur Module aus einer Quelle, der du
vertraust. Sketchyard prüft die Form eines Moduls, nicht was sein Code tut.

## Woher Module kommen

- **Lokal:** den Modul-Ordner in den Ordner `modules` im Sketchyard-Datenordner kopieren (der Pfad steht unter
  *Einstellungen → Über → Datenordner*), dann *Einstellungen → Eigene Module → Neu einlesen*. Der Ordnername
  muss die id des Moduls sein. In der Home-Assistant-App liegt der Ordner `modules` stattdessen im
  Konfigurationsordner der App (Samba-Freigabe `addon_configs`, siehe [Eigenes Modul in 10 Minuten](module-wizard.html)).
- **Git:** *Einstellungen → Eigene Module → Modul aus Git holen*: die Adresse (`https://…`) und der **volle
  Commit-Hash** (40 Zeichen). Ein Branch oder Tag wird nicht angenommen – das Modul bleibt genau auf diesem
  Commit, auch wenn sich das Repository später ändert. Vorher *Ich vertraue diesem Modul* anhaken. Eine
  neuere Version ist ein neues Holen mit dem neuen Hash. Nur öffentliche Repositories: eine Adresse mit
  Benutzername, Passwort oder Token wird abgelehnt. Das Holen bricht nach 50 MB oder 2 Minuten ab.
- **Assistent:** *Neues Modul …* legt ein I2C-Sensormodul aus einem Formular an, ZIP herunterladen und
  wieder hochladen geht für jedes Modul – siehe [Eigenes Modul in 10 Minuten](module-wizard.html).
- **Mitgeliefert:** Manche Arten kommen als Modul mit Sketchyard, zum Beispiel [Modbus TCP](modbus-tcp.html) und die [Sensor-Module](sensor-modules.html) (BMP180, ADS1115, MPU-6050, HC-SR04).
  Sie stehen mit der Herkunft *mitgeliefert* in der Liste, nutzen dasselbe Format und lassen sich nicht
  entfernen. Ein eigenes Modul mit derselben id wird abgelehnt.

## Was ein Modul-Ordner enthält

```
mein_sensor/
  module.json          Manifest: id, Pins, Konstruktor, Home Assistant …
  library.properties   Beschreibung als Arduino-Bibliothek (Name darf nicht Sketchyard sein)
  LICENSE              Lizenz des Moduls
  src/MeinSensor.h     die Klasse aus module.json (include)
```

`module.json` hat dieselben Felder wie die eingebauten Arten und dazu drei Pflichtfelder:

```json
{
  "id": "mein_sensor",
  "format": 1,
  "version": "1.0.0",
  "license": "MIT",
  "text": "Mein Licht",
  "title": { "en": "My light sensor", "de": "Mein Lichtsensor" },
  "group": "sensor",
  "class": "MeinSensor",
  "include": "MeinSensor.h",
  "check": "kind",
  "pins": [
    { "key": "pin", "role": "SDA", "need": "i2c", "share": "i2c" },
    { "key": "pin2", "role": "SCL", "need": "i2c", "share": "i2c" }
  ],
  "i2c": { "addresses": ["0x23"] },
  "ctor": ["{@wire}", "{@addr}", "{interval_ms=2000}"],
  "ha": { "entities": [{ "v": "l", "suffix": "", "attach": "attach" }] }
}
```

Alle Felder beschreibt die Entwickler-Doku *Module manifests* (`docs/modul-manifest.md` im Quellcode).

## Wenn ein Modul abgelehnt wird

Ein abgelehntes Modul bleibt mit dem Grund in der Liste; die anderen Module werden trotzdem geladen. Ein Gerät,
das ein abgelehntes Modul nutzt, lässt sich nicht speichern und nicht bauen, bis das Modul in Ordnung ist.
Gründe sind zum Beispiel:

- die id gehört einer eingebauten Art oder einem mitgelieferten Modul, oder zwei Module haben dieselbe id,
- `LICENSE`, `library.properties` oder der Header aus `include` fehlt,
- eine Datei heißt wie eine Datei der Sketchyard-Geräte-Bibliothek, oder die Klasse gibt es dort schon,
- ein Header heißt wie einer des Arduino-Kerns oder einer mitgelieferten Bibliothek (`WiFi.h`, `Wire.h` …),
- Verknüpfungen im Ordner, Dateinamen mit anderen Zeichen als `A-Z a-z 0-9 _ . -`, Windows-Gerätenamen wie
  `CON` oder `aux.h`, ein Punkt am Namensende, mehr als 300 Dateien oder mehr als 1 MB.

## Bauen und Entfernen

Beim Bauen wird der Modul-Ordner als Bibliothek des Geräts genutzt. Jede Änderung im Modul-Ordner ergibt eine
neue Firmware-Kennung, das Gerät wird also neu gebaut.

*Entfernen* löscht den Modul-Ordner. Solange ein Gerät das Modul nutzt, lehnt Sketchyard ab – erst bei
diesen Geräten die Art in der Pin-Tabelle ändern.
