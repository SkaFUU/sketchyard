# Modbus TCP (lesen)

Die Art **Modbus TCP** liest je Zeile der Pin-Tabelle einen Wert aus einem Gerät im Netz: Wechselrichter,
Stromzähler, Wärmepumpe, SPS. Sie braucht keinen Pin – das Gerät holt den Wert über WLAN oder Ethernet.
Die Art kommt mit Sketchyard mit (*Einstellungen → Eigene Module*: Herkunft *mitgeliefert*) und nutzt dasselbe
Format wie ein [eigenes Modul](own-modules.html).

**Nur lesen.** Schreiben (Register oder Coils setzen) kommt später.

## Boards

ESP32, ESP32-C3, ESP32-S3, ESP8266 und Pico mit Netz (Pico W über WLAN, WIZnet W5500-EVB-Pico über Ethernet).
Das Gerät braucht den Baustein [network](block-network.html). Ohne Netz, auf AVR-Boards und auf dem Pico 2
meldet die Pin-Tabelle einen Fehler.

## In der Pin-Tabelle

Geräte-Panel → Reiter **E/A** → **+ Zeile** → Art *Modbus TCP*. Statt der Pin-Auswahl steht *Netzwerk, kein
Pin*. Die Felder:

| Feld in der App | Standard | Bedeutung |
|---|---|---|
| Geräte-Adresse | – (Pflicht) | IPv4-Adresse (empfohlen, z. B. `192.0.2.50`) oder Hostname |
| Port | 502 | TCP-Port des Geräts |
| Unit-ID | 1 | Slave-Adresse 0–255; bei einem Gateway das Gerät dahinter |
| Tabelle | holding | `holding` (FC3), `input` (FC4), `coil` (FC1), `discrete` (FC2) |
| Register | 0 | Adresse wie gesendet, beginnt bei 0 – *40001* im Handbuch ist oft 0 |
| Datentyp | u16 | `u16`, `s16` (ein Register), `u32`, `s32`, `f32` (zwei Register) |
| Wortfolge | abcd | nur bei zwei Registern: `abcd` = hohes Wort zuerst, `cdab` = niedriges zuerst |
| Faktor | 1 | Wert = Rohwert × Faktor, z. B. 0,1 |
| Messen alle ms | 1000 | wie oft gelesen wird, mindestens 100 |
| Einheit, Nachkommastellen | – | für Home Assistant |

Bei `coil` und `discrete` wird immer genau ein Bit gelesen; der Datentyp zählt dort nicht.

In der Gerätedatei sieht eine Zeile so aus:

```json
{ "name": "LEISTUNG", "type": "modbus_tcp", "host": "192.0.2.50", "table": "holding", "reg": 4,
  "datatype": "f32", "unit": "W", "precision": 1, "ha": true, "device_class": "power" }
```

## Home Assistant

Mit **HA** wird aus einem Register ein *Sensor*, aus `coil`/`discrete` ein *Binärsensor*. Bis zum ersten
gültigen Wert und nach drei Fehlern hintereinander ist die Entität **nicht verfügbar** – Sketchyard schickt
dann nie eine 0.

## Im Sketch

```cpp
if (io.LEISTUNG.ok()) node.log(SyLevel::Info, "%.1f W", io.LEISTUNG.value());
if (io.PUMPE.isOn()) { /* … */ }
```

- `value()` – letzter gültiger Wert, `NAN` ohne gültigen Wert
- `ok()` – `true`, solange das Gerät antwortet (`false` nach drei Fehlern hintereinander)
- `isOn()` – Coil oder Digitaleingang ist an
- `exception()` – Code der letzten Modbus-Ausnahme dieser Zeile (2 = Register gibt es nicht …), 0 = keine

## Verhalten im Netz

- Alle Zeilen mit derselben Adresse und demselben Port teilen sich **eine** Verbindung und werden
  nacheinander gelesen – nie zwei Anfragen gleichzeitig an ein Gerät.
- Eine Anfrage wartet höchstens 1 Sekunde auf die Antwort. Das Warten auf die Antwort blockiert nicht: `loop()`,
  Tasten und Home Assistant laufen weiter.
- Der **Verbindungsaufbau** kann kurz blockieren (bis 0,5 s, je Durchlauf höchstens ein Aufbau). Ist ein Gerät
  nicht erreichbar, folgt danach eine Pause bis zum nächsten Versuch – es blockiert also nicht jede Runde.
- Antwortet ein Gerät nicht oder falsch, wird die Verbindung getrennt und nach einer Pause neu aufgebaut:
  1 s, 2 s, 4 s … höchstens 30 s. Eine Modbus-Ausnahme (z. B. falsches Register) trennt die Verbindung nicht.
- Ein **Hostname** wird beim Verbindungsaufbau aufgelöst; das kann länger blockieren (auf dem ESP32 ohne eigene Zeitgrenze). Eine feste IP-Adresse
  (DHCP-Reservierung im Router) ist besser.

## Wenn kein Wert kommt

- Adresse, Port und Unit-ID prüfen – viele Geräte erlauben Modbus TCP erst nach dem Einschalten im Menü.
- Register um eins verschieben: manche Handbücher zählen ab 1 (*40001* = Register 0).
- Unsinnige Werte bei 32 Bit: die andere Wortfolge versuchen.
- `exception()` im Sketch zeigt, was das Gerät meldet (1 = Funktion nicht unterstützt, 2 = Register gibt es
  nicht).
