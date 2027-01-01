# Baustein lora_gateway

Das Gateway empfängt die Funkpakete der Geräte mit dem Baustein [lora](block-lora.html), prüft und entschlüsselt sie und gibt sie 1:1 an den MQTT-Broker weiter – als kämen sie über WLAN. Jedes Funkgerät erscheint in Home Assistant als **eigenes Gerät** („über“ das Gateway). Befehle aus Home Assistant (Schalter, Zahlen …) schickt das Gateway zurück, sobald sich das Gerät das nächste Mal meldet.

Geräte-Panel → Reiter **Bausteine** → *LoRa-Gateway* (ab Geräte-Bibliothek 0.9.0). Nur ESP32-Boards mit SX1262 und WLAN (z. B. Heltec Wireless Tracker). Braucht die Bausteine *network* und *ha*; *lora* und *lora_gateway* zusammen auf einem Board gehen nicht.

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| `devices` | Liste der Funkgeräte, höchstens 16: `name` (wie in der App) und `key` | – |
| `devices[].key` | Schlüssel des Geräts als `!secret` – leer lassen, wenn das Gerät in der App angelegt ist (dann nimmt die App seinen Schlüssel) | vom Gerät |
| `frequency`, `bandwidth`, `spreading_factor`, `coding_rate`, `sync_word` | wie beim Baustein [lora](block-lora.html) – **müssen bei Gateway und Geräten gleich sein** | wie lora |
| `tcxo`, `power`, `pins` | wie beim Baustein lora, für das Board des Gateways | Heltec Wireless Tracker |
| `net_key` | Netzschlüssel für abgeleitete Schlüssel (siehe unten) als `!secret` (32 Hex-Ziffern), ab Geräte-Bibliothek 0.17.0 | aus |
| `net_id` | nur ohne `net_key`: Netz-ID 1–65535, legt die App einmal fest (0.20.0) – nicht von Hand ändern | automatisch |
| `cmd_valid_min` | so lange (in Minuten) wiederholt das Gateway einen Befehl, den das Gerät nicht bestätigt, 0–10080, `0` = ohne Grenze (ab 1.3.0) | `60` |

```yaml
sketchyard:
  version: 0.9.0
  network:
    type: wifi
    ssid: !secret wifi_ssid
    password: !secret wifi_password
  lora_gateway:
    devices:
      - name: tracker          # in der App angelegt: Schlüssel und Funkwerte von dort
      - name: boje
        key: !secret lora_key_boje
  ota: true
  ha: true
```

Ist das Funkgerät in der App angelegt, prüft die App beim Speichern, dass Frequenz, Spreading-Factor, Bandbreite, Coding-Rate und Sync-Word zusammenpassen. Ein Schlüssel darf nur bei einem Gerät stehen.

## Abgeleitete Schlüssel

Ab Geräte-Bibliothek 0.17.0 braucht nicht jedes Funkgerät einen Eintrag in der Liste. Mit *Abgeleitete Schlüssel* bekommt das Gateway einen **Netzschlüssel** (`net_key`, automatisch `lora_net_<gateway>`). Ein Gerät wählt dann im Baustein lora unter *Schlüssel* „abgeleitet vom Gateway …“ (`network: <gateway>`). Beim Bauen berechnet die App daraus einen eigenen Schlüssel für dieses Gerät (aus Netzschlüssel und Gerätename). Frequenz, Spreading-Factor, Bandbreite, Coding-Rate und Sync-Word übernimmt das Gerät vom Gateway.

```yaml
# Gateway
  lora_gateway:
    net_key: !secret lora_net_dach
# Gerät
  lora:
    network: dach
```

