// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * A28 gegen eine laufende Instanz: Secrets erzeugen über die API (Antwort ohne Wert, kein stilles
 * Überschreiben, nur LoRa/OTA, fremde Seite abgewiesen), lora-Baustein legt lora_key_<gerät> an und lässt
 * einen vorhandenen stehen, und ein erzeugtes OTA-Passwort mit - und _ baut auf ESP32, ESP8266 und Pico W.
 * Nur Testdaten (Namen a28-…), wird danach aufgeräumt. Geflasht wird nichts.
 *
 *   npx tsx tools/test/secrets-gen.ts [--url http://host:port] [--ohne-build]
 */
const args = process.argv.slice(2);
const arg = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const BASE = (arg('--url') ?? 'http://localhost:6062').replace(/\/$/, '');

async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${BASE}/${path}`, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, text: await r.text() };
}
async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await raw(method, path, body);
  const j = JSON.parse(r.text || '{}') as T & { error?: string };
  if (r.status >= 300) throw new Error(j.error ?? `${r.status} ${path}`);
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const values = async () => Object.fromEntries((await api<{ key: string; value: string }[]>('GET', 'api/secrets/entries')).map((e) => [e.key, e.value]));

let bad = 0;
function check(ok: boolean, what: string, info = '') {
  if (!ok) bad++;
  console.log(`${ok ? '✔' : '✖'} ${what}${info ? `  ${info}` : ''}`);
}

const KEYS = ['lora_key_a28_test', 'ota_password_a28', 'lora_key_a28_lora'];
async function cleanup() {
  for (const n of ['a28-lora', 'a28-esp32', 'a28-esp8266', 'a28-picow']) {
    await raw('DELETE', `api/devices/${n}`, {});
    await raw('DELETE', `api/projects/${n}`, { confirm: n });
  }
  for (const k of KEYS) await raw('DELETE', `api/secrets/entry/${k}`);
}

await cleanup();
try {
  // 1. erzeugen: Antwort ohne Wert
  const g = await raw('POST', 'api/secrets/generate', { key: 'lora_key_a28_test', kind: 'lora' });
  const v1 = (await values()).lora_key_a28_test ?? '';
  check(g.status === 200 && /^[0-9a-f]{32}$/.test(v1) && !g.text.includes(v1), 'LoRa-Schlüssel erzeugt (32 Hex), Antwort ohne Wert', g.text);
  // 2. vorhanden → 409, Wert bleibt
  const g2 = await raw('POST', 'api/secrets/generate', { key: 'lora_key_a28_test', kind: 'lora' });
  check(g2.status === 409 && (await values()).lora_key_a28_test === v1, 'vorhandener Schlüssel → 409, unverändert', String(g2.status));
  // 3. overwrite → neuer Wert
  const g3 = await raw('POST', 'api/secrets/generate', { key: 'lora_key_a28_test', kind: 'lora', overwrite: true });
  const v3 = (await values()).lora_key_a28_test;
  check(g3.status === 200 && v3 !== v1 && /^[0-9a-f]{32}$/.test(v3) && !g3.text.includes(v3), 'Neu erzeugen mit overwrite → neuer Wert, Antwort ohne Wert');
  // 4. WLAN/MQTT: keine Art
  const g4 = await raw('POST', 'api/secrets/generate', { key: 'wifi_password_a28', kind: 'wifi' });
  check(g4.status === 400 && !('wifi_password_a28' in (await values())), 'Art wifi → 400, nichts angelegt', String(g4.status));
  // 5. fremde Seite → 403 (CSRF)
  const g5 = await raw('POST', 'api/secrets/generate', { key: 'ota_password_a28', kind: 'ota' }, { origin: 'https://example.invalid' });
  check(g5.status === 403 && !('ota_password_a28' in (await values())), 'fremde Seite → 403, nichts angelegt', String(g5.status));
  // 6. OTA-Passwort
  const g6 = await raw('POST', 'api/secrets/generate', { key: 'ota_password_a28', kind: 'ota' });
  const ota = (await values()).ota_password_a28 ?? '';
  check(g6.status === 200 && /^[A-Za-z0-9_-]{24}$/.test(ota) && !g6.text.includes(ota), 'OTA-Passwort erzeugt (24 Zeichen base64url), Antwort ohne Wert');

  // 7. lora-Baustein ohne Schlüssel → lora_key_a28_lora wird erzeugt; zweites Speichern lässt ihn stehen
  await api('POST', 'api/devices', { name: 'a28-lora', project: 'a28-lora', newProject: true, template: 'empty', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32s3', options: {}, ota: { host: '' } });
  const body = { enabled: true, network: null, status: false, logs: false, ha: true, lora: { key: null, frequency: 869.525 } };
  await api('PUT', 'api/devices/a28-lora/blocks', body);
  const k1 = (await values()).lora_key_a28_lora ?? '';
  const yaml1 = (await api<{ yaml: string }>('GET', 'api/devices/a28-lora')).yaml;
  check(/^[0-9a-f]{32}$/.test(k1) && /key: !secret lora_key_a28_lora/.test(yaml1), 'lora-Baustein ohne Schlüssel → lora_key_a28_lora erzeugt und eingetragen');
  await api('PUT', 'api/devices/a28-lora/blocks', body);
  check((await values()).lora_key_a28_lora === k1, 'erneutes Speichern → vorhandener Schlüssel bleibt');
  check(!yaml1.includes(k1), 'Schlüsselwert steht nicht in der Gerätedatei');

  // 8. Build mit dem erzeugten OTA-Passwort (enthält - und _ je nach Zufall; dazu ein fester Grenzfall)
  if (!args.includes('--ohne-build')) {
    await api('PUT', 'api/secrets/entry', { key: 'ota_password_a28', value: `-_${ota.slice(2)}` });
    const boards = [
      { n: 'a28-esp32', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32' },
      { n: 'a28-esp8266', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2' },
      { n: 'a28-picow', core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:rpipicow' },
    ];
    for (const b of boards) {
      const t0 = Date.now();
      await api('POST', 'api/devices', { name: b.n, project: b.n, newProject: true, template: 'empty', core: b.core, fqbn: b.fqbn, options: {}, ota: { host: '', passwordSecret: 'ota_password_a28' } });
      await api('PUT', `api/devices/${b.n}/blocks`, { enabled: true, ha: true });
      const { job } = await api<{ job: string }>('POST', `api/devices/${b.n}/build`, {});
      let s: { state: string; error?: string; log?: string[] };
      do {
        await sleep(2000);
        s = await api('GET', `api/jobs/${job}`);
      } while (s.state === 'queued' || s.state === 'running');
      const log = (s.log ?? []).join('\n');
      const leak = log.includes(ota.slice(2));
      check(s.state === 'done' && !leak, `Build ${b.n} mit OTA-Passwort „-_…“`, `${Math.round((Date.now() - t0) / 1000)} s${s.state !== 'done' ? ` ${s.error}` : ''}${leak ? ' PASSWORT IM LOG' : ''}`);
    }
  }
} catch (e) {
  check(false, 'Ablauf', String((e as Error).message ?? e));
} finally {
  await cleanup();
}
console.log(bad ? `\n${bad} Fehler` : '\nalles ok');
process.exit(bad ? 1 : 0);
