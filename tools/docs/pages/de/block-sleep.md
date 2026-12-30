# Baustein sleep

Tiefschlaf für Akku-Geräte: aufwachen, verbinden, melden, Befehle aus Home Assistant holen, wieder schlafen. Dazwischen braucht der Chip nur Mikroampere.

Geräte-Panel → Reiter **Bausteine** → *Tiefschlaf*. Braucht den Baustein *network* (oder *lora*, siehe [Mit LoRa](#mit-lora)) und die Geräte-Bibliothek 0.13.0 oder neuer. Nur ESP32-Boards (alle Varianten) und der ESP8266 – nicht der Pico (RP2040/RP2350): Sein Tiefschlaf verliert das WLAN und behält keinen Speicher.

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| *Schlafdauer* (`seconds`) | Sekunden zwischen zwei Aufwachen; 10–86400 (ESP8266: höchstens 10800 = 3 h); 0 = nur Weck-Pin / RST-Taster | 300 |
| *Höchstens wach* (`awake_s`) | harte Grenze je Aufwachen; danach schläft das Gerät, auch wenn noch nicht alles gesendet ist | 30 |
| *Weck-Pin* (`wake_pin`) | nur ESP32: GPIO, der das Gerät früher weckt (Taster, Reed-Kontakt) | – |
| `wake_level` | `low` oder `high` – der Pegel, der weckt | `low` |

```yaml
sketchyard:
  network: { type: wifi, ssid: !secret wifi_ssid, password: !secret wifi_password }
  ha: true
  sleep:
    seconds: 600
    wake_pin: 3
```

## Im Code

```ino
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSensor battery("battery");

void setup() {
  node.begin();
  battery.setName("Akku");
  battery.setUnit("V");
  battery.setPrecision(2);
}

void loop() {
  node.loop();
  static bool done = false;
  if (!done) {
    battery.setValue(analogReadMilliVolts(0) * 2 / 1000.0);  // Spannungsteiler 1:1
    node.sleepWhenDone();  // schlafen, sobald alles gesendet ist
    done = true;
  }
}
```

Das Beispiel *Akku-Sensor* (*+ Gerät → Erweitert: Projekt, Vorlage, Schutz → Aus Beispiel*) ist fertig zum Ausprobieren.

| Aufruf | Bedeutung |
|---|---|
| `node.sleepWhenDone()` | fertig für dieses Aufwachen: schlafen, sobald Werte, Logs und HA-Befehle durch sind. `node.sleepWhenDone(60)` schläft diesmal 60 s. Bei jedem Aufwachen neu aufrufen. Länger als die *Schlafdauer*: Home Assistant zeigt die Sensoren dazwischen als *nicht verfügbar* (`expire_after` richtet sich nach der *Schlafdauer*) – dann besser die *Schlafdauer* auf den längsten Wert stellen; das Build-Log warnt. |
| `node.wakeReason()` | `SyWake::Start` (Einschalten, Reset, Flashen), `SyWake::Timer`, `SyWake::Pin` – ESP8266: der RST-Taster im Schlaf meldet ebenfalls `Timer` |
| `node.wakeCount()` | Aufwachen seit dem Einschalten |
| `node.stayAwake()` | *Wach bleiben* ist gesetzt – das Gerät schläft nicht |

Ohne `sleepWhenDone()` schläft das Gerät trotzdem nach *Höchstens wach*. Das Build-Log weist darauf hin.

Jedes Aufwachen ist ein neuer Start: `setup()` läuft wieder, normale Variablen sind zurückgesetzt. Werte, die bleiben müssen, gehören in [Persist-Variablen](block-persist.html) (Flash) – die aber selten schreiben, nicht bei jedem Aufwachen.

## Was das Gerät bei jedem Aufwachen tut

1. Ausgänge aus der Pin-Tabelle gehen sofort auf ihren Ruhepegel (ESP32: Sie wurden im Schlaf auf diesem Pegel gehalten).
2. WLAN und Broker, dann holt es die retained Befehle aus Home Assistant (Schalter, Zahl, Auswahl). **Letzte Änderung gewinnt:** Hat dein Code einen Wert vor Ort geändert (z. B. Taster am Gerät), überschreibt das Gerät den alten Befehl.
3. Dein Code meldet; `sleepWhenDone()` → Schlaf.

Die Home-Assistant-Discovery sendet das Gerät nur beim ersten Start (und nach neuer Firmware); sie bleibt retained am Broker. Reicht die Wachzeit nicht für alle Einträge, setzen die nächsten Wachzyklen sie fort. Nach einem Neustart von Home Assistant liest HA sie von dort, auch während das Gerät schläft.

Nach dem Einschalten oder Flashen bleibt das Gerät länger wach (bis 300 s), wenn es das Netzwerk nicht erreicht – Zeit, um das WLAN per Hotspot oder Improv einzurichten. Danach schläft es trotzdem; den Neustart ohne Netz des Bausteins *network* gibt es mit Tiefschlaf nicht (sonst begänne die Wartezeit immer neu und der Akku wäre bald leer).

## Schneller Wiederanschluss und sicheres Senden über WLAN

Ab Geräte-Bibliothek 0.17.0. Normalerweise nichts einzustellen; die Werte unten sind Defines (Geräte-Panel → Reiter **Parameter**).

- **Schneller Wiederanschluss (ESP32):** Nach dem Tiefschlaf verbindet sich das Gerät direkt mit dem letzten Access-Point, statt zu suchen (etwa 1 s statt mehrerer). Kanal und Access-Point liegen nur im RTC-Speicher – nie im Flash oder im Log. Klappt das nicht, sucht das nächste Aufwachen normal; nach 2 Fehlschlägen in Folge pausiert der schnelle Weg für 20 Aufwachen. `SY_WIFI_FAST` = `0` schaltet ihn ab, `SY_WIFI_FAST_MS` (3000) ist die Wartezeit, bevor gesucht wird.
- **Vor dem Schlafen** wartet das Gerät bis zu 2 s (`SY_SLEEP_DRAIN_MS`), bis der Broker alles Gesendete bestätigt. Ohne Bestätigung verbindet es sich **einmal** neu und sendet alles erneut – nicht, wenn *Höchstens wach* erreicht ist.
- Bei dieser Wiederholung läuft dein Code weiter und kann erneut publishen: Ereignisse (Zähler, Tastendrücke, „Tür geöffnet“) idempotent auslegen – einen Zustand oder eine laufende Nummer senden statt „+1“.
- Die Discovery für Home Assistant gilt erst nach dieser Bestätigung als angekommen; sonst sendet das nächste Aufwachen sie erneut.
- `SY_SLEEP_DIAG` = `1` ist eine Messhilfe (ESP32, nie in normalen Builds): je Aufwachen eine Zeile im RTC-Speicher (Zeiten bis WLAN, Broker und Abgleich, Wachzeit), ausgegeben als `[I] diag …` beim nächsten Start mit offenem seriellen Monitor. Keine Netzwerknamen oder Adressen darin.

## Updates übers Netzwerk

Die App hält das Gerät für das Update wach: Schläft die Firmware **auf dem Gerät** (nicht die aktuelle Einstellung – so klappt auch das Umstellen auf Tiefschlaf übers Netzwerk), setzt sie *Wach bleiben* und wartet, bis das Gerät aufwacht und bestätigt (höchstens Schlafdauer + Wachzeit + 1 min; bei Schlafdauer 0 bis zu 15 min – Weck-Taster drücken). Nach dem Update – auch wenn es fehlschlägt oder abgebrochen wird – löscht die App den Merker wieder.

*Wach bleiben* gibt es auch als Schalter in Home Assistant (*Wach bleiben*, unter Konfiguration), z. B. um das Live-Log anzusehen. Es endet spätestens nach **15 Minuten** von selbst, auch wenn niemand es löscht.

## In Home Assistant

- **Sensoren** bekommen `expire_after` = 2 × Schlafdauer + 60 s. Verpasst das Gerät zwei Aufwachen, zeigt HA sie als *nicht verfügbar*. Bei Schlafdauer 0 gibt es kein festes Intervall und deshalb kein `expire_after`.
- **Schalter, Zahlen, Auswahlen** haben in Home Assistant kein `expire_after`. Bei einem toten Gerät zeigt HA weiter den letzten Zustand – auf die Sensoren oder *Zuletzt gesehen* in dieser App schauen.
- **Online** bleibt *online*, während das Gerät schläft (kein Last Will – sonst würde es bei jedem Schlaf auf offline springen). Das ist Absicht, mit einer Folge: Schalter, Zahlen und Auswahlen bleiben auch bei einem toten Gerät (Akku leer) *verfügbar*, und diese App zeigt es ebenfalls als online. Ob es lebt, zeigen die Sensoren (`expire_after`) und *Zuletzt gesehen*.
- **Knöpfe** (`HaButton`) kommen nur an, solange das Gerät wach ist; ein Druck während des Schlafs geht verloren. Über WLAN erreicht ein Befehl ein schlafendes oder getrenntes Gerät nur, wenn er retained ist (Schalter, Zahl, Auswahl). Für Befehle, die ankommen müssen, einen `HaSwitch` verwenden. Das Build-Log warnt davor. Über LoRa kommen Knöpfe an (das Gateway hält sie).

## Mit LoRa

Ab Geräte-Bibliothek 0.15.0 kann auch ein LoRa-Gerät (Baustein *lora*) schlafen – ein LoRa-Gateway nicht, es muss ständig zuhören.

- Der Funk-Stand (Zähler, letzte Befehlswerte) bleibt während des Schlafs im RTC-Speicher. Nach dem Aufwachen sendet das Gerät sofort – keine Neustart-Meldung, keine neue Discovery, kein Schreiben in den Flash.
- **Discovery über mehrere Wachzyklen** (ab 1.1.3): Wurden nicht alle Einträge fertig, sendet jeder weitere Wachzyklus zuerst den nächsten fehlenden Eintrag und dann die Werte. Mit SF11 oder SF12 in einem Band mit 1 % Sendezeit kann das viele Wachzyklen dauern; Werte kommen in dieser Zeit seltener. Fehlt danach ein Eintrag, weil der Funk stark gestört war oder das Gateway neu gestartet hat: das Gerät neu starten oder den MQTT-Befehl `discovery` senden.
- **Befehle:** Über LoRa gibt es keinen retained Befehl beim Broker. Das Gateway hält Befehle aus Home Assistant – auch Knopfdrücke –, bis das Gerät sie bestätigt. Sie kommen im Empfangsfenster nach dem nächsten Paket des Geräts an; hat das Gerät in einem Wachzyklus nichts zu senden, fragt es trotzdem kurz beim Gateway nach. Werte von Schaltern, Zahlen und Auswahlen übersteht der Schlaf im RTC-Speicher.
- Das Gateway meldet das Gerät nach 30 Minuten ohne Paket *offline*. *Schlafzeit* + *Höchstens wach* unter 30 Minuten wählen; sonst warnt das Build-Log. Weckt auch der Weckpin, bei SF11 oder SF12 in einem Band mit 1 % und bei SF8 oder SF9 in einem Band mit 0,1 % höchstens 20 Minuten Schlafzeit wählen: Darüber kann das Gerät als offline erscheinen, wenn der Weckpin oft auslöst (etwa alle 1 bis 3 Minuten) und die Sendezeit verbraucht ist. Mit Schlafzeit 0 (nur Weckpin) ist das Gerät zwischen den Aufwachvorgängen in Home Assistant offline.
- Vor dem Schlafen bringt das Gerät ein laufendes Senden zu Ende und wartet auf die Bestätigung; Wiederholungen beginnen nur in den ersten 3 s (`SY_LORA_SLEEP_FINISH_MS`) und im Sendezeit-Budget. Nur ein Paket, das danach noch unbestätigt ist, geht verloren, und Werte, die noch auf Sendezeit warten, entfallen – beides zählt in *LoRa verlorene Pakete*. Der nächste Wachzyklus sendet frische Werte.
- Das Build-Log zeigt die Sendezeit je Paket; ab SF10 warnt es, wie viele Werte pro Stunde passen.

## ESP8266
Der ESP8266 kann nur per Reset aufwachen. Für den Timer **GPIO16 (D0) mit RST verbinden** – die App lehnt GPIO16 dann in der Pin-Tabelle ab.

- Bei manchen Boards (z. B. manche NodeMCU/D1-mini-Nachbauten) **klappt das Flashen über USB nicht, solange die Brücke steckt**. Zum Flashen abziehen, danach wieder stecken.
- Ein Taster zwischen RST und GND weckt das Gerät jederzeit. Der ESP8266 kann das nicht vom Timer unterscheiden – beides zählt als `SyWake::Timer`.
- Höchstens 3 Stunden Schlaf (Grenze des Chips).

## ESP32

- Weck-Pins: ESP32 GPIO 0, 2, 4, 12–15, 25–27, 32–39; ESP32-S2/S3 GPIO 0–21; ESP32-C3 GPIO 0–5; ESP32-C6 GPIO 0–7. Die App prüft den Pin.
- Der Weck-Pin braucht einen **festen Pegel**: Pull-up (weckt bei low) oder Pull-down (weckt bei high). Auf die internen Pull-Widerstände im Tiefschlaf ist kein Verlass – einen **externen** Widerstand verwenden (z. B. 10 kΩ gegen den Ruhepegel), dazu Taster oder Kontakt zum anderen Pegel.
- Geprüft am ESP32-C3 (Wecken per Pin und per Timer). ESP32 und ESP32-S2/S3 nutzen denselben Ablauf, sind aber noch ungeprüft.
- Ausgänge halten im Schlaf ihren Pegel (Pin-Hold), ein Relais klackt also nicht.

## Akku-Laufzeit

Der Strom im Schlaf hängt vor allem vom Board ab: USB-Seriell-Chip, Spannungsregler und Power-LED brauchen oft mehr als der Chip selbst (Milliampere statt Mikroampere). Für lange Akku-Laufzeit ein nacktes Modul oder ein Board für Akku-Betrieb verwenden.
