# Erste Schritte

Am Ende dieser Seite hast du einen ESP32, ESP8266 oder Pico W mit einem **DS18B20-Temperaturfühler**, der in Home Assistant erscheint und seine Updates über WLAN bekommt. Das dauert etwa 30 Minuten, das meiste davon ist Warten auf den ersten Download.

**Du brauchst:** Home Assistant OS oder Supervised (für Apps), ein Board (z. B. ESP32-C3 SuperMini, ESP32 DevKit, NodeMCU, D1 mini oder Pico W), einen DS18B20 (die wasserdichte Kabelversion passt), einen Widerstand 4,7 kΩ, ein USB-Datenkabel und einen Rechner mit Chrome, Edge oder aktuellem Firefox. Ohne Home Assistant OS: [Installation mit Docker](docker.html), danach hier bei Schritt 3 weiter.

## 1. MQTT-Broker {#broker}

Sketchyard und deine Geräte sprechen über MQTT mit Home Assistant. Nutzt du schon MQTT, weiter mit Schritt 2.

1. *Einstellungen → Apps → App Store*: **Mosquitto broker** installieren und starten.
2. *Einstellungen → Geräte & Dienste*: Home Assistant bietet die **MQTT**-Integration an – bestätigen.
3. *Einstellungen → Personen → Benutzer*: einen Benutzer für deine Geräte anlegen, z. B. `geraete`, mit *Kann sich nur aus dem lokalen Netzwerk anmelden*. Mosquitto nimmt Home-Assistant-Benutzer als Broker-Anmeldung. Passwort notieren.

## 2. Sketchyard installieren {#install}

1. *Einstellungen → Apps → App Store → ⋮ → Repositories* öffnen und `https://github.com/SkaFUU/sketchyard` hinzufügen (oder den Knopf *Zu Home Assistant hinzufügen* auf der [Startseite](../) nehmen).
2. **Sketchyard** installieren und starten. Der erste Start baut die App auf deinem Gerät und dauert ein paar Minuten.
3. *In Seitenleiste anzeigen* einschalten und Sketchyard öffnen.

Die App folgt der Sprache von Home Assistant; *Einstellungen → Sprache* ändert sie.

## 3. Einstellungen (einmal) {#settings}

1. **Einstellungen → Standard-Zugangsdaten** (ganz oben):
   - *WLAN-Name* und *WLAN-Passwort* deines WLANs
   - *Broker-Adresse* = die IP-Adresse deines Home Assistant, *Port* leer lassen (1883)
   - *Benutzer* und *MQTT-Passwort* = der Benutzer aus Schritt 1

   → **Speichern**. Jedes neue Gerät nimmt diese Daten von selbst. Passwörter werden nie angezeigt; ein leeres Passwort-Feld behält das gespeicherte. Fehlt etwas, ist die Karte rot umrandet und die Übersicht zeigt einen Hinweis. Sketchyard selbst findet den Broker auch ohne – die MQTT-Daten sind für die Geräte.
2. **Einstellungen → Secrets**: `ota_password` anlegen – ein beliebiges Passwort für Updates übers Netz. Die Werte bleiben verdeckt; Geräte verweisen nur mit dem Namen darauf.

Ein Gerät in einem anderen WLAN: beim Anlegen *Anderes WLAN* wählen, oder später im Geräte-Panel → **Bausteine** → *Netzwerk* → *anderes*. Das bleibt beim Gerät, der Standard ändert sich nicht. In der Übersicht steht dann „eigenes WLAN“.

Ein Gerät mit eigenem MQTT-Benutzer (z. B. eigene Rechte am Broker): Geräte-Panel → **Bausteine** → *MQTT* → *anderes* → Broker, Benutzer und Passwort eintragen → **Dieses MQTT verwenden**, dann neu bauen und flashen. Das Passwort landet als Secret `<gerät>_mqtt_password` und wird nie angezeigt. Am selben Broker wie der Standard geht alles wie gewohnt. An einem anderen Broker läuft das Gerät auch, Status und Logs erscheinen dann aber nicht in Sketchyard – die App hört nur am Standard-Broker. In der YAML:

```yaml
sketchyard:
  mqtt:
    host: 192.168.1.10
    user: pumpe            # oder !secret …
    password: !secret pumpe_mqtt_password   # nur als !secret
```

## 4. Gerät anlegen {#device}

1. **Übersicht → + Gerät**.
2. *Name*: z. B. `temp-garten` (Buchstaben, Ziffern, `-` und `_`). Das ist auch der Netzwerkname des Geräts.
3. *Projekt (Code)*: **Neues Projekt (heißt wie das Gerät)**, **Mit Vorlage (empfohlen)**.
4. *Board*: das Board-Paket wählen (z. B. *esp32*, *esp8266* oder *rp2040*) und dein Board (z. B. *ESP32C3 Dev Module*, *NodeMCU 1.0*, *Raspberry Pi Pico W*). Ein fehlendes Board-Paket wird jetzt geladen – nur die Teile, die dieses Board braucht.
5. *Module (optional)*: ankreuzen, was du anschließt (z. B. *DS18B20* mit Anzahl 1), bei mehreren gleichen die Anzahl. Sketchyard schlägt freie Pins vor, die die [Pin-Prüfung](components.html) bestehen (keine Strapping-, ADC2- oder belegten Pins), und zeigt sie unter *Vorgeschlagene Pins*. Was nicht sicher passt, steht unter *Nicht platziert* – das trägst du später von Hand ein. Beim Anlegen kommen die Zeilen in die Pin-Tabelle; alles bleibt danach änderbar. Schritt 6 unten entfällt dann – wie du steckst, zeigt der [Schaltplan](#wiring).
6. *OTA*: Adresse `temp-garten.local`, Passwort = der Wert von `ota_password`. Geht auch später.
7. **Anlegen**.

Das Gerät öffnet sich im Arbeitsplatz: links die Dateien, in der Mitte der Code, rechts das **Geräte-Panel**. Die Bausteine *network*, *ota*, *status* und *logs* sind schon an.

## 5. Home Assistant einschalten {#ha}

Geräte-Panel → Reiter **Bausteine** → **Home Assistant** anhaken → **Speichern**.

## 6. Den Fühler in die Pin-Tabelle {#sensor}

Zuerst den DS18B20 anschließen:

| DS18B20-Ader | Board |
|---|---|
| rot (VDD) | 3,3 V |
| schwarz (GND) | GND |
| gelb (DATA) | ein freier GPIO, z. B. GPIO 3 am ESP32-C3, GPIO 4 am ESP32, D5 (GPIO 14) am ESP8266, GP2 am Pico |
| 4,7 kΩ | zwischen DATA und 3,3 V |

Dann Geräte-Panel → Reiter **E/A** → **+ Zeile**:

- *Name*: `TEMP`
- *Pin*: der verwendete GPIO – die Liste bietet nur Pins an, die gehen, und markiert Boot-Pins
- *Art*: **DS18B20** (Gruppe *Sensoren*)
- **HA** anhaken
- unter **Optionen**, *Anzeigename*: `Temperatur`

**Speichern**. Die App trägt die Bibliotheken *OneWire* und *DallasTemperature* in fester Version beim Gerät ein. Code musst du keinen schreiben: Die Pin-Tabelle legt das Sensor-Objekt und die Home-Assistant-Entität an. Details: [DS18B20](component-ds18b20.html).

### Schaltplan {#wiring}

Reiter **E/A** → **Schaltplan** (oder in der Einrichtungs-Liste oben *Schaltplan ansehen*) öffnet einen Plan der gespeicherten Pin-Tabelle in einem neuen Tab: Board-Bild mit nummerierten, farbigen Drähten und eine Liste zum Abhaken, Schritt für Schritt, auch zum Ausdrucken. Die Seite braucht kein Internet. Ausgänge zeichnet er als LED mit Vorwiderstand (zum Testen), Relais als Relaismodul mit IN/VCC/GND. Bauteile, die noch nicht an echter Hardware geprüft sind, sind gestrichelt umrandet und oben genannt – dort die Pin-Beschriftung am eigenen Modul vergleichen. Hat die Pin-Tabelle Fehler, zeigt der Plan nur diese Fehler; erst in der Pin-Tabelle beheben. Für Boards ohne Bild (z. B. WT32-ETH01, Arduino Uno/Mega) kommen die Drähte als Liste. Analog-Zeilen und Arten ohne Zeichnung stehen unter den Hinweisen.

## 7. Erstes Flashen per USB {#usb}

1. Das Board an den Rechner stecken, **an dem du gerade sitzt** (der mit dem Browser).
2. **Bauen** klicken (über dem Editor). Das erste Bauen dauert ein paar Minuten (die Toolchain wird geladen und zwischengespeichert); danach geht es viel schneller. Das **Log** unten zeigt den Fortschritt.
3. Geräte-Panel → Reiter **Firmware** → **Per USB flashen** → *Board steckt am Rechner mit diesem Browser* → der Browser fragt nach der seriellen Schnittstelle → das Board wählen.

> Board nicht in der Liste? Ein USB-**Daten**kabel nehmen (viele Kabel laden nur). ESP32-Boards ohne Auto-Reset: *BOOT* halten, *RESET* drücken, *BOOT* loslassen. Pico: beim Anstecken *BOOTSEL* halten. Kein Rechner zur Hand? [Flashen vom Handy](phone-flash.html).

Nach dem Flashen startet das Board neu, verbindet sich mit dem WLAN und dem Broker. In den ersten 30 Sekunden nach jedem Start laufen nur Netzwerk und OTA ([warum](block-ota.html)).

## 8. In Home Assistant nachsehen {#check}

*Einstellungen → Geräte & Dienste → MQTT → temp-garten*. Das Gerät hat:

- **Temperatur** – dein DS18B20 (alle 10 s gemessen, gesendet wenn er sich ändert)
- **Online**, **Firmware** (Update-Entität) und **Bauen**
- Diagnose aus dem Baustein *status*: Version, Laufzeit, IP-Adresse, WLAN-Signal …

Kein Wert? **Log → Gerät live** unten im Arbeitsplatz zeigt, was das Gerät meldet. `TEMP` „nicht verfügbar“ heißt: Der Fühler antwortet nicht – 4,7-kΩ-Widerstand und Pin prüfen.

## 9. Ab jetzt: übers Netz {#ota}

Etwas ändern – z. B. eine Warnung, wenn es heiß wird – in der `.ino`-Datei:

```ino io=ds18b20
// temp-garden – DS18B20 TEMP from the pin table, in Home Assistant by itself.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  static bool hot = false;
  if (io.TEMP.ok() && io.TEMP.t() > 30 && !hot) node.log(SyLevel::Warn, "Hot: %.1f °C", io.TEMP.t());
  hot = io.TEMP.ok() && io.TEMP.t() > 29;
}
```

**Bauen**, dann **Flashen** – das Board bekommt das Update über WLAN, ohne Kabel. Home Assistant kann das auch: Die Entität **Firmware** bietet *Installieren* an, sobald ein neuerer Build da ist.

## Wie weiter

- [Dein Code](your-code.html) – wie ein Sketch aufgebaut ist und warum `loop()` nie warten darf
- [Pin-Tabelle](components.html) – Relais, Taster, PWM, Impulszähler und weitere Sensoren
- [Home-Assistant-Entitäten](ha-entities.html) – eigene Schalter, Zahlen, Lichter aus dem Code
- *+ Gerät → Erweitert: Projekt, Vorlage, Schutz → Aus Beispiel* – fertige Projekte: Relais, Rollladen, Stromzähler, Schrittkette …
