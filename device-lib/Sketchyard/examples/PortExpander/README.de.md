# Port-Expander PCF8574

Ein PCF8574-Modul bringt 8 Pins über I2C dazu. Hier steuert P0 eine LED (in Home Assistant als
Schalter), ein Taster an P3 schaltet sie um.

**Pin-Tabelle** (Gerät → Reiter E/A) – beim Anlegen passend zum Board eingetragen:

| Name | Art | Pin (ESP32 / C3 / ESP8266 / Pico) | Einstellung |
|---|---|---|---|
| EXP | PCF8574 | SDA 21 / 6 / 4 (D2) / 4, SCL 22 / 7 / 5 (D1) / 5 | Adresse 0x20, INT optional |
| LED | Ausgang | EXP.0 | aktiv LOW, in HA als Schalter |
| BUTTON | Taster | EXP.3 | gegen GND |

**Verdrahtung:** VCC des Moduls an **3,3 V** (nicht 5 V – seine Pull-ups legen SDA/SCL auf VCC).
LED: 3,3 V → 330 Ω → Anode, Kathode → P0. Taster zwischen P3 und GND, kein Widerstand nötig.

Die Kanäle ziehen nur nach Low kräftig; High liefert etwa 0,1 mA. Lasten deshalb gegen VCC
anschließen und *aktiv LOW* lassen. Pull-down, PWM und Zähler gehen an Expander-Pins nicht.

**Adresse:** Brücken A0–A2 alle an GND = 0x20. Ein PCF8574**A** antwortet auf 0x38 – Adresse in der
Tabelle ändern. Ohne INT fragt das Gerät das Modul alle 20 ms ab. Fällt das Modul vom Bus, steht
das einmal im Log; ist es wieder da, werden die Ausgänge neu geschrieben.

Bausteine: *ha* wird beim Anlegen eingeschaltet.
