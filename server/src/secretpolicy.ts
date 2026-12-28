// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only

/*
 * Welche Secret-Werte werden ausgeblendet (Logs, MCP) und beim Schreiben über MCP abgelehnt?
 * Nur echte Geheimnisse: Passwörter, Schlüssel, Tokens, OTA, WLAN-Name. Nie App-Schlüsselwörter
 * (sketchyard, sketchyard_config, Blocknamen) – sonst würden Gerätedateien unlesbar und jeder
 * Schreibversuch mit „sketchyard:“ abgelehnt (0.26.2: mqtt_user = „sketchyard“).
 * Ohne Abhängigkeiten, damit store.ts und secretscan.ts es gleich nutzen.
 */

/** Kürzere Werte werden nie ausgeblendet oder blockiert (zerstören sonst normalen Text). */
export const MIN_SECRET_LEN = 5; // wie bisher: auch „admin“ (ArduinoOTA-Beispiel) bleibt verdeckt

/** Wörter, die in Gerätedateien und Sketches als Schlüssel/Name vorkommen. */
const RESERVED = new Set([
  'sketchyard', 'sketchyard_config', 'esphome', 'arduino', 'homeassistant', 'home_assistant',
  'project', 'board', 'options', 'libraries', 'network', 'status', 'logs', 'lora', 'lora_gateway',
  'hotspot', 'ethernet', 'mqtt', 'wifi', 'secret', 'secrets', 'password', 'devices', 'sensors',
  'outputs', 'inputs', 'watch', 'localhost', 'true', 'false', 'null',
]);

/** Wert ist ein App-Schlüsselwort (sketchyard, sketchyard_config.h, Blockname …). */
export function isReservedWord(value: string): boolean {
  const v = value.trim().toLowerCase();
  return RESERVED.has(v) || /^sketchyard[\w.-]*$/.test(v);
}

/** Name klingt nach Geheimnis. */
const SECRET_NAME = /pass|pwd|key|token|ota|secret|ssid|psk|auth|cred/i;
/** Name klingt öffentlich (Benutzername, Host, Port …) – Wert bleibt sichtbar. */
const PUBLIC_NAME = /(?:^|[_-])(?:user|username|login|host|hostname|server|broker|port|topic|prefix|name|url|uri|ip|domain)\d*$/i;

/**
 * Gilt dieses Secret als geheim? Unabhängig von der Länge (die prüft der Aufrufer).
 * Unbekannte Namen gelten als geheim (sichere Seite), öffentliche Namen und reservierte Wörter nicht.
 */
export function isSecretPair(name: string, value: string): boolean {
  if (isReservedWord(value)) return false;
  if (SECRET_NAME.test(name)) return true;
  return !PUBLIC_NAME.test(name);
}

/** Wird der Wert ausgeblendet und beim Schreiben über MCP abgelehnt? */
export const masksValue = (name: string, value: string) => value.length >= MIN_SECRET_LEN && isSecretPair(name, value);
