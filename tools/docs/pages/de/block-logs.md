# Baustein logs

`node.log(...)` geht an die serielle Schnittstelle **und** über MQTT an die App – live, ohne Kabel.

Geräte-Panel → Reiter **Bausteine** → *Logs*. Neue Geräte haben ihn eingeschaltet. Braucht den Broker (*Einstellungen → MQTT für Geräte*).

## Schreiben

```cpp
node.log(SyLevel::Info, "Pump on, level %.1f %%", level);
node.log(SyLevel::Warn, "Sensor %s missing", "TEMP");
```

printf-Format, bis etwa 150 Zeichen je Zeile. Stufen: `Debug`, `Info`, `Warn`, `Error`. Die Mindeststufe ist eine Einstellung des Bausteins (`logs: { level: debug }` in der Gerätedatei; Standard `info`) – Zeilen darunter werden sofort übersprungen und kosten fast nichts.

## Lesen

Arbeitsplatz → **Log** unten → **Gerät live**. Auch die Bibliothek und die Bausteine schreiben dort: Startgrund, Netzwerk, OTA, Zeit-Synchronisation, Warnungen.

## Grenzen – damit Loggen das Gerät nie aufhält

- höchstens 10 Zeilen pro Sekunde (kurz bis 20); mehr werden verworfen und gezählt
- bis zu 16 Zeilen werden gepuffert, solange der Broker nicht erreichbar ist
- verworfene Zeilen meldet `… lines dropped`

Die serielle Schnittstelle bekommt immer jede Zeile (115200 Baud).

## Wenn das Netz weg war

Die neuesten 16 Zeilen warten am Gerät und kommen, sobald der Broker wieder erreichbar ist. Die Bibliothek schreibt dazu, was los war – so sieht man es ohne Kabel:

- `Network lost` / `Network back after 95 s`
- `Network up only 42 s after start` (WLAN brauchte beim Start lange)
- `MQTT 192.168.1.10:1883 not reachable` (oder `refused (rc 5)` = Anmeldung abgelehnt) – einmal je Ausfall – und später `MQTT connected after 120 s (7 attempts failed)`
- Hotspot an/aus (Baustein Netzwerk, *Hotspot*)

Der Puffer liegt im RAM: Zeilen von vor einem Neustart sind weg; die Start-Zeile zeigt den Grund des Neustarts.
