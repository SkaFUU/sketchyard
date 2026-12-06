// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';

/**
 * Kopf für interne Anfragen (app.inject aus der KI-Schnittstelle, mcp.ts): zufällig je Prozess, verlässt
 * ihn nie. Die Anmeldung (auth.ts) lässt solche Anfragen durch – sie laufen sonst über dieselben
 * Routen und Prüfungen wie die Oberfläche.
 */
export const INTERNAL_HEADER = 'x-sy-internal';
const INTERNAL = crypto.randomBytes(32).toString('hex');
export const internalHeaders = () => ({ [INTERNAL_HEADER]: INTERNAL });
export function isInternal(req: FastifyRequest): boolean {
  const v = req.headers[INTERNAL_HEADER];
  return typeof v === 'string' && v.length === INTERNAL.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(INTERNAL));
}