- Der Netzschlüssel kommt **nur** ins Gateway, nie in einen Gerätebuild. Den abgeleiteten Geräteschlüssel schwärzt die App in Logs und Fehlermeldungen und lässt ihn aus jedem Export und Projekt-ZIP heraus.
- Ein Gerät steht **entweder** in der Liste (eigener Schlüssel) **oder** hat `network:`, nie beides. Die App prüft auch, dass keine zwei Geräte im Netz dieselbe Funk-ID bekommen (sonst: eines umbenennen).
- Ein anderer Gerätename heißt ein anderer Schlüssel: nach dem Umbenennen das Gerät neu flashen.
- **Netzschlüssel tauschen** (Einstellungen → Secrets → neu erzeugen): Jedes Gerät mit `network:` bekommt einen neuen Schlüssel. Gateway und alle diese Geräte neu flashen – bis dahin verlieren sie die Verbindung.

## Netz-ID (0.20.0)

Ab Geräte-Bibliothek 0.20.0 (Protokoll-Version 2) trägt jedes Paket die **Netz-ID** seines Gateways. Mit Netzschlüssel wird sie daraus berechnet; ohne würfelt die App einmal eine ID, die kein anderes Gateway nutzt, und speichert sie als `net_id`. Pakete mit fremder Netz-ID verwirft das Gateway vor dem Entschlüsseln (Diagnose *LoRa fremdes Netz*), und es lernt nur Geräte des eigenen Netzes.

- **Reihenfolge:** zuerst das Gateway auf 0.20, dann die Geräte. Ein 0.20-Gateway versteht weiter Geräte mit 0.19 oder älter. Ein 0.20-Gerät für ein älteres Gateway baut die App nicht.
- Ein Gerät aus der Liste behält seinen Platz; sein erstes 0.20-Paket stellt den Platz endgültig auf Version 2 (ältere Mitschnitte werden danach verworfen).
- Ein gelerntes Gerät wird mit der neuen Version neu gelernt und übernimmt seine HA-ID; dafür braucht das Gateway in dem Moment **einen freien Lernplatz**. Sind alle belegt, vorher ein unbenutztes Gerät vergessen.
- Schlafende Geräte starten nach dem Update wie nach dem Einschalten (neues HELLO) – nichts zu tun.
- Innerhalb eines Netzes muss jeder Gerätename eine andere Kurz-Funk-ID ergeben. Die App prüft das über alle Gateways mit derselben Netz-ID und baut nicht, wenn zwei zusammenfallen – dann eines umbenennen.
- Zwei Gateways mit demselben Netzschlüssel (mehr Reichweite) lässt die App zu, getestet ist das aber noch nicht.

## Gerät sperren

Geht ein Funkgerät verloren oder wird es gestohlen, lässt es sich am Gateway sperren (ab Geräte-Bibliothek 0.17.0): Reiter **Bausteine** beim Gateway → *Funkgeräte dieses Gateways* → **Sperren**. Gesperrt wird nach Funk-ID (8 Hex-Ziffern, klein). Pakete einer gesperrten Funk-ID verwirft das Gateway sofort. Die Sperrliste (höchstens 32 Einträge) bleibt auch nach einem Neustart erhalten.

**Entsperren** geht nur aus der App und nur mit dem Netzschlüssel. Das Gateway meldet dafür einen Entsperr-Code, der nach jedem Versuch wechselt; höchstens ein Versuch pro Minute. Ein mitgeschnittenes Entsperren lässt sich deshalb nicht wiederholen. Nach dem Senden zeigt die App „warte auf Antwort“. Kam der Versuch weniger als eine Minute nach dem letzten, ignoriert ihn das Gateway; die App sagt das (spätestens nach einer Minute ohne Antwort) – dann nach 1 min erneut versuchen.

