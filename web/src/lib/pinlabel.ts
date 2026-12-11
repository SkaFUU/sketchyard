// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Aufschrift eines belegten Pins im Board-Bild (E/A-Reiter, Pinout-Seite).
// UART: Die Rolle im Manifest gilt aus Sicht des Boards (RX = Board empfängt). „LD24101 RX“ am
// Board-RX las sich wie „an den RX des Radars“ – deshalb Richtung + Gegenstelle am Modul:
// Board-RX → „← LD24101 TX“ (kommt vom TX des Moduls), Board-TX → „→ LD24101 RX“.

const UART_PEER: Record<string, string> = { RX: 'TX', TX: 'RX' };

export function pinLabel(name: string, role: string): string {
  const peer = UART_PEER[role];
  if (peer) return `${role === 'RX' ? '←' : '→'} ${name} ${peer}`;
  return role ? `${name} ${role}` : name;
}
