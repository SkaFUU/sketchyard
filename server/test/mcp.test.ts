// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// KI-Schnittstelle (MCP, A25): aus → 404, Schlüssel/Sperre, eigener Port nur /mcp, Secret-Filter,
// Schreibschutz für Secrets, Pfade, ein Build gleichzeitig, Flashen nur als Anfrage. Läuft mit dem
// gebündelten SDK (tools/bundle-mcp.mjs) – also genau dem, was in der App ausgeliefert wird.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import AdmZip from 'adm-zip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-mcp-'));
process.env.SKETCHYARD_DATA = data;
process.env.SKETCHYARD_AUTH = '1';
process.env.SKETCHYARD_MCP_HOST = '127.0.0.1';
delete process.env.SKETCHYARD_PASSWORD;
delete process.env.SKETCHYARD_MCP_PORT;
after(() => fs.rmSync(data, { recursive: true, force: true }));

// Bündel wie beim Bauen der App erzeugen und benutzen
const bundle = path.join(data, 'vendor', 'mcp.mjs');
execFileSync(process.execPath, [path.join(root, 'tools', 'bundle-mcp.mjs'), bundle], { stdio: 'pipe' });
process.env.SKETCHYARD_MCP_BUNDLE = bundle;

const { initAuth, registerAuth } = await import('../src/auth.js');
const { UserError } = await import('../src/util.js');
const { jobs } = await import('../src/jobs.js');
const { PORT } = await import('../src/config.js');
const store = await import('../src/store.js');
const mcp = await import('../src/mcp.js');

const SECRET = 'SuperGeheim123';
await store.writeSecretsText(`wifi_password: "${SECRET}"\n`);

const origLog = console.log;
console.log = () => undefined;
await initAuth();
console.log = origLog;

// Hauptanwendung wie main.ts (Docker-Anmeldung an): API-Routen als Attrappen
const app = Fastify();
await registerAuth(app);
app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  reply.status(err.statusCode ?? (err instanceof UserError ? 400 : 500)).send({ error: err.message });
});
const written: { project: string; path: string; content: string }[] = [];
let releaseBuild: (() => void) | undefined;
const flashed: string[] = [];
app.get('/api/info', async () => ({ ok: 1 }));
app.get('/api/devices', async () => [{ name: 'kueche', project: 'kueche', board: 'esp32', status: 'online', error: `wlan ${SECRET} falsch` }]);
app.get<{ Params: { id: string } }>('/api/devices/:id', async (req) => ({ name: req.params.id, project: req.params.id, yaml: 'wifi:\n  password: !secret wifi_password\n', options: {} }));
app.get<{ Params: { id: string } }>('/api/devices/:id/firmware', async (req) => (req.params.id === 'leer' ? [] : [{ id: 'fw1', version: '1.0.0' }]));
app.get<{ Params: { p: string } }>('/api/projects/:p/files', async () => [
  { path: 'kueche.ino', size: 10 },
  { path: 'secrets.yaml', size: 5 },
]);
app.get<{ Params: { p: string }; Querystring: { path: string } }>('/api/projects/:p/file', async (req) => ({ content: `// ${req.query.path}\nconst char* pw = "${SECRET}";\nint x = 1; // ${data}\n` }));
app.put<{ Params: { p: string }; Querystring: { path: string }; Body: { content: string } }>('/api/projects/:p/file', async (req) => {
  written.push({ project: req.params.p, path: req.query.path, content: req.body.content });
  return { ok: true };
});
let buildPosts = 0;
app.post<{ Params: { id: string } }>('/api/devices/:id/build', async (req) => {
  buildPosts++;
  await new Promise((r) => setTimeout(r, 30)); // Anlegen dauert – zweiter Aufruf kommt dazwischen
  const gate = new Promise<void>((r) => (releaseBuild = r));
  const job = jobs.start('build', `build ${req.params.id}`, { device: req.params.id }, async () => {
    await gate;
    return { diags: [{ file: path.join(data, 'builds', 'x', 'sketch', 'kueche.ino'), line: 3, severity: 'error', message: 'fatal error: Foo.h: No such file or directory' }], firmware: { id: 'fw2', version: '1.0.1', flashBytes: 1000, flashMax: 2000, ramBytes: 300, sha256: 'x' } };
  });
  return { job: job.id };
});
// 0.25 Anlegen: Attrappen wie main.ts (PUT speichert echt, damit getDevice den Stand kennt)
const imported: { upload: string; name: string }[] = [];
const staged: Buffer[] = [];
const otaSet: { device: string; host: string; port: number | null }[] = [];
app.get('/api/secrets/names', async () => ['wifi_password']);
app.get('/api/discovered', async () => [
  { instance: 'lampe-c3', host: 'lampe-c3.local.', ip: '192.168.1.50', port: 3232, txt: { board: 'esp32c3' } },
  { instance: 'mega', ip: '192.168.1.17', port: 65280, txt: {} },
]);
app.post<{ Body: { upload: string; name: string } }>('/api/projects/import', async (req) => {
  imported.push(req.body);
  return { project: req.body.name, device: req.body.name, notes: [] };
});
app.put<{ Params: { id: string }; Body: { yaml: string } }>('/api/devices/:id', async (req) => {
  await store.saveDeviceYaml(req.params.id, req.body.yaml);
  return { ok: true };
});
app.patch<{ Params: { id: string }; Body: { host: string; port: number | null } }>('/api/devices/:id/ota', async (req) => {
  otaSet.push({ device: req.params.id, ...req.body });
  return { ok: true };
});
app.route({ method: ['GET', 'POST', 'DELETE'], url: '/mcp', handler: mcp.handleMcp });
await app.ready();
await mcp.initMcp(app, {
  stageProjectZip: async (buf) => {
    staged.push(buf);
    return `upload-${staged.length}`;
  },
  importLibraryZip: async () => ({ id: 'MeineLib@1.0.0', name: 'MeineLib', version: '1.0.0' }),
  checkFlash: async (device) => {
    if (device === 'pergola') throw new UserError('protected device');
  },
  startFlash: (device) => {
    flashed.push(device);
    return 'job-flash-1';
  },
});
after(async () => {
  await mcp.stopMcp();
  await app.close();
});

