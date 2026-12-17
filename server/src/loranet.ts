// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * A31: LoRa-Netz mit abgeleiteten Schlüsseln. Das Gateway kennt einen Hauptschlüssel (lora_gateway.net_key),
 * jedes Gerät bekommt beim Bauen K_dev = HMAC-SHA256(master, "sy-lora-kdf-v1" ‖ devId LE)[0..15].
 * Der Hauptschlüssel kommt nie in einen Gerätebuild. Referenz: device-lib/Sketchyard/test/kdf_vectors.json.
 * Textform der devId überall: 8 Hex-Ziffern klein (%08x); in HMAC-Eingaben 4 Byte little endian.
 */
import crypto from 'node:crypto';

export const KDF_LABEL = 'sy-lora-kdf-v1';
export const UNBLOCK_LABEL = 'sy-lora-unblock-v1';
/** Höchstens so viele gesperrte Geräte je Gateway (NVS-Liste der Bibliothek). */
export const LORA_BLOCK_MAX = 32;

/** devId = FNV-1a 32 über die UTF-8-Bytes der Objekt-ID (SKETCHYARD_ID) – wie sy::devId() in lorawire.h. */
export function loraDevId(id: string): number {
  let h = 0x811c9dc5;
  for (const b of Buffer.from(id, 'utf8')) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h;
}

/**
 * A33, Protokoll Version 2: devId2 = (netId << 16) | fnv16(name). fnv16 = FNV-1a 32 XOR-gefaltet auf 16 Bit,
 * netId = HMAC-SHA256(master, "sy-lora-netid-v1") Byte 0..1 little endian; ergibt das 0, gilt 1 (0 heißt
 * „Listengerät ohne Gateway“). Schlüssel v2 mit eigenem Label (loraKdf2). Referenz: device-lib/Sketchyard/test/lora_v2_vectors.json.
 */
export const NETID_LABEL = 'sy-lora-netid-v1';
export function loraFnv16(id: string): number {
  const h = loraDevId(id);
  return ((h >>> 16) ^ (h & 0xffff)) & 0xffff;
}
export function loraNetId(masterHex: string): number {
  if (!/^[0-9a-f]{32}$/i.test(masterHex)) throw new Error('master: 32 hex digits');
  const d = crypto.createHmac('sha256', Buffer.from(masterHex, 'hex')).update(Buffer.from(NETID_LABEL, 'ascii')).digest();
  return d.readUInt16LE(0) || 1;
}
export const loraDevId2 = (netId: number, id: string) => (((netId & 0xffff) << 16) | loraFnv16(id)) >>> 0;

export const devIdHex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
/** Textform prüfen: genau 8 Hex-Ziffern klein (Großbuchstaben lehnt die Bibliothek ab, die App auch). */
export const isDevIdHex = (s: string) => /^[0-9a-f]{8}$/.test(s);

const le32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};

/** Abgeleiteter Geräteschlüssel (32 Hex klein) aus dem Hauptschlüssel (32 Hex). */
export function loraKdf(masterHex: string, devId: number, label = KDF_LABEL): string {
  // Buffer.from(…, 'hex') kürzt ungültiges Hex still – daher selbst prüfen
  if (!/^[0-9a-f]{32}$/i.test(masterHex)) throw new Error('master: 32 hex digits');
  return crypto.createHmac('sha256', Buffer.from(masterHex, 'hex')).update(Buffer.concat([Buffer.from(label, 'ascii'), le32(devId)])).digest().subarray(0, 16).toString('hex');
}
/** A33: Schlüssel für Protokoll Version 2 – eigenes Label, damit v1-devId und gleiche v2-devId2 nie denselben Schlüssel ergeben. */
export const KDF2_LABEL = 'sy-lora-kdf-v2';
export const loraKdf2 = (masterHex: string, devId2: number) => loraKdf(masterHex, devId2, KDF2_LABEL);

/** Entsperr-Nachricht für sketchyard/<gw>/lora/unblock/set: %08x-devId ‖ Nonce (32 hex) ‖ HMAC (64 hex). */
export function unblockPayload(masterHex: string, devId: number, nonceHex: string): string {
  if (!/^[0-9a-f]{32}$/i.test(masterHex)) throw new Error('master: 32 hex digits');
  if (!/^[0-9a-f]{32}$/.test(nonceHex)) throw new Error('nonce: 32 lowercase hex digits');
  const mac = crypto
    .createHmac('sha256', Buffer.from(masterHex, 'hex'))
    .update(Buffer.concat([Buffer.from(UNBLOCK_LABEL, 'ascii'), le32(devId), Buffer.from(nonceHex, 'hex')]))
    .digest('hex');
  return devIdHex(devId) + nonceHex + mac;
}
