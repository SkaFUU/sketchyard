# Baustein lora

Funk statt WLAN: Das Gerät schickt seine Home-Assistant-Entitäten verschlüsselt per LoRa (SX1262) an ein Gateway, das sie an MQTT weitergibt. Dein Code bleibt derselbe wie bei einem WLAN-Gerät – `HaSensor`, `HaSwitch`, Pin-Tabelle mit **HA** funktionieren unverändert.

Geräte-Panel → Reiter **Bausteine** → *LoRa* (ab Geräte-Bibliothek 0.9.0). Nur ESP32-Boards mit SX1262 (z. B. Heltec Wireless Tracker). Braucht den Baustein *ha*; ersetzt den Baustein *network* (beide zusammen gehen in dieser Version nicht). *status* und *logs* gehen nicht über Funk – zu viel Sendezeit.

Die Werte bringt ein zweites Board mit dem Baustein [lora_gateway](block-lora_gateway.html) zum Broker – ohne Gateway sendet das Gerät ins Leere.

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| `key` | Schlüssel des Geräts, 32 Hex-Ziffern (16 Byte), **immer als `!secret`** – je Gerät ein eigener | – |
| `network` | statt `key`: Name des Gateways – Schlüssel und Funkwerte kommen von dort ([abgeleitete Schlüssel](block-lora_gateway.html), ab Geräte-Bibliothek 0.17.0) | – |
| `frequency` | Frequenz in MHz, muss ganz in einem EU868-Teilband liegen | `869.525` |
| `bandwidth` | Bandbreite in kHz: 62.5, 125, 250, 500 | `125` |
| `spreading_factor` | 7–12: höher = weiter, aber länger in der Luft | `7` |
| `coding_rate` | `4/5` … `4/8` | `4/6` |
| `sync_word` | ein Byte; Gateway und Geräte brauchen denselben | `0x12` |
| `tcxo` | Spannung des TCXO in Volt, `0` = Quarz ohne TCXO | `1.8` |
| `power` | Sendeleistung in dBm, höchstens was das Teilband erlaubt (869,4–869,65 MHz: 27 dBm, SX1262: 22) | `22` |
| `pins` | `nss`, `sck`, `mosi`, `miso`, `rst`, `busy`, `dio1` – nur bei anderen Boards | Heltec Wireless Tracker |
| `cmd_reserve_pct` | Anteil des Sendezeit-Budgets, der für Antworten auf Befehle aus HA frei bleibt, 0–50 % (ab Geräte-Bibliothek 0.20.0) | `20` |

Die Grenze für `power` gilt für die **abgestrahlte** Leistung (ERP): Sendeleistung + Antennengewinn − Kabelverlust. Eine Antenne mit Gewinn (in dBd, also über einem Dipol) zählt mit – mit 3 dBd Gewinn im 14-dBm-Teilband also höchstens `power: 11`. Die App prüft nur die Sendeleistung, die Antenne kennt sie nicht.

```yaml
sketchyard:
  version: 0.9.0
  lora:
    key: !secret lora_key_tracker
  ota: true
  ha: true
```

Den Schlüssel musst du nicht selbst ausdenken: Wählst du im Baustein keinen, legt die App beim Speichern `lora_key_<gerät>` mit einem Zufallswert an (32 Zeichen aus 0–9 und a–f; ein vorhandener bleibt unverändert). Unter **Einstellungen → Secrets → Zufällig erzeugen** geht das auch von Hand, ebenso für OTA-Passwörter. Das Gateway nimmt für Geräte aus der App denselben Schlüssel von selbst. Nie in die Gerätedatei schreiben – die App lehnt Klartext ab. Der Schlüssel steht in der Firmware wie das WLAN-Passwort: Wer das Gerät in der Hand hat und den Flash ausliest, kann ihn lesen.

Hat das Gateway *Abgeleitete Schlüssel* eingeschaltet, geht es auch ohne eigenen Schlüssel: unter *Schlüssel* „abgeleitet vom Gateway …“ wählen (`network: <gateway>`). Die App berechnet den Schlüssel beim Bauen; das Gerät braucht dann keinen Eintrag in der Liste des Gateways. Ein anderer Gerätename ergibt einen anderen Schlüssel – nach dem Umbenennen neu flashen. Ein solches Gerät bekommt immer die HA-Geräte-ID `sketchyard_<name>` – das Gateway erzwingt sie, das Feld im Baustein *ha* ist fest. Details beim [Baustein lora_gateway](block-lora_gateway.html).