const LAN = '192.168.1.60';
type Rpc = { statusCode: number; body: string; json: () => any };
let rid = 0;
async function rpc(method: string, params: unknown, o: { token?: string; ip?: string; on?: ReturnType<typeof Fastify> } = {}): Promise<Rpc> {
  const headers: Record<string, string> = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  return (o.on ?? app).inject({ method: 'POST', url: '/mcp', remoteAddress: o.ip ?? LAN, headers, payload: { jsonrpc: '2.0', id: ++rid, method, params } });
}
async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await rpc('tools/call', { name, arguments: args }, { token });
  assert.equal(r.statusCode, 200, r.body);
  const res = r.json().result as { content: { text: string }[]; isError?: boolean };
  return { text: res.content.map((c) => c.text).join('\n'), isError: !!res.isError };
}
async function toolNames(token: string) {
  const r = await rpc('tools/list', {}, { token });
  assert.equal(r.statusCode, 200, r.body);
  return (r.json().result.tools as { name: string }[]).map((t) => t.name).sort();
}

test('Bündel: SDK-Version fest, Lizenztexte daneben', async () => {
  const lic = fs.readFileSync(bundle.replace(/\.mjs$/, '.licenses.txt'), 'utf8');
  for (const p of ['@modelcontextprotocol/sdk 1.32.2', 'zod 4.6.7']) assert.ok(lic.includes(p), p);
  const sdk = await mcp.loadSdk();
  assert.equal(sdk.versions?.sdk, '1.32.2');
});

let token = '';

test('aus oder ohne Schlüssel: /mcp gibt es nicht (404)', async () => {
  assert.equal((await rpc('tools/list', {})).statusCode, 404);
  await mcp.setSwitches({ enabled: true });
  assert.equal((await rpc('tools/list', {})).statusCode, 404, 'an, aber ohne Schlüssel');
  token = await mcp.newToken();
  assert.match(token, /^sy_[A-Za-z0-9_-]{43}$/);
  const saved = fs.readFileSync(path.join(data, 'mcp.json'), 'utf8');
  assert.equal(saved.includes(token), false, 'Schlüssel nur als Hash gespeichert');
});

