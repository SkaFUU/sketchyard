// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Zugriffe der HA-App auf Home Assistant – nur hier, nur lesend.
//  - Zeitzone: Supervisor GET /info (braucht keine Zusatz-Berechtigung).
//  - Standort: Core GET /api/config – der EINZIGE Aufruf, für den die App `homeassistant_api` hat.
//    Kein anderer Core-Aufruf, nichts Schreibendes.

const BASE = 'http://supervisor';

async function getJson(path: string): Promise<unknown | null> {
  const token = process.env.SUPERVISOR_TOKEN;
  if (!token) return null; // nicht in der HA-App
  try {
    const r = await fetch(BASE + path, { method: 'GET', headers: { Authorization: `Bearer ${token}` } });
    return r.ok ? await r.json() : null;
  } catch {
    return null; // HA nicht erreichbar → kein Vorschlag
  }
}

/** Zeitzone von HA (Supervisor /info), z. B. "Europe/Vienna". */
export async function haTimeZone(): Promise<string | undefined> {
  const j = (await getJson('/info')) as { data?: { timezone?: string } } | null;
  const tz = j?.data?.timezone;
  return typeof tz === 'string' && tz ? tz : undefined;
}

/** Standort von HA (Core GET /api/config, nur latitude/longitude werden verwendet). */
export async function haLocation(): Promise<{ lat: number; lon: number } | null> {
  const c = (await getJson('/core/api/config')) as { latitude?: unknown; longitude?: unknown } | null;
  if (c && typeof c.latitude === 'number' && typeof c.longitude === 'number') return { lat: c.latitude, lon: c.longitude };
  return null;
}
