# Dokumentation

Sketchyard ist eine Home-Assistant-App für **eigenes Arduino-C++** auf ESP32, ESP8266 und Raspberry Pi Pico. Du schreibst den Sketch, Sketchyard baut ihn, flasht ihn übers Netz, und eine kleine Geräte-Bibliothek verbindet ihn mit Home Assistant.

<div class="grid">
<a class="card link" href="getting-started.html"><h3>Erste Schritte</h3><p>Von der Installation bis zum Temperaturfühler in Home Assistant – Schritt für Schritt.</p></a>
<a class="card link" href="your-code.html"><h3>Dein Code</h3><p>Wie ein Sketchyard-Sketch aufgebaut ist, was <code>node</code> macht und was in <code>loop()</code> nie passieren darf.</p></a>
<a class="card link" href="components.html"><h3>Pin-Tabelle</h3><p>Relais, Taster, PWM, Analogeingänge, Impulszähler und Sensoren – ohne den Code dafür zu schreiben.</p></a>
<a class="card link" href="block-network.html"><h3>Bausteine</h3><p>Netzwerk, OTA, Status, Logs, Home Assistant und Zeit – einschalten, was ein Gerät braucht.</p></a>
<a class="card link" href="ha-entities.html"><h3>Home-Assistant-Entitäten</h3><p>Sensoren, Schalter, Zahlen, Lichter, Rollläden, Klima … direkt aus deinem Sketch.</p></a>
<a class="card link" href="faq.html"><h3>FAQ</h3><p>ESPHome, MQTT, Browser, Sicherheit, Speicherplatz.</p></a>
</div>

## Wie die Teile zusammenhängen

| Teil | Was es ist | Wo |
|---|---|---|
| **Gerät** | Ein Board: Name, Board-Typ, Netzwerkadresse, Einstellungen | *Übersicht → + Gerät* |
| **Projekt** | Der Code: ein normaler Arduino-Sketch-Ordner (`.ino`, `src/…`) | *Projekte*, der Editor |
| **Pin-Tabelle** | Eingänge, Ausgänge und Sensoren des Geräts als Zeilen | Geräte-Panel → Reiter **E/A** |
| **Bausteine** | Fertige Funktionen der Geräte-Bibliothek | Geräte-Panel → Reiter **Bausteine** |
| **Secrets** | Passwörter (WLAN, OTA, MQTT), nie in Logs sichtbar | *Einstellungen → Secrets* |

Mehrere Geräte können sich ein Projekt teilen – z. B. drei gleiche Rollladensteuerungen. Jedes Gerät behält seine eigene Pin-Tabelle, Bausteine und festen Versionen von Board-Paket und Bibliotheken.

## Was hier nicht steht

Sketchyard baut mit dem offiziellen [arduino-cli](https://arduino.github.io/arduino-cli/). Alles zu C++, Arduino-Funktionen (`digitalRead`, `millis` …) und fremden Bibliotheken steht in der [Arduino-Sprachreferenz](https://docs.arduino.cc/language-reference/) und der Doku der jeweiligen Bibliothek.
