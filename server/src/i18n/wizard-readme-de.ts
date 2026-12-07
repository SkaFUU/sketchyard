// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Deutsche README.md für Module aus dem Assistenten „Neues Modul“ (erzeugte Datei, kein UI-Text –
// deshalb hier im i18n-Ordner und nicht über tr()).
import type { Wizard } from '../modulewizard.js';

export function readmeDe(w: Wizard, vals: string): string {
  return `# ${w.title.de}

Eigenes Modul für Sketchyard (Art \`${w.id}\` in der Pin-Tabelle, I2C, Adresse ${w.addresses.join(' / ')}).
Erstellt mit dem Assistenten „Neues Modul“.

| Aufruf | Wert | Einheit | HA-Geräteklasse |
|---|---|---|---|
${vals}

## Noch zu tun

**\`readValues()\` in \`src/${w.class}.h\` ist noch leer** (TODO). Bis sie gefüllt ist, gibt sie \`false\`
zurück: alle Werte bleiben \`NAN\` und Home Assistant zeigt die Entitäten als **nicht verfügbar** – nie eine 0.

1. Register und Umrechnung aus dem Datenblatt in \`readValues()\` eintragen (Beispiel steht im Code),
   wenn nötig auch \`setup()\`.
2. In Sketchyard ein Gerät mit dieser Art anlegen und bauen.
3. Nach jeder Änderung \`version\` in \`module.json\` und \`library.properties\` erhöhen.

## Prüfliste vor dem Weitergeben

- [ ] Datenblatt-Link: …
- [ ] Getestet auf Board: …
- [ ] Ungültige Messung → \`false\` oder \`NAN\`, **nie 0**
- [ ] Kein \`delay()\` über 10 ms, keine Warteschleife ohne Zeitgrenze
- [ ] I2C-Adressen in \`module.json\` mit dem Datenblatt verglichen
- [ ] \`LICENSE\` und Autor stimmen; fremder Code nur mit passender Lizenz
- [ ] Probebau in Sketchyard (oder Host-Test) erfolgreich
- [ ] id \`${w.id}\` ist frei (keine eingebaute oder mitgelieferte Art)

Lizenz: ${w.license} – siehe \`LICENSE\`.
`;
}
