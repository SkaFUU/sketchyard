# Akku-Sensor

Akku-Gerät mit Tiefschlaf (Baustein *sleep*). Wacht alle 5 Minuten auf, misst den Akku, meldet an
Home Assistant und schläft wieder:

| Entität | Inhalt |
|---|---|
| Battery | Akku-Spannung in V |
| Wake reason | `start` (Einschalten, Reset, Flashen), `timer`, `pin` |
| Wake-ups | Aufwachen seit dem Einschalten |
| Wach bleiben | Schalter (Konfiguration): hält das Gerät wach, höchstens 15 min |

**Verdrahtung:** Spannungsteiler 1:1 (z. B. 2 × 100 kΩ) von Akku-Plus nach GND, Mitte an `BAT_PIN`
(Standard GPIO34 beim ESP32, 0 beim C3/C6, 1 beim S2/S3, A0 beim ESP8266). Andere Teiler: `BAT_FACTOR`.

**ESP8266:** GPIO16 (D0) mit RST verbinden, sonst kann der Timer ihn nicht wecken. Bei manchen
Boards klappt das Flashen über USB nicht, solange die Brücke steckt – zum Flashen abziehen. A0 misst
beim nackten Modul 0–1 V, beim NodeMCU/D1 mini 0–3,2 V: `BAT_ADC_FULL_MV` passend setzen.

## Tiefschlaf

Gerät → Bausteine → *Tiefschlaf*: Schlafdauer (Standard 300 s), höchstens wach (30 s), Weck-Pin (ESP32).

```cpp
void loop() {
  node.loop();
  static bool done = false;
  if (done) return;
  done = true;
  battery.setValue(readBatteryV());
  node.sleepWhenDone();  // schlafen, sobald alles gesendet ist
}
```

- Jedes Aufwachen ist ein neuer Start: `setup()` läuft wieder, normale Variablen sind zurückgesetzt.
- `node.sleepWhenDone()` wartet, bis Werte, Logs und die retained HA-Befehle durch sind.
- Updates übers Netzwerk: Die App hält das Gerät selbst wach und wartet auf das nächste Aufwachen.
- In Home Assistant werden die Sensoren *nicht verfügbar*, wenn das Gerät zweimal nicht aufwacht.

Mehr: Doku-Seite *Baustein sleep*.
