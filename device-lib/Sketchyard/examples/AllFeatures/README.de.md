# Alles-Demo (jede HA-Entität)

Je eine Home-Assistant-Entität pro Typ – ohne Hardware, alle Werte simuliert, Befehle aus HA
erscheinen im Live-Log:

Sensor, Text-Sensor, Binärsensor, Schalter, Knopf, Zahl, Auswahl, Text, Licht (Helligkeit,
Farbtemperatur, RGB), Rollladen mit Position und Neigung, Lüfter, Klima, Schloss, Szene, Ereignis,
Wandtaster mit HA-Tastenereignissen (simuliert: jede Minute Doppeldruck und 1 s Halten),
Geräte-Auslöser, Tag-Leser.

Zum Abschauen: Für jeden Typ steht in `setup()`, wie man ihn einrichtet. Für echte Geräte besser
mit einem der anderen Beispiele beginnen – die sind in Module aufgeteilt. Die Namen der Entitäten
im Beispiel sind englisch – in `setName()` einfach eigene eintragen.
