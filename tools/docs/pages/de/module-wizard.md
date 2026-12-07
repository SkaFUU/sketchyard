# Eigenes Modul in 10 Minuten

Der Assistent *Neues Modul* legt das Gerüst eines [eigenen Moduls](own-modules.html) für einen I2C-Sensor an:
`module.json`, Header mit Klasse, `library.properties`, `LICENSE` und `README.md`. Das Gerüst ist sofort
gültig und baut – du füllst nur noch den Teil aus, der den Sensor liest.

## 1. Anlegen

*Einstellungen → Eigene Module → Neues Modul …*

- **id:** Name der Art in der Pin-Tabelle, `a-z 0-9 _`, 2–16 Zeichen, beginnt mit einem Buchstaben. Sie darf
  keiner eingebauten Art, keinem mitgelieferten und keinem schon vorhandenen eigenen Modul gehören.
- **Titel** auf Englisch und Deutsch, je höchstens 32 Zeichen.
- **I2C-Adressen:** 1–8 Adressen von `0x08` bis `0x77` (7 Bit), mit Komma getrennt. Die erste ist die
  Vorgabe in der Pin-Tabelle.
- **Messen alle ms:** 100 bis 3 600 000, Vorgabe 10 000.
- **C++-Klasse:** leer lassen ergibt `Sy` + id (z. B. `SyBmp180`). Der Name darf nicht mit *Sketchyard* beginnen.
- **Werte:** 1–4 Messwerte. Je Wert ein Kürzel (`a-z`, 1–4 Zeichen, z. B. `t`, `p`), der Name auf Englisch und
  Deutsch, die Einheit, die Home-Assistant-Geräteklasse (z. B. `temperature`, darf leer sein) und die
  Kommastellen. Jeder Wert wird eine Entität in Home Assistant und ein Aufruf im Code (`.t()`).
- **Lizenz:** MIT, BSD-2-Clause oder BSD-3-Clause.
- **Autor:** dein Name oder Spitzname. Pflicht – er steht in `LICENSE` und `library.properties`. Sketchyard
  setzt dort nichts Eigenes ein.

Das Modul liegt danach im Ordner `modules/<id>` des Datenordners und steht gleich in der Pin-Tabelle. Es hat die
Pins SDA und SCL und teilt den I2C-Bus mit anderen I2C-Arten.

## 2. Den Leseteil füllen

Die Klasse steht in `src/<Klasse>.h`. Zwei Stellen sind mit `TODO` markiert:

- `setup()` – einmal nach dem Start (und nach Fehlern) aufgerufen, z. B. um den Sensor in einen Messmodus zu
  schalten. Braucht der Sensor nichts, bleibt `return true;`.
- `readValues(float v[])` – liest den Sensor und schreibt die Werte in `v[0]`, `v[1]` … in der Reihenfolge
  aus dem Assistenten. Gib `true` zurück, wenn alle Werte gültig sind.

Hilfen in der Klasse: `writeReg8`, `readReg8`, `readReg16` (big-endian) und `readRegs`. Ein Beispiel steht als
Kommentar im Code:

```cpp
uint16_t raw;
if (!readReg16(0x00, raw)) return false;
v[0] = raw * 0.01f;
return true;
```

**Solange `readValues()` nicht gefüllt ist, gibt sie `false` zurück.** Die Werte bleiben `NAN` und Home
Assistant zeigt die Entitäten als *nicht verfügbar* – nie eine 0. Genauso nach drei Fehlmessungen in Folge.
Ein ungültiger Wert ist immer `false` oder `NAN`, nie 0. Kein `delay()` über 10 ms: das Gerät läuft weiter, während
der Sensor misst.

Nach jeder Änderung die `version` in `module.json` und `library.properties` erhöhen, dann *Neu einlesen* und das
Gerät bauen. Die `README.md` im Modul hat eine Prüfliste für vor dem Weitergeben. Fertige I2C-Module zum Nachsehen: die mitgelieferten [Sensor-Module](sensor-modules.html) BMP180, ADS1115 und MPU-6050 (Ordner `device-lib/modules` im Repository).

## 3. Wo der Ordner `modules` liegt

- **Lokal (Windows, Linux):** im Sketchyard-Datenordner – unter Windows
  `%LOCALAPPDATA%\Sketchyard\modules`, unter Linux `~/.local/share/sketchyard/modules`. Ist `SKETCHYARD_DATA`
  gesetzt, dort. Du bearbeitest die Dateien direkt und klickst *Neu einlesen*.
- **Home-Assistant-App:** im Konfigurationsordner der App. Mit der App *Samba share* ist das die Freigabe
  `addon_configs`, Ordner `…_sketchyard/modules` (vorne steht eine Kennung des App-Repositorys). In *Studio Code
  Server* liegt er unter `/addon_configs/…_sketchyard/modules`. Ob der *File editor* ihn zeigt, hängt von dessen
  Einstellungen ab. Der Ordner gehört zur Sicherung der App. Dort bearbeiten, dann *Neu einlesen* – oder den Weg
  über ZIP nehmen.
- **Docker:** im Volume des Datenordners. Mit dem Beispiel aus [Docker](docker.html) (`./data:/data`) liegt er auf
  dem Host unter `./data/modules`. Dort bearbeiten, dann *Neu einlesen* – oder den Weg über ZIP nehmen.

## 4. Der Weg über ZIP

1. In *Einstellungen → Eigene Module* beim Modul auf **ZIP** klicken: du bekommst `<id>-<version>.zip`.
2. Auspacken, auf dem PC bearbeiten (z. B. in VS Code oder der Arduino IDE), wieder als ZIP packen. Ein
   gemeinsamer oberster Ordner im ZIP ist erlaubt.
3. **Modul hochladen (.zip)** wählen. Sketchyard prüft das ZIP genau wie einen Modul-Ordner (siehe
   [Wenn ein Modul abgelehnt wird](own-modules.html)) und zusätzlich: höchstens 2 MB, keine Pfade mit `..` oder
   Laufwerk, keine Verknüpfungen, kein Passwort. Ein abgelehntes ZIP ändert nichts.
4. Gibt es das Modul schon, fragt Sketchyard, ob es ersetzt werden soll. Ohne *Ersetzen* bleibt das alte Modul.
   Eine id, die einem mitgelieferten, eingebauten oder Git-Modul gehört, wird nie ersetzt.

Mit demselben ZIP gibst du das Modul auch an andere weiter.