test('Docker: /mcp braucht den Schlüssel, keine Sitzung – die übrige API bleibt gesperrt', async () => {
  assert.equal((await rpc('tools/list', {}, { token })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/info', remoteAddress: LAN })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/info', remoteAddress: LAN, headers: { 'x-sy-internal': 'falsch' } })).statusCode, 401);
});

test('falscher/fehlender Schlüssel → 401, nach 5 Versuchen 5 min Sperre (je Adresse)', async () => {
  const ip = '192.168.1.77';
  assert.equal((await rpc('tools/list', {}, { ip })).statusCode, 401);
  for (let i = 0; i < 4; i++) assert.equal((await rpc('tools/list', {}, { ip, token: 'sy_falsch' })).statusCode, 401);
  assert.equal((await rpc('tools/list', {}, { ip, token: 'sy_falsch' })).statusCode, 429, 'gesperrt für weitere falsche Versuche');
  assert.equal((await rpc('tools/list', {}, { ip })).statusCode, 429, 'auch ohne Schlüssel');
  // A25 N3: hinter Ingress/Proxy teilen sich alle eine Adresse – der richtige Schlüssel kommt trotzdem durch
  assert.equal((await rpc('tools/list', {}, { ip, token })).statusCode, 200, 'richtiger Schlüssel nie ausgesperrt');
  assert.equal((await rpc('tools/list', {}, { ip, token: 'sy_falsch' })).statusCode, 429, 'Sperre bleibt für falsche Versuche');
  assert.equal((await rpc('tools/list', {}, { token })).statusCode, 200, 'andere Adresse nicht betroffen');
});

test('neuer Schlüssel macht den alten ungültig', async () => {
  const old = token;
  token = await mcp.newToken();
  assert.equal((await rpc('tools/list', {}, { token: old, ip: '192.168.1.78' })).statusCode, 401);
  assert.equal((await rpc('tools/list', {}, { token })).statusCode, 200);
});

test('nur Lesen: keine Schreib-/Bau-/Flash-Werkzeuge', async () => {
  assert.deepEqual(await toolNames(token), ['get_device', 'get_logs', 'get_pin_table', 'get_watch', 'list_devices', 'list_files', 'list_libraries', 'read_file']);
});

test('Secret-Filter: Werte aus secrets.yaml und Datenpfad erscheinen nie', async () => {
  const devs = await call(token, 'list_devices');
  assert.equal(devs.text.includes(SECRET), false);
  assert.ok(devs.text.includes('••••'));
  const f = await call(token, 'read_file', { project: 'kueche', path: 'kueche.ino' });
  assert.equal(f.isError, false);
  assert.equal(f.text.includes(SECRET), false);
  assert.equal(f.text.includes(data), false);
  assert.ok(f.text.includes('<data>'));
  const files = await call(token, 'list_files', { project: 'kueche' });
  assert.equal(files.text.includes('secrets.yaml'), false);
  // Muster ohne secrets.yaml: GitHub-Token, JWT, Passwort-Zuweisung
  const s = mcp.scrub('ghp_' + 'a'.repeat(36) + ' eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk\nwifi:\n  password: hunter22\n');
  assert.equal(/ghp_a|eyJhbG|hunter22/.test(s), false, s);
  // Schlüsselnamen mit Ziffern (Abnahme A25 N1): Quelltext, JSON, YAML in Anführungszeichen
  const d = mcp.scrub(
    'const char* token2 = "plainvalue123";\n{"api_key_2": "plainvalue456"}\nwifi2_password: \'plainvalue789\'\n#define MQTT_PASS_1 = "plainvalue000"\nmy2secret3: "plainvalue111"\n  token_3: plainvalue222\n',
  );
  assert.equal(/plainvalue/.test(d), false, d);
  assert.ok(d.includes('token2 = "••••"'), d);
  // YAML ohne Anführungszeichen mit pass/pwd/secret am Namensende (Abnahme A25 N4); !secret bleibt, passive/compass nicht
  const y = mcp.scrub('mqtt_pass: unquoted123\nmy_secret: unquoted456\nap_pwd2: unquoted789\nwifi:\n  password: !secret wifi_pw\npassive_scan: true\ncompass: 12\n');
  assert.equal(/unquoted/.test(y), false, y);
  assert.ok(y.includes('password: !secret wifi_pw') && y.includes('passive_scan: true') && y.includes('compass: 12'), y);
});

