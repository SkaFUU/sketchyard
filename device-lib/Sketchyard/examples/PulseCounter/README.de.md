# Impulszähler S0 → Energie-Dashboard

Zählt die Impulse eines Stromzählers mit S0-Ausgang (Hutschienen-Zwischenzähler) und meldet an
Home Assistant:

| Entität | Inhalt |
|---|---|
| Energy (Energie) | kWh, `total_increasing` → im **Energie-Dashboard** auswählbar |
| Power (Leistung) | aktuelle Leistung in W, aus dem Abstand der Impulse |
| Pulses per kWh | Impulse pro kWh, Einstellung (unter *Konfiguration*), neustartfest |

**Pin-Tabelle** (Gerät → Reiter E/A): Zeile `S0`, Art *Impuls*, Pin 25 (ESP32) / 3 (C3) /
14 = D5 (ESP8266) / 3 (Pico). Sperrzeit 50 ms (ein S0-Impuls ist ≥ 30 ms lang).

**Anschluss:** S0+ an den Pin, S0− an GND. Der interne Pull-up genügt bei kurzen Leitungen;
bei langen Leitungen einen externen 4,7-kΩ-Pull-up nach 3,3 V vorsehen.

**Impulse pro kWh** stehen auf dem Zähler (z. B. „1000 imp/kWh“). Startwert als Parameter
`PULSES_PER_KWH`, später in HA änderbar.

**Zählerstand behalten:** Der Stand übersteht Neustart (Reset-fester RAM), OTA-Update und
Stromausfall (Flash). In den Flash schreibt das Gerät alle 10 min, wenn sich etwas geändert hat,
und immer vor OTA und Neustart – nach einem Stromausfall fehlen also höchstens die Impulse der
letzten 10 min. Einstellbar in der Tabelle („In den Flash alle … min“). Das Log zeigt beim Start,
woher der Stand kam.

**Leistung:** aus dem Abstand der letzten beiden Impulse. Kommen keine Impulse mehr, fällt der Wert
langsam ab und ist nach 5 min 0. Bei kleinen Leistungen ist die Anzeige darum träge (bei 1000
imp/kWh und 100 W kommt nur alle 36 s ein Impuls).
