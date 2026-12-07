// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Schutz vor fremden Webseiten (CSRF): Jede ändernde Anfrage (POST/PUT/PATCH/DELETE – JSON, Datei-Upload,
 * Modul-ZIP, Firmware, ohne Inhalt) muss von der eigenen Oberfläche kommen. Ohne Anmeldung (lokal,
 * SKETCHYARD_AUTH=0) könnte sonst jede Seite im Browser des Nutzers z. B. ein Modul hochladen, das danach
 * gebaut und geflasht wird (Abnahme H1, 2026-12-07).
 *
 * Regel (der Browser setzt Origin und Sec-Fetch-Site selbst, eine Seite kann sie nicht fälschen):
 * - Sec-Fetch-Site same-origin/none: eigene Seite → erlaubt, auch hinter HA-Ingress/Nabu Casa/Proxy,
 *   wo der Host am Server ein anderer ist als im Browser.
 * - sonst Origin vorhanden: Host muss zum Host der Anfrage passen (Host oder X-Forwarded-Host hinter
 *   HA-Ingress/Proxy). „null“ (Sandbox, file://) ist fremd.
 * - ohne Origin: Sec-Fetch-Site cross-site/same-site → fremd (same-site = andere Seite auf demselben
 *   Rechner, z. B. anderer Port).
 * - weder Origin noch Sec-Fetch-Site: kein Browser (Kommandozeile, Geräte, KI-Client) → erlaubt;
 *   deren Zugriff regeln Anmeldung, Ingress und der MCP-Schlüssel.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { tr } from './i18n.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0].trim().toLowerCase();

/** Grund, warum die Anfrage fremd ist – oder null, wenn sie erlaubt ist. */
export function foreignRequest(method: string, headers: FastifyRequest['headers']): string | null {
  if (SAFE.has(method.toUpperCase())) return null;
  const origin = first(headers.origin);
  const site = first(headers['sec-fetch-site']);
  if (site === 'same-origin' || site === 'none') return null;
  if (origin) {
    if (origin === 'null') return 'origin null';
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      return 'origin invalid';
    }
    const own = [first(headers.host), first(headers['x-forwarded-host'])].filter(Boolean);
    return own.includes(host) ? null : `origin ${host}`;
  }
  if (site === 'cross-site' || site === 'same-site') return `sec-fetch-site ${site}`;
  return null;
}

export function registerCsrf(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    const why = foreignRequest(req.method, req.headers);
    if (!why) return;
    app.log.warn(`CSRF: ${req.method} ${req.url.split('?')[0]} refused (${why})`);
    reply.code(403).send({ error: tr('Refused: the request did not come from the Sketchyard page') });
  });
}