test('Pfade: kein .., kein absoluter Pfad, nie secrets.yaml', async () => {
  for (const p of ['../other/x.ino', 'a/../../x', '/etc/passwd', 'C:/x.txt', 'secrets.yaml', 'sub/Secrets.yaml', '']) {
    const r = await call(token, 'read_file', { project: 'kueche', path: p });
    assert.equal(r.isError, true, p);
  }
});

test('Schreiben: Secret-Werte, Tokens und •••• werden abgelehnt, normaler Inhalt geht', async () => {
  await mcp.setSwitches({ write: true });
  assert.ok((await toolNames(token)).includes('write_file'));
  for (const content of [`const char* pw = "${SECRET}";`, `// ${'ghp_' + 'B'.repeat(36)}`, 'const char* pw = "••••";']) {
    const r = await call(token, 'write_file', { project: 'kueche', path: 'kueche.ino', content });
    assert.equal(r.isError, true, content);
  }
  assert.equal((await call(token, 'write_file', { project: 'kueche', path: '../x.ino', content: 'x' })).isError, true);
  assert.equal(written.length, 0);
  const ok = await call(token, 'write_file', { project: 'kueche', path: 'src/helfer.h', content: '#pragma once\n' });
  assert.equal(ok.isError, false, ok.text);
  assert.deepEqual(written, [{ project: 'kueche', path: 'src/helfer.h', content: '#pragma once\n' }]);
});

test('Aktivität: Werkzeug und Ziel, keine Inhalte', async () => {
  const st = await mcp.mcpState();
  assert.ok(st.activity.some((a) => a.tool === 'write_file' && a.target === 'kueche/src/helfer.h' && a.ok));
  const all = JSON.stringify(st.activity);
  assert.equal(all.includes('#pragma'), false);
  assert.equal(all.includes(SECRET), false);
  await mcp.clearActivity();
  assert.equal((await mcp.mcpState()).activity.length, 0);
});

