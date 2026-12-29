# Sketchyard – Hinweise für KI-Sessions

Sketchyard ist eine Home-Assistant-App (und lokale Web-App) zum Bauen und Flashen von
Arduino-kompatiblen Sketches – wie ESPHome, aber mit normalem C++. Konzept: `.private/konzept.md` (lokal, nicht im Repo).

- Anforderungen und offene Punkte: `docs/ANFORDERUNGEN.md` (öffentlich, nichts Privates hineinschreiben)
- Bisherige Aufträge, Entscheidungen und Ergebnisse: `docs/team/board.md` im Hauptordner des Projekts (lokal, nicht im Git). Nur bei Bedarf gezielt durchsuchen, wird nicht weitergeführt.
- Aufbau, Entwicklung und Release: `README.md`. Neue Platinen: `docs/board-checklist.md`

## Befehle

- `npm test`, `npm run check`, `npm run build`
- `node tools/test/lib-matrix.mjs`: baut alle Bausteine und Schalter, Pflicht vor jedem Release, dauert bis zu 1 Stunde (im Hintergrund)
- Host-Tests der Bibliothek: `device-lib/Sketchyard/test/`, im vollständigen Quellbaum ausführen
- `npm run pack:release`: Release-Paket

## Projektregeln

- Sprache mit dem Anwender: Deutsch, kurz, verständlich (Techniker, kein Software-Entwickler).
- Push und Release nur auf ausdrückliches Wort des Anwenders; vorher Repo auf echte IPs,
  Passwörter und persönliche Pfade prüfen. Das Repo ist öffentlich.
- Private Unterlagen (Aufträge, Berichte, Mitschnitte, Zugangsdaten) nur in `.private/` (nicht im Git).
- arduino-cli (GPL-3.0) nur als Programm aufrufen, nie einbinden. Fremdlizenzen in `THIRD_PARTY.md`.
- Grundsatz: alle Hilfen optional, roher Editor immer möglich; die App ändert Anwendercode nur
  auf Knopfdruck mit Diff.
- Echte Geräte des Anwenders und erlaubte Testboards stehen im Board, nicht hier.
- Flashen nur auf freigegebene Testboards. Echte Geräte nur nach ausdrücklichem Okay des Anwenders.

## Arbeitsweise

Eine Session plant und entwickelt. Die Abnahme macht immer der Subagent `abnahme`.

1. **Planen:** Bei größeren Aufgaben zuerst die Anforderungen ergänzen und einen kurzen Plan nennen, dann direkt loslegen. Nachfragen nur, wenn eine Entscheidung schwer rückgängig zu machen ist oder die Anforderung zwei Deutungen zulässt.
2. **Entwickeln:** In kleinen Schritten. Vor der Abnahme müssen `npm test`, `npm run check` und bei Änderungen an der Geräte-Bibliothek die Host-Tests durchlaufen, eine geänderte Oberfläche ist bei 360 px und am PC angesehen.
3. **Abnehmen:** Nach jeder fertigen Funktion und vor jeder Veröffentlichung `abnahme` starten.
   - Zusammengehörige Schritte als ein Paket abnehmen lassen, nicht jeden Commit einzeln.
   - Kleine, eindeutige Korrekturen (höchstens 2 Dateien und etwa 30 Zeilen, keine neue Funktion, nichts an Bedienablauf, Datenformat, Schaltverhalten oder Sicherheit) sammeln und spätestens vor der Veröffentlichung gemeinsam abnehmen lassen. Reine Textänderungen brauchen keine Abnahme.
   - Im Auftrag stehen nur: was abzunehmen ist, die Nummern der Anforderungen und der Stand in git. Keine Einschätzung, keine Begründung, kein Hinweis auf bekannte Schwächen des Tests.
   - Jede Abnahme ist ein neuer Subagent, nie ein fortgesetzter.
4. **Nachbessern:** Blockierende und wichtige Mängel beheben, dann neu abnehmen lassen: die behobenen Mängel und was die Korrektur berührt. Nach drei erfolglosen Runden anhalten und den Stand berichten.
5. **Berichten:** Das Ergebnis der Abnahme unverändert weitergeben, auch "nicht geprüft". Hältst du einen Mangel für falsch, sag es dazu, statt ihn wegzulassen.
6. **Abschließen:** Nach einem fertigen Paket offene Punkte in `docs/ANFORDERUNGEN.md` eintragen und dem Nutzer sagen, dass er `/clear` ausführen kann.

Nur mit ausdrücklichem Okay des Nutzers: Push, Release, Docker-Image, Webseite, Forum, Flashen echter Geräte, Änderungen an Home Assistant oder am Netzwerk. Der Subagent flasht nichts und nennt, was deshalb nicht geprüft ist. Er arbeitet mit einer eigenen Test-Instanz auf eigenem Port und prüft auch, ob die Oberfläche gut aussieht und ohne Erklärung verständlich ist. Tests an Hardware macht diese Session und berichtet sie getrennt.

Skills:

- Vor größeren Aufgaben kurz prüfen, ob ein installierter Skill passt, und ihn dann verwenden. In einem Satz sagen, welcher. Passt keiner, ohne Kommentar weitermachen.
- Einen fehlenden Skill nur bei echtem Bedarf vorschlagen, höchstens einmal: Name, Quelle, Nutzen. Fremde Skills nie ohne Zustimmung installieren, vorher Inhalt und Skripte lesen.
- Wiederholt sich ein Ablauf immer wieder, einen eigenen Skill dafür vorschlagen.

Anforderungen und diese Datei:

- Anforderungen konkret und prüfbar schreiben. Nicht "schnell", sondern "lädt in unter 2 Sekunden". Ist etwas schwammig, nachfragen oder als Annahme kennzeichnen.
- Anforderungen werden nicht abgeschwächt, damit eine Abnahme besteht. Das entscheidet der Nutzer.
- Diese Datei kurz halten: nur Regeln, die in jeder Session gelten. Veraltetes nach Rückfrage entfernen.
