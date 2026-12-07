# Sensor-Module (mitgeliefert)

Vier verbreitete Sensoren kommen als Modul mit Sketchyard (*Einstellungen → Eigene Module*: Quelle
*mitgeliefert*). Sie nutzen dasselbe Format wie ein [eigenes Modul](own-modules.html) – ein gutes Beispiel, wenn
du selbst eins schreibst.

| Art | Misst | Bus / Pins | Werte |
|---|---|---|---|
| **BMP180 / GY-68** | Temperatur, Luftdruck | I2C, Adresse 0x77 | `t()` °C, `p()` hPa |
| **ADS1115** | 4 Analogeingänge, 16 Bit | I2C, 0x48–0x4B | `a0()` … `a3()` V |
| **MPU-6050 / GY-521** | Beschleunigung, Drehung, Chip-Temperatur | I2C, 0x68 / 0x69 | `ax()` `ay()` `az()` g, `gx()` `gy()` `gz()` °/s, `t()` °C |
| **HC-SR04** | Abstand 2–400 cm | TRIG (Ausgang), ECHO (Eingang mit Interrupt) | `cm()` |

Keiner braucht eine Zusatz-Bibliothek. Sie messen ohne `delay()`: Loop, Taster und Home Assistant laufen weiter,
während der Sensor arbeitet.

## Boards

ESP32, ESP32-C3, ESP32-S3, ESP8266 und der Pico mit RP2040 (z. B. Pico W). Uno und Mega haben keine Pin-Tabelle mit Modulen.

## In der Pin-Tabelle

Geräte-Panel → Reiter **I/O** → **+ Zeile** → Art, dann die Pins (SDA/SCL bei I2C) und bei I2C die Adresse.
Mehrere I2C-Sensoren teilen sich dasselbe SDA/SCL-Paar. Eine Zeile ist **ein Chip**: zwei Zeilen mit derselben
Adresse am selben Bus sind ein Fehler in der Pin-Tabelle. In der Gerätedatei ist die Adresse eine Zahl (0x49 = `73`); ohne sie gilt die erste Adresse der Art.

```json
{ "name": "BARO", "type": "bmp180", "pin": 8, "pin2": 9, "ha": true },
{ "name": "ADC", "type": "ads1115", "pin": 8, "pin2": 9, "gain": "4.096", "ha": true },
{ "name": "IMU", "type": "mpu6050", "pin": 8, "pin2": 9 },
{ "name": "PEGEL", "type": "hc_sr04", "pin": 4, "pin2": 5, "ha": true }
```

## Im Sketch

```cpp
if (io.BARO.ok()) node.log(SyLevel::Info, "%.1f °C %.1f hPa", io.BARO.t(), io.BARO.p());
float v = io.ADC.a0();      // NAN ohne gültigen Wert
float z = io.IMU.az();      // flach liegend ≈ 1 g
float d = io.PEGEL.cm();    // NAN, wenn nichts im Bereich ist
```

Jeder Wert ist `NAN` bis zur ersten gültigen Messung und nach drei Fehlern in Folge – nie 0. `ok()` sagt, ob der
Sensor antwortet.

## Home Assistant

Mit **HA** wird jeder Wert der Zeile ein eigener Sensor: `baro_t`, `baro_p`, `adc_a0` … `adc_a3`, `imu_ax` …
`imu_t`, `pegel`. HA wird je Zeile geschaltet: der MPU-6050 ergibt 7 Entitäten – wenn du seine Werte nur im
Sketch brauchst, lass HA für diese Zeile aus. Ohne gültigen Wert ist eine Entität *nicht verfügbar*.

## Hinweise je Sensor

- **BMP180:** Druck am Sensor, nicht auf Meereshöhe umgerechnet. Misst standardmäßig alle 10 s.
- **ADS1115:** die Adresse stellt der ADDR-Pin ein (GND 0x48, VDD 0x49, SDA 0x4A, SCL 0x4B). *Bereich* ist der
  Vollausschlag: 4,096 V passt für 3,3-V-Eingänge, 6,144 V bei 5-V-Versorgung. Ein Eingang darf nie über
  Versorgungsspannung + 0,3 V gehen, egal welcher Bereich. Ein Kanal am Bereichsende gibt `NAN`, die anderen
  bleiben gültig.
- **MPU-6050:** ±2 g und ±250 °/s. AD0 an 3,3 V → Adresse 0x69. `t()` ist die Chip-Temperatur, einige Grad über
  der Luft. Beschriftung auf der Platine: XDA/XCL und INT werden nicht benutzt.
- **HC-SR04:** VCC an **5 V**. ECHO liefert 5 V, und ESP32, ESP8266 und Pico vertragen keine 5 V: Spannungsteiler
  an ECHO (1 kΩ in Reihe, 2 kΩ nach GND) oder die 3,3-V-Ausführung (HC-SR04P, RCWL-1601). ECHO braucht einen Pin
  mit Interrupt – am ESP8266 nicht GPIO16 (D0); die Pin-Tabelle meldet das. Mindestens 60 ms zwischen zwei
  Messungen (Standard 200 ms). Nichts im Bereich gibt `NAN` ohne Fehler; gar kein Echo zählt als Fehler.