## Sendezeit (Duty Cycle)

In EU868 darf ein Gerät je Teilband nur einen Teil der Zeit senden – im Standard-Teilband 869,4–869,65 MHz **10 %** (6 Minuten pro Stunde), in den anderen 1 % oder 0,1 % (863–865 MHz: 0,1 %). Sketchyard rechnet die Sendezeit jedes Pakets aus und sendet nicht, wenn das Budget der letzten Stunde aufgebraucht ist; die Werte warten dann in der Warteschlange (neue Werte derselben Entität ersetzen die alten). Außerhalb eines EU868-Teilbands baut die App gar nicht erst. Die verbrauchte Sendezeit übersteht Neustarts – auch ein Gerät, das immer wieder abstürzt und neu startet, bleibt im Budget.

Mehrere Werte, die innerhalb von 2 s anfallen, gehen in einem Paket. Nach jedem Paket hört das Gerät 1,5 s auf Befehle vom Gateway (Schalter, Zahlen aus HA).

**Ein Schalter in HA wirkt deshalb erst beim nächsten Paket des Geräts** – sendet es jede Minute, dauert es bis zu einer Minute. Bis dahin zeigt HA den alten Zustand; der neue erscheint, sobald das Gerät ihn bestätigt. Wird derselbe Schalter in der Zwischenzeit mehrmals geschaltet, kommt nur sein letzter Befehl an; Befehle an verschiedene Schalter kommen alle an – bis zu 6 je Gerät, weitere verwirft das Gateway. Wer schneller reagieren will, lässt das Gerät öfter senden (z. B. einen Wert alle 15 s). Mit `setOptimistic(true)` zeigt HA den neuen Zustand sofort, auch bevor das Gerät ihn bestätigt.

**Bestätigung (Geräte-Bibliothek 0.15.0 an Gerät und Gateway):** Das Gateway bestätigt jedes Paket. Fehlt die Bestätigung, sendet das Gerät dasselbe Paket sofort noch einmal – insgesamt höchstens 3-mal und nur im Sendezeit-Budget. Befehle bleiben beim Gateway, bis das Gerät sie bestätigt (höchstens 5 Versuche). Eine Wiederholung kostet so viel Sendezeit wie das erste Paket. Mit einem älteren Gateway oder Gerät läuft alles wie bisher, ohne Bestätigung.

**Befehls-Reserve (0.20.0):** Messwerte nutzen höchstens 80 % des Budgets (`cmd_reserve_pct`, Standard 20 %). Der Rest bleibt frei, damit ein Schalter aus HA auch bei fast leerem Budget noch seine Antwort bekommt. Aus der Reserve kommen auch die kurzen Abfragen, mit denen das Gerät bei verbrauchtem Budget für das Gateway online bleibt. Bei SF11 oder SF12 in einem Band mit 1 % deshalb **bei 20 % lassen**: Unter 12 % zeigt Home Assistant das Gerät immer wieder als offline, sobald die Messwerte das Budget aufbrauchen. Mit `0` kann das bei jedem Spreading Factor passieren.

**Bänder mit 0,1 % (z. B. 863–865 MHz):** Mit dem Baustein *ha* nur SF7 bis SF9 verwenden. Ab SF10 passt ein Home-Assistant-Eintrag nicht in die Sendezeit einer Stunde (3,6 s) – die Einträge werden nie fertig und es kommen keine Werte an. Auch mit SF9 dauert es lange, bis alle Einträge da sind.

**Weniger Pakete (0.20.0):** In der Pin-Tabelle haben Zeilen mit **HA** und Zahlenwert die Felder *Totband* und *Mindestabstand (s)*. Totband: Ein neuer Wert geht erst raus, wenn er sich um mindestens so viel vom zuletzt gesendeten unterscheidet. Mindestabstand: höchstens alle so viele Sekunden. Zurückgehaltene Werte gehen nicht verloren – der neueste kommt später (nach dem Mindestabstand, mit nur Totband nach 5 Minuten, und vor dem Tiefschlaf). Beide sind standardmäßig leer; bei LoRa-Geräten zeigt das Feld einen Vorschlag. Im eigenen Code: `setDeadband()` und `setMinInterval()` an `HaSensor`.