test('Bauen: nur ein Build gleichzeitig, fehlende Bibliothek → Hinweis', async () => {
  const first = call(token, 'build', { device: 'kueche' });
  for (let i = 0; i < 50 && !releaseBuild; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(releaseBuild, 'Build gestartet');
  const second = await call(token, 'build', { device: 'kueche' });
  assert.equal(second.isError, true);
  releaseBuild!();
  const r = await first;
  assert.equal(r.isError, false, r.text);
  const j = JSON.parse(r.text);
  assert.equal(j.ok, true);
  assert.equal(j.diagnostics[0].file, 'sketch/kueche.ino');
  assert.deepEqual(j.firmware, { id: 'fw2', version: '1.0.1', flashBytes: 1000, flashMax: 2000, ramBytes: 300 });
  assert.ok(j.hint);
  assert.equal(r.text.includes(data), false);
});

test('Bauen: zwei gleichzeitige Aufrufe → nur einer startet', async () => {
  releaseBuild = undefined;
  const before = buildPosts;
  const both = Promise.all([call(token, 'build', { device: 'kueche' }), call(token, 'build', { device: 'kueche' })]);
  for (let i = 0; i < 50 && !releaseBuild; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(releaseBuild, 'Build gestartet');
  // Abgelehnter Aufruf nennt die Job-Nummer; build_status geht auch ohne sie (letzter KI-Build)
  const third = await call(token, 'build', { device: 'kueche' });
  const id = /job ([\w-]+)\)/i.exec(third.text)?.[1];
  assert.ok(id, third.text);
  const running = JSON.parse((await call(token, 'build_status')).text);
  assert.equal(running.job, id);
  assert.equal(running.state, 'running');
  releaseBuild!();
  const res = await both;
  assert.equal(buildPosts - before, 1, 'nur ein Build-Auftrag');
  assert.equal(res.filter((r) => r.isError).length, 1);
  assert.equal(JSON.parse((await call(token, 'build_status', { job: id })).text).ok, true);
});

test('Flashen nur als Anfrage: geschützt nie, Freigabe in der Oberfläche, Ablauf nach 10 min', async () => {
  assert.equal((await toolNames(token)).includes('request_flash'), false, 'Flash-Schalter aus');
  await mcp.setSwitches({ flash: true });
  assert.ok((await toolNames(token)).includes('request_flash'));
  assert.equal((await call(token, 'request_flash', { device: 'pergola' })).isError, true, 'geschütztes Gerät');
  assert.equal((await call(token, 'request_flash', { device: 'leer' })).isError, true, 'ohne Firmware');

  const a = JSON.parse((await call(token, 'request_flash', { device: 'kueche' })).text);
  assert.equal(a.state, 'pending');
  assert.equal(flashed.length, 0, 'noch nichts geflasht');
  assert.equal((await call(token, 'request_flash', { device: 'kueche' })).isError, true, 'nur eine offene Anfrage je Gerät');
  assert.equal(mcp.openRequests().length, 1);
  const decided = await mcp.decideRequest(a.request, true);
  assert.equal(decided.state, 'allowed');
  assert.deepEqual(flashed, ['kueche']);
  assert.equal(JSON.parse((await call(token, 'flash_status', { request: a.request })).text).state, 'allowed');
  await assert.rejects(mcp.decideRequest(a.request, true), 'nicht zweimal');

  const b = JSON.parse((await call(token, 'request_flash', { device: 'kueche' })).text);
  await mcp.decideRequest(b.request, false);
  assert.equal(JSON.parse((await call(token, 'flash_status', { request: b.request })).text).state, 'rejected');

  const c = JSON.parse((await call(token, 'request_flash', { device: 'kueche' })).text);
  const realNow = Date.now;
  Date.now = () => realNow() + 10 * 60_000 + 1000;
  try {
    assert.equal(mcp.openRequests().length, 0);
    await assert.rejects(mcp.decideRequest(c.request, true));
    assert.equal(JSON.parse((await call(token, 'flash_status', { request: c.request })).text).state, 'expired');
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(flashed, ['kueche'], 'abgelehnt/abgelaufen flasht nicht');
});

// ---------- Anlegen (0.25, Schalter create) ----------

const devYaml = (name: string, extra = '') => `name: ${name}\nproject: ${name}\nboard:\n  core: esp32:esp32@3.3.5\n  fqbn: esp32:esp32:esp32c3\n${extra}`;
const zipB64 = (files: Record<string, string>) => {
  const z = new AdmZip();
  for (const [p, c] of Object.entries(files)) z.addFile(p, Buffer.from(c, 'utf8'));
  return z.toBuffer().toString('base64');
};

test('Anlegen: Werkzeuge nur mit Schalter, kein Löschen', async () => {
  const off = await toolNames(token);
  for (const n of ['import_project', 'set_definition', 'assign_discovered', 'list_secrets', 'import_library']) assert.equal(off.includes(n), false, n);
  await mcp.setSwitches({ create: true });
  assert.equal((await mcp.mcpState()).create, true);
  const on = await toolNames(token);
  for (const n of ['import_project', 'set_definition', 'assign_discovered', 'list_secrets', 'list_discovered', 'import_library']) assert.ok(on.includes(n), n);
  assert.equal(on.some((n) => /delete|remove/.test(n)), false, 'kein Lösch-Werkzeug');
});

test('Anlegen: list_secrets nur Namen', async () => {
  const r = await call(token, 'list_secrets');
  assert.equal(r.isError, false, r.text);
  assert.ok(r.text.includes('wifi_password'));
  assert.equal(r.text.includes(SECRET), false);
});

test('Anlegen: import_project lehnt Secrets, dir: und fremde Paketquellen ab', async () => {
  const bad: [string, Record<string, string>][] = [
    ['secrets.h', { 'neu/neu.ino': 'void setup(){}', 'neu/secrets.h': '#define X 1' }],
    ['secrets.yaml', { 'neu/neu.ino': 'void setup(){}', 'neu/secrets.yaml': 'a: b' }],
    ['Secret-Wert', { 'neu/neu.ino': `const char* pw = "${SECRET}";` }],
    ['dir:', { 'neu/neu.ino': 'x', 'neu/sketch.yaml': 'profiles:\n  p:\n    fqbn: esp32:esp32:esp32c3\n    libraries:\n      - dir: C:/Users\n' }],
    ['Paketquelle', { 'neu/neu.ino': 'x', 'neu/sketch.yaml': 'profiles:\n  p:\n    platforms:\n      - platform: x:y (1.0.0)\n        platform_index_url: https://example.invalid/index.json\n' }],
  ];
  for (const [what, files] of bad) {
    const r = await call(token, 'import_project', { project: 'neu', zip_base64: zipB64(files) });
    assert.equal(r.isError, true, what);
  }
  // Abnahme-Nits: UTF-16, Binärdatei und große Dateien werden auch geprüft, kaputte sketch.yaml abgelehnt
  const raw = (files: Record<string, Buffer>) => {
    const z = new AdmZip();
    for (const [p, c] of Object.entries(files)) z.addFile(p, c);
    return z.toBuffer().toString('base64');
  };
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`pw=${SECRET}`, 'utf16le')]);
  const bin = Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(SECRET, 'utf8'), Buffer.from([0])]);
  const big = Buffer.from('x'.repeat(600 * 1024) + SECRET, 'utf8');
  for (const [what, b] of [['UTF-16', u16], ['binär', bin], ['groß', big]] as const) {
    const r = await call(token, 'import_project', { project: 'neu', zip_base64: raw({ 'neu/neu.ino': Buffer.from('x'), 'neu/data.txt': b }) });
    assert.equal(r.isError, true, what);
  }
  assert.equal((await call(token, 'import_project', { project: 'neu', zip_base64: zipB64({ 'neu/neu.ino': 'x', 'neu/sketch.yaml': 'profiles: [\n  - dir: x\n' }) })).isError, true, 'kaputte sketch.yaml');
  assert.equal((await call(token, 'import_project', { project: 'neu' })).isError, true, 'weder ZIP noch Dateien');
  assert.equal((await call(token, 'import_project', { project: 'neu', files: [{ path: '../x.ino', content: 'x' }] })).isError, true, 'Pfad');
  assert.equal(staged.length, 0, 'nichts übernommen');

  const ok = await call(token, 'import_project', {
    project: 'neu',
    files: [
      { path: 'neu.ino', content: 'void setup(){}\nvoid loop(){}\n' },
      { path: 'sketch.yaml', content: 'profiles:\n  p:\n    fqbn: esp32:esp32:esp32c3\n    platforms:\n      - platform: esp32:esp32 (3.3.5)\n        platform_index_url: https://espressif.github.io/arduino-esp32/package_esp32_index.json\n    libraries:\n      - ArduinoJson (7.4.2)\n' },
    ],
  });
  assert.equal(ok.isError, false, ok.text);
  assert.deepEqual(imported, [{ upload: 'upload-1', name: 'neu' }]);
  // Pfade mit Backslash im ZIP (Windows) gehen auch
  const win = await call(token, 'import_project', { project: 'neu2', zip_base64: zipB64({ 'neu2\\neu2.ino': 'void setup(){}' }) });
  assert.equal(win.isError, false, win.text);
});

