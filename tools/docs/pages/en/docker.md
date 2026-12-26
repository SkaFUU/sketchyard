# Installation with Docker

Without Home Assistant OS or Supervised, Sketchyard runs as a Docker container – on a Linux server, a Raspberry Pi (64 bit) or in a Proxmox container. It is the same app as in Home Assistant, only without the Home Assistant sign-in: it has its own instead.

**You need:** Docker with Compose on a computer with `amd64` or `arm64`, about 3 GB of space for the board packages, and an MQTT broker if the devices should appear in Home Assistant.

## 1. Start {#start}

1. Create a folder, e.g. `~/sketchyard`, and put the [docker-compose.yml](https://github.com/SkaFUU/sketchyard/blob/main/docker-compose.yml) into it (it is also attached to every release).
2. Set *TZ* in it to your time zone (e.g. `Europe/London`).
3. Start:

   ```sh
   docker compose up -d
   docker logs sketchyard
   ```

   The log shows a **setup code** with ten characters.
4. Open `http://<server>:6062` in the browser, enter the setup code and choose a password (at least 8 characters).

All data – devices, code, secrets, firmware, board packages – is in the folder `./data` next to the `docker-compose.yml`.

## 2. Network {#network}

**OTA needs `network_mode: host`** (the file has it): during an update the device calls the container back on a changing port, and `device.local` names (mDNS) and the online status only work this way as directly on the server. The app listens on port 6062 of the server – the port must be free there.

With port mapping (bridge network: delete `network_mode`, enable the `ports:` block) **only building, USB and logs** work – no OTA. Then do not change the inner port (6062); the outer one is free, e.g. `"8080:6062"`.

## 3. Sign-in {#sign-in}

Without Home Assistant, Sketchyard asks for a password. A session lasts 30 days per browser; *Settings → Sign-in* signs out or changes the password (signs out all other browsers).

- **Fixed password:** set `SKETCHYARD_PASSWORD` in the `docker-compose.yml` and run `docker compose up -d`. It then applies on every start; it can only be changed there.
- **Password forgotten:** the same – set `SKETCHYARD_PASSWORD`, restart, sign in.

`SKETCHYARD_PASSWORD` is readable in the `docker-compose.yml` and in `docker inspect`. So after signing in, delete the line again and run `docker compose up -d` – the password stays valid and can then be changed in the browser again.

Only a hash of the password is stored (`data/auth.json`), never the password itself. After five wrong attempts, sign-in from that address is blocked for five minutes. Behind a reverse proxy on the same computer all requests come from there – the block then applies to all browsers together.

**Without HTTPS, use it only in the home network:** over `http://` the password and the session cookie travel unencrypted. From outside only through a reverse proxy with HTTPS (example under [Install over USB](#usb)) or a VPN (e.g. WireGuard, Tailscale) – never expose the port to the internet.

## 4. MQTT and Home Assistant {#mqtt}

Any MQTT broker works – the Mosquitto app of Home Assistant (create a user there, see [Getting started](getting-started.html#broker)) or your own Mosquitto.

1. **Settings → MQTT (Home Assistant)**: *Broker* = `mqtt://<broker>:1883`, *User* and *Password (secret name)*. With this, Sketchyard announces the devices in Home Assistant (online, firmware update, build button).
2. **Settings → Default credentials**: as in [Getting started](getting-started.html#settings) – these credentials go into the firmware.

Without a broker, building and flashing still work; only the entities in Home Assistant are missing.

**Connecting to Home Assistant, in short:**

- **Broker:** in Home Assistant install the *Mosquitto broker* app and set up the *MQTT* integration. Create a **separate Home Assistant user** for Sketchyard (e.g. `sketchyard`, local sign-in only) and enter it in Sketchyard – not your own account.
- **Discovery:** in the MQTT integration *Discovery* is on by default; leave it on. The discovery prefix in Sketchyard stays `homeassistant`.
- **Where the devices appear:** *Settings → Devices & services → MQTT → Devices*, each with its name from Sketchyard (online, firmware update, build button, with the *status* block also diagnostics).
- **Only one instance for the same devices:** do not run the Home Assistant app and the Docker container at the same time with the same devices. If the app runs in Home Assistant on the same broker, the container reports nothing to Home Assistant (it only reads along) – see [Moving](#move).

### Values from Home Assistant for the devices {#ha-values}

For the block [ha_values](block-ha_values.html) the container needs read access to Home Assistant. In Home Assistant, open your profile → *Security* → *Long-lived access tokens* and create a token. Then either:

- **Settings → Home Assistant values for devices**: address (e.g. `http://homeassistant.local:8123`) and the token as a secret, or
- in the `docker-compose.yml`:

  ```yaml
      environment:
        SKETCHYARD_HA_URL: "http://homeassistant.local:8123"
        SKETCHYARD_HA_TOKEN: "<token>"
  ```

The token is readable in `docker inspect` – the way through the settings keeps it in `secrets.yaml`. Sketchyard only reads states, it never changes anything in Home Assistant. Without a token the block is greyed out.

## 5. Install over USB {#usb}

The first flash needs USB. Two ways:

- **In the browser** (board on your own computer): Web Serial only works over **HTTPS or localhost**. `http://<server>:6062` is not enough – put a reverse proxy with HTTPS in front (see below) or take the second way. With HTTPS an Android phone works too ([Flashing from the phone](phone-flash.html)).
- **On the server computer** (board on the server): add the USB port under `devices:` in the `docker-compose.yml` (`ls /dev/serial/by-id/` shows the boards), restart and choose **On the server computer** when flashing.

Example with [Caddy](https://caddyserver.com) as reverse proxy (gets the certificate itself; for a name only in the home network use `tls internal` and trust the Caddy certificate in the browser):

```text
sketchyard.example.org {
    reverse_proxy 127.0.0.1:6062
}
```

Behind HTTPS, Sketchyard marks the sign-in cookie as *Secure* automatically. The proxy must pass on `X-Forwarded-Proto` (Caddy, Nginx Proxy Manager and Traefik do).

After that, all updates go over the network (OTA).

## 6. Update {#update}

```sh
docker compose pull
docker compose up -d
```

The data in the folder `./data` stays. A fixed version instead of `latest`: `image: ghcr.io/skafuu/sketchyard:0.25.1`. Before big jumps, use *Settings → Backup → Export*.

## 7. Moving from the Home Assistant app {#move}

In the Home Assistant app *Settings → Backup → Export*, in the Docker container *Settings → Backup → Import*. Board packages are downloaded again on the first build. Then stop the Home Assistant app – two Sketchyard instances on the same broker announce the same devices twice.
