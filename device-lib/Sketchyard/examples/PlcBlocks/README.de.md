# SPS-Helfer: Zähler, Hysterese, Entprellen, Blinker

Zeigt die Hilfsbausteine aus `SketchyardPLC.h` an einem kleinen Behälter:

| Baustein | Hier | Verhalten |
|---|---|---|
| `plc::HYST` | Pumpe PUMP | ein bei LEVEL ≥ 80 %, aus bei ≤ 20 % – dazwischen bleibt sie, wie sie ist |
| `plc::DEBOUNCE` | Schwimmerschalter FLOAT | „Überlauf“ erst, wenn der Schalter 3 s lang an ist (und ebenso lange aus) – schwappendes Wasser zählt nicht |
| `plc::CTU` | Stück-Sensor PART | zählt jede steigende Flanke; Q = Los voll (Stand ≥ Losgröße) |
| `SyKeep` | Stückzahl | der Stand übersteht Neustart, OTA-Update und Stromausfall |
| `plc::BLINK` | Lampe LAMP | blinkt 0,5 s/0,5 s, solange das Los voll ist, schnell bei Überlauf |

**Home Assistant:** Stückzahl, Losgröße (Einstellung, neustartfest), Knopf „Reset count“, „Batch full“,
„Overflow“ (Problem), Füllstand und Pumpe.

**Pin-Tabelle** (Gerät → Reiter E/A): LEVEL (Analog), FLOAT und PART (Eingänge gegen GND), PUMP und
LAMP (Ausgänge, aktiv LOW). Der Füllstand wird in `setup()` auf 0–100 % skaliert.

**Stand behalten:** `SyKeep piecesKeep(pieces.CV, "pieces");` – dieselbe Regel wie beim Impulszähler:
Reset-fester RAM bei jeder Änderung, Flash höchstens alle 10 min (nur bei Änderung) und immer vor OTA
und Neustart. Nach einem Stromausfall fehlen also höchstens die Stücke der letzten 10 min. ESP32,
ESP8266 und RP2040; bis zu 8 gehaltene Werte je Gerät (zusammen mit Impulszählern). Der Schlüssel ist
der Name im Flash: nie ändern.

Startwerte (Schwellen, Entprellzeit, Losgröße) sind Parameter in `src/config.h`.
