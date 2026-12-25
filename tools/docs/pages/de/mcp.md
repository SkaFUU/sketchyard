# KI-Schnittstelle (MCP)

Sketchyard kann von einem KI-Client wie Claude Code über das Model Context Protocol (MCP) benutzt werden. Die KI kann deine Geräte und Projekte lesen und, wenn du es erlaubst, Dateien ändern und bauen. Flashen macht die KI nie allein: Sie kann nur fragen, und du erlaubst oder lehnst jedes Flashen in der Sketchyard-Oberfläche ab.

Die Schnittstelle ist anfangs **aus**.

## Einschalten

1. Sketchyard → **Einstellungen** → **KI-Schnittstelle (MCP)** → **KI-Schnittstelle an** anhaken.
2. Festlegen, was die KI darf:
   - **Dateien ändern und bauen erlauben** – die Werkzeuge `write_file`, `build` und `build_status`.
   - **Flash-Anfragen erlauben** – die Werkzeuge `request_flash` und `flash_status`. Jede Anfrage erscheint oben in Sketchyard als Hinweis mit **Erlauben** und **Ablehnen** und läuft nach 10 Minuten ab. Geschützte Geräte werden so nie geflasht.
   - **Geräte anlegen erlauben** – die Werkzeuge `import_project`, `set_definition`, `assign_discovered`, `import_library`, `list_secrets` und `list_discovered`. Löschen geht nur in der Oberfläche.
3. **Schlüssel erstellen** und gleich kopieren – er wird nur einmal gezeigt. Sketchyard speichert nur einen Fingerabdruck davon. **Neuer Schlüssel** macht den alten sofort ungültig.

Ohne Schlüssel bleibt die Schnittstelle zu.

## Adresse

**Home-Assistant-App:** Der Browser erreicht Sketchyard über Home Assistant (Ingress); ein KI-Client braucht einen eigenen Port. In Home Assistant → Einstellungen → Apps → Sketchyard → **Konfiguration** bei `mcp_port` einen freien Port eintragen (z. B. `6063`) und die App neu starten. Die Adresse ist dann `http://<home-assistant>:6063/mcp`.

**Docker:** `http://<server>:6062/mcp`. Auf Wunsch zusätzlich auf einem eigenen Port mit `SKETCHYARD_MCP_PORT` in `docker-compose.yml`.

**Nur im Heimnetz oder per VPN** – die Verbindung ist nicht verschlüsselt (http). Den Port nicht im Router freigeben.

Ist der Port schon belegt, läuft Sketchyard weiter und zeigt den Fehler unter Einstellungen → KI-Schnittstelle.

## Claude Code verbinden

Einstellungen → KI-Schnittstelle zeigt den Befehl mit der Adresse, zum Beispiel:

```
claude mcp add --transport http sketchyard http://homeassistant.local:6063/mcp --header "Authorization: Bearer <schlüssel>"
```

Ohne den Befehl `claude` (z. B. nur die VS-Code-Erweiterung): Schlüssel und Adresse direkt in die Claude-Code-Session einfügen, die Session richtet es ein. Oder den angezeigten Eintrag als `.mcp.json` in den Projektordner legen.

Dann fragen, z. B. „Zeig meine Sketchyard-Geräte“ oder „Warum schlägt der Build von kueche-sensor fehl?“.

## Was die KI kann

| Werkzeug | Was es macht | Schalter |
|---|---|---|
| `list_devices` | Alle Geräte mit Projekt, Board, Online-Zustand und Firmware-Stand | – |
| `get_device` | Ein Gerät: Board, Optionen, Bibliotheken, Geräte-YAML (Secrets nur mit Namen) | – |
| `list_files`, `read_file` | Dateien eines Projekts | – |
| `get_pin_table` | Pin-Tabelle des Geräts mit Prüfergebnissen | – |
| `get_logs` | Letzte Logs eines Geräts | – |
| `get_watch` | Live-Werte der mit SY_WATCH markierten Variablen ([Variablen beobachten](watch.html)); schreiben kann nur die App | – |
| `list_libraries` | Installierte Arduino-Bibliotheken | – |
| `write_file` | Datei in einem Projekt ändern oder anlegen | Dateien ändern und bauen |
| `build`, `build_status` | Firmware bauen (ein Build gleichzeitig) und das Ergebnis zeigen | Dateien ändern und bauen |
| `request_flash`, `flash_status` | Um Flashen der zuletzt gebauten Firmware bitten | Flash-Anfragen |
| `import_project` | Sketch als neues Projekt importieren (ZIP oder Dateien), wie „Sketch importieren“ | Geräte anlegen |
| `set_definition` | Gerät anlegen oder seine Definition (Geräte-YAML) ersetzen – flasht nie | Geräte anlegen |
| `list_discovered`, `assign_discovered` | Im Netzwerk gefundenes Gerät zuordnen – schreibt nur OTA-Adresse und Port | Geräte anlegen |
| `import_library` | Eigene Bibliothek als ZIP hinzufügen | Geräte anlegen |
| `list_secrets` | Namen der Secrets (nie Werte) | Geräte anlegen |

Bibliotheken aus dem Bibliotheksverwalter installiert die KI nicht selbst; in der Definition als `Name@Version` angeben genügt. Fehlt eine, steht das im Build-Ergebnis: in Sketchyard → Bibliotheken installieren.

## Secrets und Schutz

- `secrets.yaml` kann über die Schnittstelle weder gelesen noch geschrieben werden. Secret-Werte in anderen Dateien und Logs sind ausgeblendet (`••••`).
- `write_file` lehnt Inhalte ab, die den Wert eines deiner Secrets enthalten oder nach Schlüssel oder Token aussehen – stattdessen den Namen des Secrets verwenden (`!secret`, `SECRET_…`).
- Nach 5 falschen Schlüsseln von einer Adresse nimmt die App von dort 5 Minuten lang keine falschen Schlüssel mehr an. Der richtige Schlüssel kommt immer durch – auch hinter einem Reverse-Proxy, wo alle Anfragen von derselben Adresse kommen.
- Beim Anlegen abgelehnt: `secrets.yaml` und `secrets.h` im ZIP, Secret-Werte und Schlüssel, Klartext in Passwort- und Schlüsselfeldern der Definition (nur `!secret name`), Bibliotheks-Ordner (`dir:`) und unbekannte Paketquellen in `sketch.yaml`, Git-Bibliotheken (`git:`) außer `https://` auf github.com, gitlab.com und codeberg.org, das Entfernen des Schutzes. Ersetzt die KI die Definition eines geschützten Geräts, steht das als Hinweis im Ergebnis.
- **Aktivität** unter Einstellungen → KI-Schnittstelle listet jeden Aufruf (Zeit, Werkzeug, Gerät oder Datei, ok) – ohne Inhalte.
