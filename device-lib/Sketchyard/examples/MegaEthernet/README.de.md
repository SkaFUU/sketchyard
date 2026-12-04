# Mega + Ethernet-Shield → Home Assistant (schlank)

Für Boards ohne die Sketchyard-Bausteine (kein ESP, kein Pico): der Baustein *ha* allein als
`SketchyardHA.h`. Das Gerät meldet sich per MQTT-Discovery in Home Assistant an – mit denselben
Entitäten wie auf dem ESP (`HaSwitch`, `HaBinarySensor`, `HaSensor` …), aber ohne OTA, Status und
Logs übers Netz. Geflasht wird über USB.

| In HA | Pins |
|---|---|
| Relay 1–4 (Schalter, nach Neustart letzter Zustand vom Broker) | 22, 23, 24, 25 – aktiv LOW |
| Contact 1–2 (Binärsensor) | 30, 31 – gegen GND, interner Pull-up |
| Voltage A0 (Spannung) | A0, 0–5 V |

Belegt vom Shield: 10 (CS), 50–52 (SPI), 4 (SD-Karte – wird abgewählt). Die Pin-Tabelle gibt es für
AVR noch nicht; die Pins stehen oben im Sketch.

**Parameter des Geräts** (Gerät → Parameter):

| Name | Beispiel |
|---|---|
| `MQTT_HOST` | `192.168.1.10` oder `homeassistant.local` |
| `MQTT_USER` | `mega` |
| `MQTT_PASS` | `!secret mqtt_passwort` (aus secrets.yaml – nie in den Code) |
| `DEVICE_ID` / `DEVICE_NAME` | `stall` / `Stall` |
| `MAC_LAST_BYTE` | bei mehreren Megas je ein anderer Wert (Zahl, z. B. 2) |

Ohne DHCP nimmt das Gerät `FIXED_IP` aus `src/config.h`. Der serielle Monitor (115200 Bd) zeigt
die Adresse.

**Größe:** rund 30 KB Flash und 2,5 KB RAM von 8 KB – Platz für eigene Logik. Ein Uno/Nano (2 KB
RAM) reicht dafür nicht.

**Bibliothek Ethernet** (2.0.2) wird beim Anlegen eingetragen und geht mit W5100, W5200 und W5500.