| Topic | Richtung | Inhalt |
|---|---|---|
| `sketchyard/<gateway>/lora/block/set` | zum Gateway | Funk-ID, z. B. `1a2b3c4d` |
| `sketchyard/<gateway>/lora/blocked` | vom Gateway, retained | JSON-Liste der gesperrten Funk-IDs |
| `sketchyard/<gateway>/lora/unblock/nonce` | vom Gateway, retained | Entsperr-Code (32 Hex-Ziffern) |
| `sketchyard/<gateway>/lora/unblock/set` | zum Gateway | Funk-ID, Code und Prüfsumme (nur die App) |
| `sketchyard/<gateway>/lora/forget/set` | zum Gateway | Funk-ID: gelerntes Gerät vergessen |

Funk-IDs mit Großbuchstaben lehnen App und Gateway ab.

**Ohne Netzschlüssel** lässt sich nicht entsperren. Dann hilft nur die Bau-Option *Sperrliste leeren* (Reiter **Bausteine** beim Gateway): Sie wirkt, wenn du einen Bau damit flashst – das Gateway leert dann beim ersten Start einmal die Sperrliste (Warnung im Log). Die Option bleibt an, bis so ein Bau geflasht (OTA, USB, Browser) oder heruntergeladen ist; dann schaltet die App sie aus. Im Reiter **Firmware** sind diese Builds mit *leert Sperrliste* markiert. Flashst du so eine ältere Firmware später noch einmal, leert sie die Sperrliste erneut.

## Gelernte Geräte

Mit Netzschlüssel nimmt das Gateway Geräte mit abgeleitetem Schlüssel an, ohne dass sie in der Liste stehen: Beim ersten Paket fragt es das Gerät nach Name, Bezeichnung und HA-Kennung und merkt sie sich im Flash. Die HA-Kennung eines gelernten Geräts ist immer `sketchyard_<name>` – eine andere meldet das Gerät nicht an (so kann es keine fremde Discovery schreiben oder löschen). Meldet sich ein Gerät 10 Minuten lang nicht richtig (oder 3-mal mit ungültigen Angaben), gibt das Gateway den Platz wieder frei.

Alle Plätze liegen fest im Speicher; wie viele passen, hängt vom Chip ab. Die App prüft das beim Speichern, der Build bricht sonst mit einer klaren Meldung ab. Zu viele Geräte in der Liste: auf `network: <gateway>` umstellen.

| Chip | Plätze gesamt | Lernplätze (Standard) | Listengeräte mit / ohne Netzschlüssel |
|---|---|---|---|
| ESP32-S3, ESP32-C3 | 18 | 8 | 10 / 16 |
| ESP32 | 9 | 4 | 5 / 9 |
| ESP32-S2 | 6 | 3 | 3 / 6 |

ESP32 und ESP32-S2 sind nur gebaut, nicht auf Hardware getestet. Sind alle Lernplätze belegt, werden weitere Geräte verworfen (Log).

**Gerät vergessen** (Knopf **Vergessen** unter *Funkgeräte dieses Gateways*, Topic `forget/set`) gibt einen Lernplatz frei und löscht Name, Bezeichnung und HA-Kennung. Alte Mitschnitte des Geräts nimmt das Gateway trotzdem nicht wieder an; meldet sich das Gerät selbst neu, lernt es das Gateway wieder. Geräte aus der Liste lassen sich nicht vergessen. Ein Gerät mit Lib 0.16 oder älter versteht die Rückfrage nicht und ignoriert sie – es bleibt in der Liste.

**Sperren** braucht keine Prüfsumme: Wer am Broker schreiben darf, kann Geräte sperren und vergessen. MQTT-Zugang = volle Kontrolle über Gateway und Geräte (inkl. Sperren). Broker mit eigenem Login/ACL absichern.

## Ein Gateway je Gerät

Je Geräteschlüssel nur **ein** Gateway. Das Gateway merkt sich für jedes Gerät den letzten Zähler (dauerhaft im Flash, vor jeder Antwort gespeichert) – zwei Gateways mit demselben Schlüssel könnten dieselbe Nummer zweimal verwenden, und das schwächt die Verschlüsselung. Mehrere Gateways gehen, wenn jedes andere Geräte bedient – also **ein Gateway je Funkgerät**. Mehrere Gateways für dasselbe Gerät (mehr Reichweite, Ausfallsicherheit) gibt es noch nicht.