**Tiefschlaf:** Ab 0.15.0 kann ein LoRa-Gerät mit dem Baustein *sleep* schlafen – siehe [Baustein sleep](block-sleep.html#mit-lora).

## Sicherheit

Jedes Paket ist mit AES-CCM verschlüsselt und signiert und trägt einen Zähler. Das Gateway verwirft Pakete mit falschem Schlüssel oder altem Zähler (Wiederholung), das Gerät genauso Befehle. Der Zähler übersteht Neustarts (im Flash, nur alle 64 Pakete geschrieben). Wird der Flash gelöscht, beginnt der Zähler neu – mit einer neuen Zufallszahl (Epoche), damit sich nichts wiederholt, was die Verschlüsselung schwächen würde. Das Gateway nimmt das Gerät dann wieder an, zeigt den Neubeginn als Diagnose und verwirft alte Mitschnitte.

**Protokoll-Version 2 (0.20.0):** Jedes Paket trägt die Netz-ID seines Gateways. Das Gateway verwirft Pakete anderer LoRa-Netze, bevor es sie entschlüsselt – Nachbarnetze stören so nicht mehr. Die Netz-ID rechnet die App beim Bauen aus; ein Gerät mit 0.20.0 lässt sich nur in der App bauen. **Zuerst das Gateway aktualisieren**, dann die Geräte; ein 0.20-Gerät an einem älteren Gateway lehnt die App ab. Home Assistant behält die Geräte und ihren Verlauf. Details im [Baustein lora_gateway](block-lora_gateway.html#netz-id-0-20-0).

## Fehlstarts und Safe-Mode

Ohne Netzwerk gibt es kein OTA-Fenster und kein Flashen übers Netz (nur USB). Watchdog, Fehlstart-Zähler und Safe-Mode laufen trotzdem – auch ohne den Baustein *ota*. Nach 3 Fehlstarts hintereinander startet das Gerät im **Safe-Mode**: Dein Code läuft nicht und der Funk **schweigt** (der Chip schläft, nichts wird gesendet). Der Safe-Mode endet mit Strom aus/ein oder neuer Firmware über USB. 60 s ohne Absturz setzen den Zähler zurück.

## In Home Assistant

Dieselben Entitäten wie über WLAN, dazu als Diagnose:

| Entität | Bedeutung |
|---|---|
| *LoRa Sendezeit verbraucht* | verbrauchte Sendezeit der letzten Stunde in % des Budgets – bei 100 % wartet das Gerät |
| *LoRa verworfene Befehle* | verworfene Befehle (falscher Schlüssel, Wiederholung) |
| *LoRa wiederholte Pakete* | Pakete, die wegen fehlender Bestätigung noch einmal gesendet wurden (0.15.0) |
| *LoRa verlorene Pakete* | aufgegebene Pakete – nach 3 Sendungen keine Bestätigung oder keine Sendezeit für die Wiederholung; mit Tiefschlaf auch Werte, die vor dem Schlafen nicht mehr gesendet wurden (0.15.0) |

Zuletzt gesehen, RSSI, SNR und Paketverlust meldet das Gateway, ab 0.15.0 auch *LoRa wiederholte Pakete* (erneut gesendete Antworten) und *LoRa Befehle verloren* (nach 5 Sendungen ohne Bestätigung verworfen).

## Im Code

Nichts Besonderes – derselbe Code wie über WLAN. Ein GPS-Tracker mit einer *GPS*-Zeile (Häkchen **HA**) in der Pin-Tabelle:

```ino io=gnss
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSensor speed("speed");

uint32_t last = 0;

void setup() {
  node.begin();
  speed.setName("Geschwindigkeit");
  speed.setUnitOfMeasurement("km/h");
}

void loop() {
  node.loop();  // sendet auch die Position (Pin-Tabelle, Häkchen HA)
  if (millis() - last > 60000 && io.GPS.valid()) {  // einmal pro Minute genügt – Sendezeit
    last = millis();
    speed.setValue(io.GPS.speedKmh());
  }
}
```

Sende nur, was nötig ist: Jede Minute ein Wert ist für LoRa viel. Beim ersten Verbinden schickt das Gerät die Beschreibung aller Entitäten (einige Sekunden Sendezeit).

| Aufruf | Bedeutung |
|---|---|
| `node.lora().airtimePermille()` | verbrauchte Sendezeit in ‰ des Budgets |
| `node.lora().waiting()` | true, solange das Budget aufgebraucht ist |
| `node.lora().lastRssi()`, `lastSnr()` | Empfang des letzten Befehls vom Gateway |
