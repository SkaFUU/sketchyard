# Füllstand analog mit Kalibrierung

Ein Analogsensor misst den Füllstand eines Tanks (Wasser, Regenwasser, Heizöl …). Home Assistant
zeigt ihn in Prozent. Die Umrechnung Rohwert → % stellt man **in HA** ein, ohne neu zu flashen.

**Pin-Tabelle** (Gerät → Reiter E/A): Zeile `FUELLSTAND`, Art *Analog*, Pin 32 (ESP32, ADC1 – geht
mit WLAN) / 1 (C3) / A0 (ESP8266) / 26 (Pico, ADC0). Filter 0,8 (ruhiger Wert), alle 500 ms messen.

**Kalibrieren** (in HA unter *Konfiguration* des Geräts)
1. Tank leer (oder Sensor in der Luft) → **Jetzt leer** drücken.
2. Tank voll → **Jetzt voll** drücken.

Das Gerät mittelt dabei 32 Messungen und trägt den Rohwert in *Rohwert leer* / *Rohwert voll* ein.
Die Zahlen kann man auch von Hand eintippen. Sie liegen am Broker und kommen nach jedem Neustart
zurück. Der aktuelle Rohwert steht als Diagnose-Sensor *Rohwert* daneben.

**Im Code:** `io.FUELLSTAND.setScale(roh_leer, roh_voll, 0, 100)` stellt die Skalierung zur
Laufzeit um; die Startskalierung kommt aus der Tabelle. `analogRead(FUELLSTAND)` geht weiter – der
Name ist auch die GPIO-Nummer.

**Anschluss**
- Spannungssensor 0–3,3 V direkt an den Pin. Mehr als 3,3 V über einen Spannungsteiler.
- 4–20-mA-Sensor: Widerstand 150 Ω vom Pin nach GND, Sensor in die Leitung → 0,6–3,0 V.
- ESP8266: A0 misst je nach Board 0–1 V (blanker Chip) oder 0–3,2 V (NodeMCU, D1 mini).

Bausteine: *ha* wird beim Anlegen eingeschaltet.