test('Anlegen: import_library prüft und gibt die Kennung zurück', async () => {
  assert.equal((await call(token, 'import_library', { zip_base64: zipB64({ 'MeineLib/src/a.h': `// ${'ghp_' + 'C'.repeat(36)}` }) })).isError, true, 'Token');
  const r = await call(token, 'import_library', { zip_base64: zipB64({ 'MeineLib/library.properties': 'name=MeineLib\nversion=1.0.0\n' }) });
  assert.equal(r.isError, false, r.text);
  assert.ok(r.text.includes('local: MeineLib@1.0.0'));
});

test('Anlegen: set_definition – Klartext-Passwort nein, Schutz bleibt, Hinweis bei geschützt', async () => {
  assert.equal((await call(token, 'set_definition', { device: 'neu', yaml: devYaml('neu', 'ota:\n  password: klartext1\n') })).isError, true, 'Klartext');
  assert.equal((await call(token, 'set_definition', { device: 'neu', yaml: devYaml('anders') })).isError, true, 'Name');
  for (const u of ['http://github.com/a/b.git', 'https://example.com/a/b.git', 'https://github.com.evil.io/a/b.git', 'file:///etc/x']) {
    assert.equal((await call(token, 'set_definition', { device: 'git1', yaml: devYaml('git1', `libraries:\n  - git: ${u}\n`) })).isError, true, u);
  }
  // Abnahme 72369d6: nichts darf als rohe Zeile in die erzeugte sketch.yaml (dir:-Einschleusen)
  const inj = [
    'libraries:\n  - "Foo@1)\\n      - dir: /x\\n      - Bar (1"\n',
    'libraries:\n  - "Foo: bar@1.0"\n',
    'libraries:\n  - "Foo#x@1.0"\n',
    'libraries:\n  - "Foo@1.0 x"\n',
    'libraries:\n  - local: "a\\nb"\n',
    'libraries:\n  - git: "https://github.com/a/b\\n  - dir: /x"\n',
    'libraries:\n  - 42\n',
  ];
  for (const x of inj) assert.equal((await call(token, 'set_definition', { device: 'git1', yaml: devYaml('git1', x) })).isError, true, x);
  for (const x of ['  options:\n    PartitionScheme: "a\\n      - dir: /x"\n', '  options:\n    "a: b": c\n']) {
    const y = devYaml('git1').replace('  fqbn: esp32:esp32:esp32c3\n', `  fqbn: esp32:esp32:esp32c3\n${x}`);
    assert.equal((await call(token, 'set_definition', { device: 'git1', yaml: y })).isError, true, x);
  }
  assert.equal((await call(token, 'set_definition', { device: 'git1', yaml: devYaml('git1').replace('fqbn: esp32:esp32:esp32c3', 'fqbn: "esp32:esp32:esp32c3\\n      - dir: /x"') })).isError, true, 'fqbn');
  const lib = await call(token, 'set_definition', { device: 'git1', yaml: devYaml('git1', 'libraries:\n  - Adafruit NeoPixel@1.12.3\n  - local: MeineLib@1.0.0\n').replace('  fqbn: esp32:esp32:esp32c3\n', '  fqbn: esp32:esp32:esp32c3\n  options:\n    PartitionScheme: huge_app\n    FlashSize: 4M\n') });
  assert.equal(lib.isError, false, lib.text);
  for (const u of ['https://github.com/a/b.git#v1.0', 'https://gitlab.com/a/b.git', 'https://codeberg.org/a/b.git']) {
    const g = await call(token, 'set_definition', { device: 'git1', yaml: devYaml('git1', `libraries:\n  - git: ${u}\n`) });
    assert.equal(g.isError, false, `${u}: ${g.text}`);
  }
  const a = await call(token, 'set_definition', { device: 'neu', yaml: devYaml('neu', 'ota:\n  password: !secret wifi_password\n') });
  assert.equal(a.isError, false, a.text);
  assert.equal(JSON.parse(a.text).created, true);
  assert.equal(JSON.parse(a.text).warning, undefined);

  await store.saveDeviceYaml('schutz', devYaml('schutz', 'protected: true\n'));
  const off = await call(token, 'set_definition', { device: 'schutz', yaml: devYaml('schutz') });
  assert.equal(off.isError, true, 'Schutz entfernen nur in der Oberfläche');
  assert.match((await store.getDevice('schutz')).yaml, /protected: true/);
  const keep = await call(token, 'set_definition', { device: 'schutz', yaml: devYaml('schutz', 'protected: true\ndefines:\n  X: 1\n') });
  assert.equal(keep.isError, false, keep.text);
  assert.ok(JSON.parse(keep.text).warning);
});

