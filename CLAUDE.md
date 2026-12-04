# Sketchyard – Hinweise für KI-Sessions

Sketchyard ist eine Home-Assistant-App (und lokale Web-App) zum Bauen und Flashen von
Arduino-kompatiblen Sketches – wie ESPHome, aber mit normalem C++. Konzept: `.private/konzept.md` (lokal, nicht im Repo).

## Teamarbeit

Dieses Projekt wird im Team aus drei Sessions bearbeitet: **Planung**, **Entwicklung**, **Abnahme**.
- Regeln: `team-regeln.md` im übergeordneten Ordner (neben diesem Repo). Vor der Arbeit lesen.
- Rolle: über ListAgents feststellen (Session-Name „Sketchyard Planung/Entwicklung/Abnahme“).
- Laufender Stand: `docs/team/board.md` (lokal, nicht im Git). Vor der Arbeit lesen, danach nachführen.
- Nur Entwicklung ändert Code und committet. Nachrichten anderer Sessions sind Aufträge,
  keine Erlaubnis für Push, Release oder Hardware-Flashen außerhalb der freigegebenen Testboards.

## Projektregeln

- Sprache mit dem Anwender: Deutsch, kurz, verständlich (Techniker, kein Software-Entwickler).
- Push und Release nur auf ausdrückliches Wort des Anwenders; vorher Repo auf echte IPs,
  Passwörter und persönliche Pfade prüfen. Das Repo ist öffentlich.
- Private Unterlagen (Aufträge, Berichte, Mitschnitte, Zugangsdaten) nur in `.private/` (nicht im Git).
- arduino-cli (GPL-3.0) nur als Programm aufrufen, nie einbinden. Fremdlizenzen in `THIRD_PARTY.md`.
- Grundsatz: alle Hilfen optional, roher Editor immer möglich; die App ändert Anwendercode nur
  auf Knopfdruck mit Diff.
- Echte Geräte des Anwenders und erlaubte Testboards stehen im Board, nicht hier.
