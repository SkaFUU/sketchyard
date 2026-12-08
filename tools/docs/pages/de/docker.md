# Installation mit Docker

Ohne Home Assistant OS oder Supervised läuft Sketchyard als Docker-Container – auf einem Linux-Server, einem Raspberry Pi (64 Bit) oder in einem Proxmox-Container. Es ist dieselbe App wie in Home Assistant, nur ohne die Home-Assistant-Anmeldung: dafür hat sie eine eigene.

**Du brauchst:** Docker mit Compose auf einem Rechner mit `amd64` oder `arm64`, etwa 3 GB Platz für die Board-Pakete und einen MQTT-Broker, wenn die Geräte in Home Assistant erscheinen sollen.

## 1. Starten {#start}

1. Einen Ordner anlegen, z. B. `~/sketchyard`, und die [docker-compose.yml](https://github.com/SkaFUU/sketchyard/blob/main/docker-compose.yml) hineinlegen (liegt auch jedem Release bei).
2. Darin *TZ* auf deine Zeitzone setzen (z. B. `Europe/Berlin`).
3. Starten:

   ```sh
   docker compose up -d
   docker logs sketchyard
   ```

   Im Log steht ein **Einrichtungscode** mit zehn Zeichen.
4. `http://<server>:6062` im Browser öffnen, den Einrichtungscode eingeben und ein Passwort (mindestens 8 Zeichen) festlegen.

Alle Daten – Geräte, Code, Secrets, Firmware, Board-Pakete – liegen im Ordner `./data` neben der `docker-compose.yml`.

## 2. Netzwerk {#network}

**OTA braucht `network_mode: host`** (so steht es in der Datei): Beim Update ruft das Gerät den Container auf einem wechselnden Port zurück, und `gerät.local`-Namen (mDNS) und der Online-Status gehen nur so wie direkt am Server. Die App hört auf Port 6062 des Servers – der Port muss dort frei sein.

Mit Port-Freigabe (Bridge-Netz: `network_mode` löschen, `ports:`-Block einschalten) gehen **nur Bauen, USB und Logs** – kein OTA. Den Port innen (6062) dann nicht ändern, außen ist er frei wählbar, z. B. `"8080:6062"`.

## 3. Anmeldung {#sign-in}

Ohne Home Assistant fragt Sketchyard nach einem Passwort. Die Sitzung gilt 30 Tage je Browser; *Einstellungen → Anmeldung* meldet ab oder ändert das Passwort (meldet alle anderen Browser ab).

- **Festes Passwort:** `SKETCHYARD_PASSWORD` in der `docker-compose.yml` setzen und `docker compose up -d`. Es gilt dann bei jedem Start; Ändern geht nur dort.
- **Passwort vergessen:** genauso – `SKETCHYARD_PASSWORD` setzen, neu starten, anmelden.

`SKETCHYARD_PASSWORD` steht lesbar in der `docker-compose.yml` und in `docker inspect`. Nach dem Anmelden die Zeile daher wieder löschen und `docker compose up -d` – das Passwort bleibt gültig und lässt sich dann wieder im Browser ändern.

Gespeichert wird nur ein Hash des Passworts (`data/auth.json`), nie das Passwort selbst. Nach fünf falschen Versuchen ist die Anmeldung von dieser Adresse fünf Minuten gesperrt. Hinter einem Reverse-Proxy auf demselben Rechner kommen alle Anfragen von dort – die Sperre gilt dann für alle Browser gemeinsam.

**Ohne HTTPS nur im Heimnetz verwenden:** Über `http://` gehen Passwort und Sitzungs-Cookie unverschlüsselt durchs Netz. Von außen nur über einen Reverse-Proxy mit HTTPS (Beispiel unter [USB-Installieren](#usb)) oder ein VPN (z. B. WireGuard, Tailscale) – nie den Port offen ins Internet stellen.

## 4. MQTT und Home Assistant {#mqtt}

Jeder MQTT-Broker geht – die Mosquitto-App von Home Assistant (dort einen Benutzer anlegen, siehe [Erste Schritte](getting-started.html#broker)) oder ein eigener Mosquitto.

1. **Einstellungen → MQTT (Home Assistant)**: *Broker* = `mqtt://<broker>:1883`, *Benutzer* und *Passwort (Secret-Name)*. Damit meldet Sketchyard die Geräte in Home Assistant an (Online, Firmware-Update, Bauen-Knopf).
2. **Einstellungen → MQTT für Geräte**: wie in den [Ersten Schritten](getting-started.html#settings) – diese Anmeldung kommt in die Firmware.

Ohne Broker gehen Bauen und Flashen trotzdem, nur die Entitäten in Home Assistant fehlen.

**Anbindung an Home Assistant, kurz:**

- **Broker:** In Home Assistant die App *Mosquitto broker* installieren und die Integration *MQTT* einrichten. Für Sketchyard einen **eigenen Home-Assistant-Benutzer** anlegen (z. B. `sketchyard`, nur lokal anmelden) und diesen in Sketchyard eintragen – nicht dein eigenes Konto.
- **Discovery:** In der MQTT-Integration ist *Discovery* standardmäßig an; so lassen. Der Discovery-Präfix in Sketchyard bleibt `homeassistant`.
- **Wo die Geräte erscheinen:** *Einstellungen → Geräte & Dienste → MQTT → Geräte*, je Gerät mit seinem Namen aus Sketchyard (Online, Firmware-Update, Bauen-Knopf, mit Baustein *status* auch Diagnose).
- **Nur eine Instanz für dieselben Geräte:** Die Home-Assistant-App und der Docker-Container nicht gleichzeitig mit denselben Geräten betreiben. Läuft die App in Home Assistant am selben Broker, meldet der Container nichts an Home Assistant (er liest nur mit) – siehe [Umzug](#move).

### Werte aus Home Assistant für die Geräte {#ha-values}

Für den Baustein [ha_values](block-ha_values.html) braucht der Container Lesezugriff auf Home Assistant. In Home Assistant dein Profil → *Sicherheit* → *Langlebige Zugangstoken* öffnen und einen Token anlegen. Dann entweder:

- **Einstellungen → Home-Assistant-Werte für Geräte**: Adresse (z. B. `http://homeassistant.local:8123`) und den Token als Secret, oder
- in der `docker-compose.yml`:

  ```yaml
      environment:
        SKETCHYARD_HA_URL: "http://homeassistant.local:8123"
        SKETCHYARD_HA_TOKEN: "<token>"
  ```

Der Token ist in `docker inspect` lesbar – der Weg über die Einstellungen hält ihn in der `secrets.yaml`. Sketchyard liest nur Zustände und ändert nie etwas in Home Assistant. Ohne Token ist der Baustein ausgegraut.

## 5. USB-Installieren {#usb}

Das erste Flashen braucht USB. Zwei Wege:

- **Im Browser** (Board am eigenen Rechner): Web Serial geht nur über **HTTPS oder localhost**. `http://<server>:6062` reicht dafür nicht – einen Reverse-Proxy mit HTTPS davorsetzen (siehe unten) oder den zweiten Weg nehmen. Mit HTTPS geht auch das Android-Handy ([Flashen vom Handy](phone-flash.html)).
- **Am Server-Rechner** (Board am Server): den USB-Anschluss in der `docker-compose.yml` unter `devices:` eintragen (`ls /dev/serial/by-id/` zeigt die Boards), neu starten und beim Flashen **Am Server-Rechner** wählen.

Beispiel mit [Caddy](https://caddyserver.com) als Reverse-Proxy (holt das Zertifikat selbst; bei einem Namen nur im Heimnetz `tls internal` verwenden und dem Caddy-Zertifikat im Browser vertrauen):

```text
sketchyard.example.org {
    reverse_proxy 127.0.0.1:6062
}
```

Hinter HTTPS setzt Sketchyard das Anmelde-Cookie automatisch als *Secure*. Der Proxy muss `X-Forwarded-Proto` weitergeben (Caddy, nginx Proxy Manager und Traefik tun das).

Danach gehen alle Updates per OTA übers Netz.

## 6. Update {#update}

```sh
docker compose pull
docker compose up -d
```

Die Daten im Ordner `./data` bleiben. Eine bestimmte Version statt `latest`: `image: ghcr.io/skafuu/sketchyard:0.16.0`. Vor großen Sprüngen *Einstellungen → Sicherung → Exportieren* machen.

## 7. Umzug von der Home-Assistant-App {#move}

In der Home-Assistant-App *Einstellungen → Sicherung → Exportieren*, im Docker-Container *Einstellungen → Sicherung → Importieren*. Board-Pakete werden beim ersten Bauen neu geladen. Danach die Home-Assistant-App stoppen – zwei Sketchyard-Instanzen am selben Broker melden dieselben Geräte doppelt an.
