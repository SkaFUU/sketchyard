# Baustein lora

Funk statt WLAN: Das Gerät schickt seine Home-Assistant-Entitäten verschlüsselt per LoRa (SX1262) an ein Gateway, das sie an MQTT weitergibt. Dein Code bleibt derselbe wie bei einem WLAN-Gerät – `HaSensor`, `HaSwitch`, Pin-Tabelle mit **HA** funktionieren unverändert.

Geräte-Panel → Reiter **Bausteine** → *LoRa*. Nur ESP32-Boards mit SX1262 (z. B. Heltec Wireless Tracker). Braucht den Baustein *ha*; ersetzt den Baustein *network* (beide zusammen gehen in dieser Version nicht). *status* und *logs* gehen nicht über Funk – zu viel Sendezeit.

<div class="callout"><p>Das Sketchyard-Gateway (Baustein <code>lora_gateway</code>) kommt mit der nächsten Version. Bis dahin sendet das Gerät, aber nichts gibt die Werte an Home Assistant weiter.</p></div>

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| `key` | Schlüssel des Geräts, 32 Hex-Ziffern (16 Byte), **immer als `!secret`** – je Gerät ein eigener | – |
| `frequency` | Frequenz in MHz, muss ganz in einem EU868-Teilband liegen | `869.525` |
| `bandwidth` | Bandbreite in kHz: 62.5, 125, 250, 500 | `125` |
| `spreading_factor` | 7–12: höher = weiter, aber länger in der Luft | `7` |
| `coding_rate` | `4/5` … `4/8` | `4/6` |
| `sync_word` | ein Byte; Gateway und Geräte brauchen denselben | `0x12` |
| `tcxo` | Spannung des TCXO in Volt, `0` = Quarz ohne TCXO | `1.8` |
| `power` | Sendeleistung in dBm, höchstens was das Teilband erlaubt (869,4–869,65 MHz: 27 dBm, SX1262: 22) | `22` |
| `pins` | `nss`, `sck`, `mosi`, `miso`, `rst`, `busy`, `dio1` – nur bei anderen Boards | Heltec Wireless Tracker |

```yaml
sketchyard:
  version: 0.9.0
  lora:
    key: !secret lora_key_tracker
  ota: true
  ha: true
```

Einen Schlüssel erzeugst du unter **Einstellungen → Secrets** (z. B. `lora_key_tracker`, 32 Zeichen aus 0–9 und a–f). Das Gateway bekommt denselben Schlüssel. Nie in die Gerätedatei schreiben – die App lehnt Klartext ab.

## Sendezeit (Duty Cycle)

In EU868 darf ein Gerät je Teilband nur einen Teil der Zeit senden – im Standard-Teilband 869,4–869,65 MHz **10 %** (6 Minuten pro Stunde). Sketchyard rechnet die Sendezeit jedes Pakets aus und sendet nicht, wenn das Budget der letzten Stunde aufgebraucht ist; die Werte warten dann in der Warteschlange (neue Werte derselben Entität ersetzen die alten). Außerhalb eines EU868-Teilbands baut die App gar nicht erst.

Mehrere Werte, die innerhalb von 2 s anfallen, gehen in einem Paket. Nach jedem Paket hört das Gerät 1,5 s auf Befehle vom Gateway (Schalter, Zahlen aus HA).

## Sicherheit

Jedes Paket ist mit AES-CCM verschlüsselt und signiert und trägt einen Zähler. Das Gateway verwirft Pakete mit falschem Schlüssel oder altem Zähler (Wiederholung), das Gerät genauso Befehle. Der Zähler übersteht Neustarts (im Flash, nur alle 64 Pakete geschrieben).

## In Home Assistant

Dieselben Entitäten wie über WLAN, dazu als Diagnose:

| Entität | Bedeutung |
|---|---|
| *LoRa Sendezeit verbraucht* | verbrauchte Sendezeit der letzten Stunde in % des Budgets – bei 100 % wartet das Gerät |
| *LoRa verworfene Befehle* | verworfene Befehle (falscher Schlüssel, Wiederholung) |

Zuletzt gesehen, RSSI, SNR und Paketverlust meldet das Gateway.

## Im Code

Nichts Besonderes – derselbe Code wie über WLAN. Ein GPS-Tracker mit einer *GPS*-Zeile (Häkchen **HA**) in der Pin-Tabelle:

```ino io=gnss
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSensor speed("speed");

uint32_t last = 0;

void setup() {
  node.begin();
  speed.setName("Speed");
  speed.setUnitOfMeasurement("km/h");
}

void loop() {
  node.loop();  // also sends the position (pin table, HA checkbox)
  if (millis() - last > 60000 && io.GPS.valid()) {  // once a minute is enough – airtime
    last = millis();
    speed.setValue(io.GPS.speedKmh());
  }
}
```

Sende nur, was nötig ist: Jede Minute ein Wert ist für LoRa viel. Beim ersten Verbinden schickt das Gerät die Beschreibung aller Entitäten (einige Sekunden Sendezeit).

| Aufruf | Bedeutung |
|---|---|
| `node.lora().airtimePermille()` | verbrauchte Sendezeit in ‰ des Budgets |
| `node.lora().waiting()` | true, solange das Budget aufgebraucht ist |
| `node.lora().lastRssi()`, `lastSnr()` | Empfang des letzten Befehls vom Gateway |
