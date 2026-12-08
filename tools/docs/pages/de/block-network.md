# Baustein network

Verbindet das Gerät mit deinem Netz: **WLAN** auf ESP32, ESP8266 und Pico W / Pico 2 W, **Ethernet** auf RP2040/RP2350-Boards mit WIZnet W5500, W5100S oder ENC28J60. DHCP, der Gerätename als Hostname, Neuverbindung von selbst.

Geräte-Panel → Reiter **Bausteine** → *Netzwerk*. Neue Geräte haben ihn eingeschaltet.

## WLAN

| Einstellung | Bedeutung | Standard |
|---|---|---|
| *WLAN-Name (Secret)*, *WLAN-Passwort (Secret)* | Secrets aus *Einstellungen → Secrets* | `wifi_ssid`, `wifi_password` |
| *WLAN über USB einrichten* | gleich nach dem Flashen im Browser: *WLAN einrichten* schickt Name und Passwort übers Kabel (Improv). Das Gerät hört darauf in den ersten 30 s nach dem Start, im Safe-Mode und solange es kein WLAN hat | an |
| *WLAN-Notfall-Hotspot* | findet das Gerät ein paar Minuten lang sein WLAN nicht, öffnet es den Hotspot **`<gerät>-setup`** mit einer Einrichtungsseite – das neue WLAN am Handy eingeben, ohne neu zu bauen | aus |
| *Hotspot nach (min ohne WLAN)* | 1–60 | 3 |
| *Hotspot-Passwort (Secret, mind. 8 Zeichen)* | ein offener Hotspot geht nicht – z. B. `ap_password` anlegen | – |
| *Sendeleistung (ESP32/ESP8266)* | nur bei WLAN-Problemen: weniger Leistung kann Boards mit schlecht angepasster Antenne helfen (ESP32-C3 SuperMini: 8,5 dBm probieren), kann es aber auch verschlechtern – vergleichen | Maximum |

Ein über USB oder den Hotspot eingegebenes WLAN wird am Gerät gespeichert und **vor** dem einkompilierten probiert. Der Baustein *status* meldet, ob ein gespeichertes WLAN in Gebrauch ist (nie Name oder Passwort); *gespeichertes WLAN löschen* im Arbeitsplatz geht zurück zum einkompilierten.

Mehrere Access-Points mit gleichem Namen (Mesh, Repeater): Das Gerät probiert den stärksten zuerst, dann die anderen.

## Ethernet (Pico)

| Einstellung | Bedeutung | Standard |
|---|---|---|
| Chip | W5500, W5100S oder ENC28J60 | W5500 |
| CS-Pin | Chip-Select am SPI-Bus | 17 (WIZnet W5500-EVB-Pico/-Pico2) |

Feste MAC-Adresse (die DHCP-Reservierung bleibt, wenn du das Board tauschst): Geräte-Panel → Reiter **Parameter**, `SY_ETH_MAC` = `"02:00:00:00:00:01"`.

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