test('Anlegen: assign_discovered schreibt nur OTA-Adresse und Port', async () => {
  assert.equal((await call(token, 'assign_discovered', { device: 'neu', instance: 'gibtsnicht' })).isError, true);
  assert.equal((await call(token, 'assign_discovered', { device: 'gibtsnicht', instance: 'lampe-c3' })).isError, true);
  const r = await call(token, 'assign_discovered', { device: 'neu', instance: 'lampe-c3' });
  assert.equal(r.isError, false, r.text);
  const m = await call(token, 'assign_discovered', { device: 'schutz', instance: 'mega' });
  assert.ok(JSON.parse(m.text).warning);
  assert.deepEqual(otaSet, [
    { device: 'neu', host: 'lampe-c3.local', port: 3232 },
    { device: 'schutz', host: '192.168.1.17', port: 65280 },
  ]);
  await mcp.setSwitches({ create: false });
});

// ---------- eigener Port (HA: einziger Weg aus dem LAN) ----------

/** Echte HTTP-Anfrage ohne Keep-alive (fetch/undici stürzt unter Windows beim erzwungenen Ende ab) */
function httpReq(port: number, method: string, url: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: { connection: 'close', ...headers } }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (b += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on('error', reject);
    r.end(body);
  });
}
async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const p = (s.address() as net.AddressInfo).port;
  await new Promise((r) => s.close(r));
  return p;
}

