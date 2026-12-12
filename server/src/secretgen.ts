// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Secrets selbst erzeugen (A28, wie ESPHome): nur für Sketchyard-interne Werte – LoRa-Schlüssel und
 * OTA-Passwort. WLAN/MQTT/HA-Token kommen von außen und lassen sich nicht erzeugen.
 * Zufall nur aus crypto.randomBytes. Ein vorhandener Eintrag wird nie stillschweigend überschrieben.
 * Der Wert verlässt diese Datei nur nach secrets.yaml – nie in Antworten oder Logs.
 */
import crypto from 'node:crypto';
import { tr } from './i18n.js';
import { loadSecrets, setSecret } from './store.js';
import { UserError } from './util.js';

export type SecretKind = 'lora' | 'ota';
export const SECRET_KINDS: readonly SecretKind[] = ['lora', 'ota'];

/** Neuer Zufallswert: LoRa 16 Byte → 32 Hex, OTA 18 Byte → 24 Zeichen base64url (A–Z a–z 0–9 - _). */
export function randomSecret(kind: SecretKind): string {
  if (kind === 'lora') return crypto.randomBytes(16).toString('hex');
  if (kind === 'ota') return crypto.randomBytes(18).toString('base64url');
  throw new UserError(tr('Only LoRa keys and OTA passwords can be generated'));
}

/** Art aus dem üblichen Namen (für „neu erzeugen“ in der Liste); sonst null. */
export function kindOfName(name: string): SecretKind | null {
  if (/^lora_(key|net)/.test(name)) return 'lora';
  if (/^ota_password/.test(name)) return 'ota';
  return null;
}

/**
 * Erzeugt das Secret `key` und schreibt es nach secrets.yaml. Existiert es schon, nur mit overwrite.
 * Gibt nie den Wert zurück.
 */
export async function generateSecret(key: string, kind: SecretKind, overwrite = false): Promise<{ key: string; created: boolean }> {
  if (!SECRET_KINDS.includes(kind)) throw new UserError(tr('Only LoRa keys and OTA passwords can be generated'));
  const exists = key in (await loadSecrets());
  if (exists && !overwrite) throw Object.assign(new UserError(tr('“{name}” already exists', { name: key })), { statusCode: 409 });
  await setSecret(key, randomSecret(kind), kind === 'lora' ? 'LoRa key (generated)' : 'OTA password (generated)');
  return { key, created: !exists };
}

/** Wie generateSecret, aber ein vorhandenes Secret bleibt unverändert (Anlegen eines lora-Blocks). */
export async function ensureSecret(key: string, kind: SecretKind): Promise<boolean> {
  if (key in (await loadSecrets())) return false;
  await generateSecret(key, kind);
  return true;
}
