# Persist-Variablen

Variablen, die Neustart, Stromausfall und OTA-Update überstehen – Zähler, Betriebsstunden, Sollwerte, ein Name. `Persist<…>` vor den Typ schreiben, sonst geht alles wie mit einer normalen Variable:

```cpp
Persist<uint32_t> runMinutes("op_minutes", 0);    // Schlüssel, Startwert
Persist<float> setpoint("setpoint", 21.5f);
Persist<bool> holiday("holiday", false);
Persist<String> label("label", "Pumpe");

struct Cfg { int16_t offset; bool summer; };
Persist<Cfg> cfg("cfg", {0, false}, 2);             // 2 = Version der Struktur

void loop() {
  node.loop();
  if (io.BUTTON.clicked()) runMinutes++;
  if (setpoint > 25) setpoint = 25;
  cfg->offset = 3;                                  // Feld direkt ändern
}
```

Das Beispiel **Betriebsstunden-Zähler** in der Galerie zeigt es mit Home Assistant.

## Typen

Zahlen, `bool`, `enum`, Strukturen ohne Zeiger (bis 512 Byte) und `String` (bis 512 Zeichen). Arrays kommen in eine Struktur.

## Schlüssel

Das erste Argument ist der Name im Flash. Jede Variable braucht einen eigenen Schlüssel; nicht ändern, sonst beginnt der Wert neu. Bekommen zwei Variablen denselben Schlüssel, meldet `node.begin()` einen Fehler im Log: Die zweite behält ihren Startwert und wird nicht gesichert, die erste bleibt unberührt. Dasselbe gilt für `SyKeep`-Namen – auch sie müssen im Sketch eindeutig sein.

## Wann wird gesichert?

- Beim Start liest `node.begin()` alle Werte.
- Änderungen werden **gebündelt, höchstens einmal je Intervall** gesichert: Geräte-Panel → Reiter **Bausteine** → *Persist-Variablen*, Standard **60 s** (10 s bis 24 h). Für eine Variable: `runMinutes.setInterval(600);`
- **Immer** vor einem geplanten Neustart (Knopf, Befehl), dem Safe-Mode-Befehl und einem OTA-Update. Für Neustarts `node.restart()` verwenden; `ESP.restart()`/`rp2040.reboot()` sichert nicht.
- Ändert sich nichts, wird nichts geschrieben.

Ein Stromausfall oder Absturz verliert höchstens die Änderungen des letzten Intervalls.

## Flash-Verschleiß

Flash lässt sich nur begrenzt oft beschreiben (ESP32/ESP8266/RP2040: etwa 10 000 bis 100 000 Mal je Sektor; Dateisystem und NVS verteilen die Schreibvorgänge). Mit dem Standard von 60 s wird ein Wert, der sich dauernd ändert, höchstens 1440 Mal am Tag geschrieben.

- Schnelle Werte (Sekunden, Impulse) nicht direkt zählen: im RAM zählen und nur ganze Minuten oder kWh zur Persist-Variable addieren – so macht es das Beispiel.
- `setInterval(0)` sichert bei jeder Änderung. Nur für Werte, die sich selten ändern.
- `runMinutes.writes()` sagt, wie oft eine Variable seit dem Start geschrieben wurde.

## Sicher gegen falsche Werte

Jeder Wert wird mit Typkennung, Version, Länge und CRC-32 gespeichert. Passt er nicht – anderer Typ, neue Versionsnummer, beschädigt –, gilt der **Startwert**, nie ein halber Wert. `node.begin()` warnt dann im Log. Im Sketch lässt sich fragen, woher der Wert kam:

```cpp
if (cfg.from() == sy::PItem::From::Reset) node.log(SyLevel::Warn, "cfg zurückgesetzt");
```

`From::New` = noch nie gespeichert, `From::Flash` = gelesen, `From::Reset` = passte nicht. Ein anderer Typ (z. B. `int` → `float`, Zahl → Text, andere Struktur) wird erkannt; eine umbenannte Struktur gilt als anderer Typ. Wer die Felder einer Struktur ändert und den Namen behält, erhöht ihre Version (drittes Argument): Der alte Datensatz wird dann absichtlich verworfen. Nach einem Wechsel des Board-Pakets oder Compilers können Strukturen und `enum` einmal auf den Startwert zurückfallen (die Typ-Kennung hängt am Compiler); Zahlen, `bool` und Text bleiben.

## Speicher

| Board | Wo |
|---|---|
| ESP32 | NVS (Namensraum `sy`) |
| ESP8266, RP2040/RP2350 | LittleFS, Ordner `/sy` |

ESP8266 und Pico brauchen einen Dateisystem-Bereich im Flash-Layout (*Flash Size* mit FS). Liegen dort fremde Daten, formatiert Sketchyard nicht – die Werte bleiben dann nur im RAM, das Log sagt es. Flash löschen (*erase flash*) löscht auch die Werte.

Ab 1.0 ist dieses Format fest: Spätere Versionen lesen gespeicherte Werte weiter. Der NVS-Namensraum `sy` und alle Namensräume `sy_…` (WLAN, LoRa) sowie der Ordner `/sy` gehören der Lib – eigene Daten im Sketch bitte unter anderem Namen ablegen.