test('mcp_port: Prüfung des Werts (Umgebung oder options.json)', () => {
  process.env.SKETCHYARD_MCP_PORT = '80';
  assert.ok(mcp.portSetting().error);
  process.env.SKETCHYARD_MCP_PORT = String(PORT);
  assert.ok(mcp.portSetting().error);
  process.env.SKETCHYARD_MCP_PORT = 'abc';
  assert.ok(mcp.portSetting().error);
  delete process.env.SKETCHYARD_MCP_PORT;
  assert.deepEqual(mcp.portSetting(), {});
  fs.writeFileSync(path.join(data, 'options.json'), JSON.stringify({ mcp_port: 6099 }));
  assert.deepEqual(mcp.portSetting(), { port: 6099 });
  fs.writeFileSync(path.join(data, 'options.json'), JSON.stringify({}));
  assert.deepEqual(mcp.portSetting(), {});
});

test('eigener Port: nur /mcp, alles andere 404; aus → Port zu', async () => {
  const port = await freePort();
  process.env.SKETCHYARD_MCP_PORT = String(port);
  try {
    const st = await mcp.setSwitches({ enabled: true });
    assert.equal(st.listening, port);
    const list = await httpReq(port, 'POST', '/mcp', { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' }, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
    assert.equal(list.status, 200);
    assert.ok((JSON.parse(list.body) as { result: { tools: unknown[] } }).result.tools.length >= 7);
    for (const u of ['/api/info', '/api/devices', '/', '/index.html', '/api/secrets']) assert.equal((await httpReq(port, 'GET', u)).status, 404, u);
    assert.equal((await httpReq(port, 'POST', '/mcp')).status, 401);

    await mcp.setSwitches({ enabled: false });
    assert.equal((await mcp.mcpState()).listening, undefined);
    await assert.rejects(httpReq(port, 'POST', '/mcp'), 'Port geschlossen');
  } finally {
    delete process.env.SKETCHYARD_MCP_PORT;
    await mcp.setSwitches({ enabled: true });
  }
});

test('eigener Port belegt: klare Meldung, Server läuft weiter', async () => {
  const blocker = net.createServer();
  await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
  const port = (blocker.address() as net.AddressInfo).port;
  process.env.SKETCHYARD_MCP_PORT = String(port);
  const origErr = console.error;
  console.error = () => undefined;
  try {
    await mcp.setSwitches({ enabled: false });
    const st = await mcp.setSwitches({ enabled: true });
    assert.equal(st.listening, undefined);
    assert.ok(st.listenError && st.listenError.includes(String(port)), st.listenError);
    assert.equal((await rpc('tools/list', {}, { token })).statusCode, 200, 'Haupt-Port arbeitet weiter');
  } finally {
    console.error = origErr;
    delete process.env.SKETCHYARD_MCP_PORT;
    await mcp.setSwitches({ enabled: false });
    await new Promise((r) => blocker.close(r));
  }
});
