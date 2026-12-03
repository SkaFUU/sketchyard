# Impulszähler S0 → Energie-Dashboard

Zählt die Impulse eines Stromzählers mit S0-Ausgang (Hutschienen-Zwischenzähler) und meldet an
Home Assistant:

| Entität | Inhalt |
|---|---|
| Energie | kWh seit dem Start, `total_increasing` → im **Energie-Dashboard** auswählbar |
| Leistung | aktuelle Leistung in W, aus dem Abstand der Impulse |
| Impulse pro kWh | Einstellung (unter *Konfiguration*), neustartfest |

**Anschluss:** S0+ an `S0_PIN` (4), S0− an GND. Der interne Pull-up genügt bei kurzen Leitungen;
bei langen Leitungen einen externen 4,7-kΩ-Pull-up nach 3,3 V vorsehen.

**Impulse pro kWh** stehen auf dem Zähler (z. B. „1000 imp/kWh“). Startwert als Parameter
`IMPULSE_PRO_KWH`, später in HA änderbar.

**Neustart:** Die Energie beginnt wieder bei 0. HA erkennt das bei `total_increasing` als Neustart
des Zählers und rechnet im Dashboard ohne Sprung weiter.

**Leistung:** aus dem Abstand der letzten beiden Impulse. Kommen keine Impulse mehr, fällt der Wert
langsam ab und ist nach 5 min 0. Bei kleinen Leistungen ist die Anzeige darum träge (bei 1000
imp/kWh und 100 W kommt nur alle 36 s ein Impuls).