Wird der Flash des Gateways gelöscht oder das Gateway getauscht, kennt es die Zählerstände nicht mehr und nimmt die Geräte beim nächsten Paket wieder an. Die Verschlüsselung bleibt dabei sicher (das Gateway wählt eine neue Zufallszahl für seine Antworten), aber ein alter Mitschnitt eines Funkpakets könnte einmal als alter Wert beim Broker ankommen – gib den Geräten in diesem Fall am besten neue Schlüssel.

## Befehle aus Home Assistant

Ein Funkgerät hört nur kurz nach jedem eigenen Paket zu (1,5 s). Ein Befehl aus Home Assistant wartet deshalb im Gateway, bis das Gerät das nächste Mal sendet. Ab Geräte-Bibliothek 1.3.0 auf Gateway und Gerät fragt ein waches Gerät alle 5 Sekunden nach ([einstellbar](block-lora.html)); je mehr Geräte online sind, desto seltener. Mehrere Befehle für dieselbe Entität: Der neueste gilt. Geht eine Antwort nicht hinaus (Fenster schon zu, Sendefehler), bleibt der Befehl im Gateway und geht beim nächsten Paket des Geräts – die Diagnose *LoRa Befehl wartet* zeigt, wie viele noch warten. Ist unklar, ob eine Antwort hinausging, geht sie noch einmal – jeder Befehl trägt eine Nummer, das Gerät führt dieselbe Nummer nur einmal aus. Ein Tastendruck (z. B. Tor-Impuls) löst deshalb nie doppelt aus.

**Bis es klappt (1.3.0):** Das Gateway wiederholt einen Befehl, bis das Gerät ihn bestätigt – erst 5-mal schnell, dann alle 30 s, höchstens 60 Minuten (*Befehle gültig für (min)*, `cmd_valid_min`). Erst dann gilt er als verloren. **Ein später Befehl wirkt noch:** War das Gerät 40 Minuten nicht erreichbar, schaltet es danach. Wo das gefährlich sein kann (Tor, Motor), eine kurze Zeit einstellen. Wartende Befehle stehen nur im Arbeitsspeicher; startet das Gateway neu, sind sie weg. Startet das Gerät neu, während ein schon gesendeter Befehl noch nicht bestätigt ist, wird er nicht wiederholt (er könnte schon ausgeführt sein) und zählt als verloren.

**Geräte mit Tiefschlaf:** Die Gültigkeit muss länger sein als die Schlafzeit, sonst verfällt der Befehl, bevor das Gerät aufwacht. Schläft ein Gerät z. B. 2 Stunden, 180 Minuten oder mehr eintragen.

Ab Spreading-Factor 9 passen große Antworten nicht mehr ins Empfangsfenster des Geräts; das Gateway lässt sie dann aus. Ab Spreading-Factor 11 kommen gar keine Befehle mehr an, bei 12 auch keine Bestätigungen. Für Geräte mit Befehlen ist SF7 oder SF8 die bessere Wahl.

Auch das Gateway hält die EU868-Regeln ein: Es antwortet nur im erlaubten Teilband und nur, solange seine eigene Sendezeit der letzten Stunde reicht.

## Nur der eigene Bereich

Ein Funkgerät darf nur über sich selbst sprechen: Das Gateway gibt nur Topics unter `sketchyard/<name>/…` weiter und die eigene Discovery (`<präfix>/<typ>/<HA-Kennung>/…/config`, Kennung aus der App, im JSON dieselbe Kennung und alle Topics im eigenen Bereich). Abos nur im eigenen Bereich und `sketchyard/time`. Alles andere verwirft das Gateway und zählt es unter *LoRa verworfene Pakete* – so kann ein Gerät mit bekanntem Schlüssel weder ein anderes Gerät schalten noch dessen Discovery überschreiben.

