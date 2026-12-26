# Baustein network

Verbindet das Gerät mit deinem Netz: **WLAN** auf ESP32, ESP8266 und Pico W / Pico 2 W, **Ethernet** auf RP2040/RP2350-Boards mit WIZnet W5500, W5100S oder ENC28J60 und auf dem WT32-ETH01 (ESP32 mit LAN8720). DHCP, der Gerätename als Hostname, Neuverbindung von selbst.

Geräte-Panel → Reiter **Bausteine** → *Netzwerk*. Neue Geräte haben ihn eingeschaltet.

## WLAN

| Einstellung | Bedeutung | Standard |
|---|---|---|
| *WLAN-Name (Secret)*, *WLAN-Passwort (Secret)* | Secrets aus *Einstellungen → Secrets* | `wifi_ssid`, `wifi_password` |
| *WLAN über USB einrichten* | gleich nach dem Flashen im Browser: *WLAN einrichten* schickt Name und Passwort übers Kabel (Improv). Das Gerät hört darauf in den ersten 30 s nach dem Start, im Safe-Mode und solange es kein WLAN hat | an |
| *WLAN-Notfall-Hotspot* | findet das Gerät ein paar Minuten lang sein WLAN nicht, öffnet es den Hotspot **`<gerät>-setup`** mit einer Einrichtungsseite – das neue WLAN am Handy eingeben, ohne neu zu bauen | aus |
| *Hotspot nach (min ohne WLAN)* | 1–60 | 3 |
| *Hotspot-Passwort (Secret, mind. 8 Zeichen)* | ein offener Hotspot geht nicht – z. B. `ap_password` anlegen | – |
| *Sendeleistung (ESP32/ESP8266)* | nur bei WLAN-Problemen: weniger Leistung kann Boards mit schlecht angepasster Antenne helfen, kann es aber auch verschlechtern – vergleichen. Board „Nologo ESP32C3 Super Mini“: Standard 8,5 dBm (Antenne), „voll“ schaltet zurück | Maximum (C3 SuperMini: 8,5 dBm) |

Ein über USB oder den Hotspot eingegebenes WLAN wird am Gerät gespeichert und **vor** dem einkompilierten probiert. Der Baustein *status* meldet, ob ein gespeichertes WLAN in Gebrauch ist (nie Name oder Passwort); *gespeichertes WLAN löschen* im Arbeitsplatz geht zurück zum einkompilierten.

Mehrere Access-Points mit gleichem Namen (Mesh, Repeater): Das Gerät probiert den stärksten zuerst, dann die anderen.

**Hotspot als Rückfall für neue Geräte:** Steht `ap_password` (8–63 Zeichen) in *Einstellungen → Secrets*, bietet der Assistent *Neues Gerät* in Schritt 3 *Hotspot als Rückfall* an und hakt ihn vor (3 Minuten, Passwort `ap_password`). Ohne Hotspot empfiehlt ihn das Geräte-Panel: Ein geändertes WLAN-Passwort hieße sonst Gerät holen und per USB neu einrichten.

## Ethernet (Pico)

| Einstellung | Bedeutung | Standard |
|---|---|---|
| Chip | W5500, W5100S oder ENC28J60 | W5500 |
| CS-Pin | Chip-Select am SPI-Bus | 17 (WIZnet W5500-EVB-Pico/-Pico2) |

Feste MAC-Adresse (die DHCP-Reservierung bleibt, wenn du das Board tauschst): Geräte-Panel → Reiter **Parameter**, `SY_ETH_MAC` = `"02:00:00:00:00:01"`.

## Ethernet am ESP32 (WT32-ETH01)

Board **WT32-ETH01** wählen: Die Bausteine schlagen dann *Ethernet* mit dem Chip **LAN8720** vor (kein CS-Pin, der Chip hängt fest am ESP32). Geht derzeit nur mit dem Board WT32-ETH01 (andere ESP32-Boards mit LAN8720 haben andere, ungetestete Pins) und braucht die Geräte-Bibliothek 0.19.0 oder neuer. Die vom Ethernet belegten Pins (IO0, 16, 18, 19, 21, 22, 23, 25, 26, 27) sperrt die Pin-Tabelle; frei sind IO2, 4, 5, 12, 14, 15, 17, 32 und 33, dazu 35, 36, 39 nur als Eingang. IO2, 12 und 15 sind Strapping-Pins, IO1/IO3 die serielle Schnittstelle. Der Baustein *sleep* geht mit Ethernet nicht (der Netzwerk-Chip bleibt an). Die MAC-Adresse kommt fest aus dem ESP32.

**Strom:** Das WT32-ETH01 über den **5-V-Pin** versorgen (5 V vom USB-Seriell-Adapter oder einem Netzteil). Der 3,3-V-Ausgang eines USB-Seriell-Adapters (z. B. CH340) reicht nicht für Ethernet: Das Board startet zwar, aber das Netzwerk kommt nie hoch.

Das Board hat kein USB: Das **erste Flashen** geht über einen USB-Seriell-Adapter mit **3,3 V** (TX→RXD0, RX→TXD0, GND, 3V3) – IO0 beim Einschalten auf GND legen, danach IO0 wieder lösen. Danach flasht du per OTA übers Netz. Flashen am Handy geht mit diesem Board nicht.

**Hängt beim Einschalten:** Das kann vorkommen – der 50-MHz-Oszillator (eingeschaltet über IO16) treibt beim Booten IO0, dann startet der ESP32 nicht richtig. Abhilfe laut Erfahrungsberichten: ein Elko mit etwa **470 µF** zwischen EN und GND (100 µF reicht oft nicht). Keine langen Steckbrücken an IO0 – dort liegt der 50-MHz-Takt.

**WLAN als Rückfall** (Gerätebibliothek 0.23.0 oder neuer): Unter dem Chip LAN8720 *WLAN als Rückfall* einschalten und die WLAN-Secrets wählen. Ist das LAN länger weg als *WLAN nach* (Standard 20 s, 5–600 s), verbindet sich das Gerät per WLAN; ist das LAN 10 s wieder da, schaltet es das WLAN wieder ab. MQTT verbindet sich nach jedem Wechsel sofort neu. Nur am WT32-ETH01; die IP-Adresse wechselt mit der Schnittstelle (DHCP).

## Lange ohne Netz

Nach **60 s** ohne Verbindung startet das Gerät neu (`restart_s` in der Gerätedatei). Mit eingeschaltetem Hotspot gilt das erst nach 30 Minuten. Die Ausgänge der Pin-Tabelle behalten bei Neuverbindungen ihren Zustand; ein Neustart setzt sie auf ihren Wert *Nach dem Start*.

## In der Gerätedatei

```yaml
sketchyard:
  network:
    type: wifi
    ssid: !secret wifi_ssid
    password: !secret wifi_password
    improv: true
    hotspot:
      after_min: 3
      password: !secret ap_password
```

## Im Code

| Aufruf | Bedeutung |
|---|---|
| `node.online()` | Netzwerk da |
| `node.ip()` | IP-Adresse (`IPAddress`) |

Das Netzwerk startet in `node.begin()`. Dein Code muss nie darauf warten – alles, was das Netz braucht (MQTT, Home Assistant, Zeit), holt das von selbst nach, sobald es da ist.