## In Home Assistant

Je Funkgerät ein eigenes Gerät mit seinen Entitäten und dazu als Diagnose:

| Entität | Bedeutung |
|---|---|
| *LoRa RSSI am Gateway*, *LoRa SNR am Gateway* | Empfang des letzten Pakets |
| *LoRa Paketverlust* | Anteil verlorener Pakete in % (aus Lücken im Zähler) |
| *LoRa zuletzt gesehen* | Zeit des letzten Pakets |
| *LoRa Neustarts ohne Zählerstand* | Neubeginn des Geräts mit neuer Epoche (z. B. Flash gelöscht) |
| *LoRa verworfene Pakete* | falscher Schlüssel, Wiederholung oder Topic außerhalb des eigenen Bereichs |

Kommt 30 Minuten lang kein Paket, zeigt Home Assistant das Funkgerät als **nicht verfügbar**. Am Gateway selbst: *LoRa Sendezeit verbraucht* (eigene Sendezeit in % des Budgets) und *LoRa fremde Funkpakete* (Pakete anderer LoRa-Geräte auf derselben Frequenz). Ab 0.20.0 zwei Teile davon: *LoRa fremdes Netz* (andere Netz-ID oder altes Gerät ohne passenden Schlüssel) und *LoRa eigenes Netz, unbekannt* (eigene Netz-ID, aber unbekanntes Gerät oder falscher Schlüssel).

## Im eigenen Sketch

Hat das Gateway ein Display, kann dein Sketch zeigen, was es zuletzt gehört hat (ab Geräte-Bibliothek 1.2.0). `node.loraGateway()` ist nur zum Lesen:

```cpp
auto& gw = node.loraGateway();
int i = gw.lastDevice();              // zuletzt gehörtes Gerät, -1 = noch keines
if (i >= 0) Serial.printf("%s: %d dBm, %.1f dB, %lu s\n", gw.deviceName(i), gw.deviceRssi(i),
                          (double)gw.deviceSnr(i), (unsigned long)gw.deviceAge(i));
```

| Aufruf | Ergebnis |
|---|---|
| `frames()` | empfangene Funkpakete seit dem Start, auch fremde |
| `lastDevice()` | Nummer des zuletzt gehörten Geräts, -1 = noch keines |
| `devices()` | Anzahl der Plätze – für eine Liste über alle Geräte von 0 bis `devices() - 1` |
| `deviceName(i)` | Name wie in Home Assistant, leer = Platz frei |
| `deviceRssi(i)`, `deviceSnr(i)` | Empfang des letzten Pakets in dBm und dB |
| `deviceAge(i)` | Sekunden seit dem letzten Paket, 0xFFFFFFFF = seit dem Start nicht gehört |

## Grenzen

- Ist nur der Broker weg, gehen die Messwerte dieser Zeit verloren. Neue Einträge nicht: Hat ein Funkgerät währenddessen seine Home-Assistant-Einträge gesendet (z. B. nach dem Flashen), fordert das Gateway sie nach dem Verbinden neu an (ab Geräte-Bibliothek 1.1.1 am Gateway, die Funkgeräte brauchen kein Update). Das passiert beim nächsten Paket des Geräts, ein Gerät nach dem anderen, und kann bei mehreren Geräten einige Minuten dauern. Bei Geräten mit Tiefschlaf und vielen Entitäten auch das Funkgerät auf 1.1.1 bringen, sonst kann die Liste unvollständig bleiben.
- Fällt das Gateway aus, gehen die Werte der Funkgeräte in dieser Zeit verloren – die Geräte senden weiter, aber niemand hört zu.
- Kein LoRaWAN: Das Gateway versteht nur Sketchyard-Geräte.
- MQTT-Zugang = volle Kontrolle über Gateway und Geräte (inkl. Sperren). Broker mit eigenem Login/ACL absichern.
