import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyReply } from 'fastify';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import { APP_VERSION, DATA, HOST, P, PORT } from './config.js';
import { ensureCli } from './cli.js';
import { jobs, type Job } from './jobs.js';
import * as store from './store.js';
import * as pk from './packages.js';
import * as libs from './libraries.js';
import { firmwareDir, listFirmware, startBuild, fqbnFull } from './build.js';
import { defaultOtaPort, listSerialPorts, otaPossible, preFlashChecks, startFlash, startUsbFlash } from './flash.js';
import { events as discEvents, found, refreshNow, startDiscovery, status } from './discovery.js';
import { importProject, importZip, previewImport, previewZip, stageZip, type ImportOptions } from './importer.js';

const cleanPath = (p: string) => (p ?? '').trim().replace(/^"|"$/g, '');
import { ensureDir, safeJoin, UserError } from './util.js';
import { mqttInfo, startMqtt } from './mqtt.js';

const app = Fastify({ logger: { level: process.env.SKETCHYARD_LOG || 'warn' }, bodyLimit: 20 * 1024 * 1024 });

/** Läuft als Home-Assistant-App? Dann nur über Ingress (HA-Anmeldung) erreichbar. */
const IN_HA = !!process.env.SUPERVISOR_TOKEN;
const INGRESS_PROXY = '172.30.32.2';
if (IN_HA && process.env.SKETCHYARD_DIRECT_ACCESS !== '1') {
  // Die App hat keine eigene Anmeldung: mit host_network wäre der Port sonst im ganzen LAN offen.
  app.addHook('onRequest', async (req, reply) => {
    const ip = req.socket.remoteAddress?.replace(/^::ffff:/, '');
    if (ip === INGRESS_PROXY || ip === '127.0.0.1' || ip === '::1') return;
    reply.code(403).send({ error: 'Sketchyard ist nur über Home Assistant (Seitenleiste) erreichbar' });
  });
}
await app.register(multipart, { limits: { fileSize: 200 * 1024 * 1024 } });

app.setErrorHandler((err: Error & { status?: number; statusCode?: number }, _req, reply) => {
  const code = err instanceof UserError ? 400 : (err.statusCode ?? 500);
  if (code >= 500) app.log.error(err);
  reply.status(code).send({ error: err.message });
});

// ---------- Live-Ereignisse (Server-Sent Events) ----------

function sse(reply: FastifyReply) {
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const send = (event: string, data: unknown) => reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const ka = setInterval(() => reply.raw.write(': ka\n\n'), 20000);
  return { send, onClose: (fn: () => void) => reply.raw.on('close', () => { clearInterval(ka); fn(); }) };
}

app.get('/api/events', (_req, reply) => {
  const s = sse(reply);
  s.send('jobs', jobs.jobs.map((j) => jobs.summary(j)));
  s.send('status', Object.fromEntries(status));
  const onJob = (j: Job) => s.send('job', jobs.summary(j));
  const onStatus = () => s.send('status', Object.fromEntries(status));
  jobs.on('update', onJob);
  discEvents.on('status', onStatus);
  s.onClose(() => {
    jobs.off('update', onJob);
    discEvents.off('status', onStatus);
  });
});

app.get<{ Params: { id: string } }>('/api/jobs/:id/stream', (req, reply) => {
  const job = jobs.get(req.params.id);
  if (!job) return reply.status(404).send({ error: 'Aufgabe nicht gefunden' });
  const s = sse(reply);
  s.send('backlog', job.log);
  s.send('job', jobs.summary(job));
  const onLog = (id: string, line: string) => id === job.id && s.send('log', line);
  const onJob = (j: Job) => j.id === job.id && s.send('job', jobs.summary(j));
  jobs.on('log', onLog);
  jobs.on('update', onJob);
  s.onClose(() => {
    jobs.off('log', onLog);
    jobs.off('update', onJob);
  });
});

app.get('/api/jobs', async () => jobs.jobs.map((j) => jobs.summary(j)));
app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req) => {
  const j = jobs.get(req.params.id);
  if (!j) throw new UserError('Aufgabe nicht gefunden');
  return { ...jobs.summary(j), log: j.log };
});

// ---------- Allgemein ----------

app.get('/api/info', async () => ({ version: APP_VERSION, data: DATA, port: PORT, platform: process.platform, ha: IN_HA }));
app.get('/api/settings', async () => store.getSettings());
app.put<{ Body: Partial<store.Settings> }>('/api/settings', async (req) => {
  const cur = await store.getSettings();
  if (req.body.indexUrls) {
    const urls = req.body.indexUrls.map((u) => u.trim()).filter(Boolean);
    for (const u of urls) if (!/^https?:\/\//.test(u)) throw new UserError(`Keine gültige URL: ${u}`);
    cur.indexUrls = urls;
  }
  if (req.body.mqtt !== undefined) {
    const m = req.body.mqtt;
    if (m?.url && !/^mqtts?:\/\/[^\s/]+(:\d+)?\/?$/.test(m.url.trim())) throw new UserError('MQTT-Adresse bitte als mqtt://host:1883');
    cur.mqtt = m?.url ? { url: m.url.trim(), username: m.username?.trim() || undefined, passwordSecret: m.passwordSecret?.trim() || undefined } : undefined;
  }
  await store.saveSettings(cur);
  if (req.body.mqtt !== undefined) await startMqtt();
  return { ok: true };
});
app.get('/api/mqtt', async () => mqttInfo());
app.get('/api/secrets', async () => ({ text: await store.readSecretsText() }));
app.put<{ Body: { text: string } }>('/api/secrets', async (req) => {
  try {
    await store.writeSecretsText(req.body.text);
  } catch (e) {
    throw new UserError(`YAML-Fehler: ${(e as Error).message}`);
  }
  return { ok: true };
});

// ---------- Geräte ----------

async function deviceSummary(e: store.DeviceEntry) {
  const name = path.basename(e.file, '.yaml');
  const st = (await store.getState())[name] ?? {};
  const d = e.def;
  const fw = d ? (await listFirmware(name))[0] : undefined;
  return {
    name,
    error: e.error,
    project: d?.project,
    core: d?.board.core,
    fqbn: d ? fqbnFull(d) : undefined,
    board: d?.board.fqbn.split(':')[2],
    host: d?.ota?.host,
    port: d ? (d.ota?.port ?? defaultOtaPort(d)) : undefined,
    ota: d ? otaPossible(d) : false,
    version: d?.defines?.FW_VERSION !== undefined ? String(d.defines.FW_VERSION) : undefined,
    status: status.get(name),
    lastBuild: st.lastBuild,
    lastFlash: st.lastFlash,
    latestFirmware: fw ? { id: fw.id, version: fw.version, builtAt: fw.builtAt } : undefined,
    // nur wenn Sketchyard schon geflasht hat – sonst ist unbekannt, was auf dem Gerät läuft
    updateDue: !!fw && !!st.lastFlash?.ok && st.lastFlash.id !== fw.id,
    knownBad: d ? pk.knownBadFor(d.board.core) : undefined,
    running: jobs.jobs.filter((j) => j.device === name && (j.state === 'running' || j.state === 'queued')).map((j) => ({ id: j.id, kind: j.kind })),
  };
}

app.get('/api/devices', async () => Promise.all((await store.listDevices()).map(deviceSummary)));
app.get<{ Params: { name: string } }>('/api/devices/:name', async (req) => {
  const e = await store.getDevice(req.params.name);
  return { ...(await deviceSummary(e)), yaml: e.yaml, libraries: e.def?.libraries ?? [], options: e.def?.board.options ?? {} };
});

app.post<{ Body: { name: string; project: string; core: string; fqbn: string; options?: Record<string, string>; host?: string; newProject?: boolean } }>('/api/devices', async (req) => {
  const b = req.body;
  if (b.newProject && !(await store.listProjects()).includes(b.project)) await store.createProject(b.project);
  const def: store.DeviceDef = { name: b.name, project: b.project, board: { core: b.core, fqbn: b.fqbn, options: b.options ?? {} }, libraries: [], defines: {}, ota: { method: 'espota', host: b.host ?? '' } };
  await store.createDevice(def, ` Gerät ${b.name}\n Passwörter als  !secret name  (secrets.yaml), z. B.  password: !secret ota_passwort`);
  return { ok: true };
});

app.put<{ Params: { name: string }; Body: { yaml: string } }>('/api/devices/:name', async (req) => {
  await store.saveDeviceYaml(req.params.name, req.body.yaml);
  return { ok: true };
});

app.delete<{ Params: { name: string } }>('/api/devices/:name', async (req) => {
  await store.deleteDevice(req.params.name);
  return { ok: true };
});

app.patch<{ Params: { name: string }; Body: { core: string; fqbn: string; options: Record<string, string> } }>('/api/devices/:name/board', async (req) => {
  const { core, fqbn, options } = req.body;
  await store.patchDevice(req.params.name, (doc) => {
    doc.setIn(['board', 'core'], core);
    doc.setIn(['board', 'fqbn'], fqbn);
    doc.setIn(['board', 'options'], doc.createNode(options ?? {}));
  });
  return { ok: true };
});

app.post<{ Params: { name: string }; Body: { spec: store.LibSpec; withDeps?: boolean } }>('/api/devices/:name/libraries', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const add: store.LibSpec[] = [req.body.spec];
  // Registry-Bibliotheken: Abhängigkeiten (neueste Version) mit eintragen
  if (typeof req.body.spec === 'string' && req.body.withDeps !== false) {
    const nm = req.body.spec.slice(0, req.body.spec.lastIndexOf('@'));
    const info = await libs.registryInfo(nm);
    for (const dep of info?.dependencies ?? []) {
      const di = await libs.registryInfo(dep.name);
      if (di) add.push(`${di.name}@${di.latest}`);
    }
  }
  const sameLib = (a: store.LibSpec, b: store.LibSpec) => {
    if (typeof a === 'string' && typeof b === 'string') return a.slice(0, a.lastIndexOf('@')) === b.slice(0, b.lastIndexOf('@'));
    if (typeof a === 'object' && typeof b === 'object' && 'local' in a && 'local' in b) return a.local.split('@')[0] === b.local.split('@')[0];
    if (typeof a === 'object' && typeof b === 'object' && 'git' in a && 'git' in b) return a.git.split('#')[0] === b.git.split('#')[0];
    return false;
  };
  const added: string[] = [];
  await store.patchDevice(req.params.name, (doc) => {
    const list = (def.libraries ?? []).slice();
    for (const s of add) {
      const i = list.findIndex((x) => sameLib(x, s));
      if (i >= 0 && s !== req.body.spec) continue; // Abhängigkeit schon da
      if (i >= 0) list[i] = s;
      else list.push(s);
      added.push(libs.specLabel(s));
    }
    doc.setIn(['libraries'], doc.createNode(list));
  });
  return { ok: true, added };
});

app.delete<{ Params: { name: string; idx: string } }>('/api/devices/:name/libraries/:idx', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const list = (def.libraries ?? []).slice();
  list.splice(Number(req.params.idx), 1);
  await store.patchDevice(req.params.name, (doc) => doc.setIn(['libraries'], doc.createNode(list)));
  return { ok: true };
});

app.post<{ Params: { name: string } }>('/api/devices/:name/build', async (req) => {
  await store.loadDevice(req.params.name);
  return { job: startBuild(req.params.name).id };
});

app.post<{ Params: { name: string }; Body: { firmware?: string } }>('/api/devices/:name/flash', async (req) => {
  return { job: startFlash(req.params.name, req.body?.firmware).id };
});

app.post<{ Params: { name: string }; Body: { port: string; firmware?: string } }>('/api/devices/:name/usb-flash', async (req) => {
  if (!req.body?.port) throw new UserError('Schnittstelle fehlt');
  return { job: startUsbFlash(req.params.name, req.body.port, req.body.firmware).id };
});

app.get('/api/serial-ports', async () => listSerialPorts());

app.get<{ Params: { name: string } }>('/api/devices/:name/firmware', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const st = (await store.getState())[req.params.name] ?? {};
  return (await listFirmware(req.params.name)).map((f) => ({ ...f, flashed: st.lastFlash?.ok && st.lastFlash.id === f.id, problems: preFlashChecks(def, f) }));
});

app.get<{ Params: { name: string; id: string; file: string } }>('/api/devices/:name/firmware/:id/:file', async (req, reply) => {
  const dir = safeJoin(firmwareDir(store.checkDeviceName(req.params.name)), req.params.id);
  const f = safeJoin(dir, req.params.file);
  const fw = (await listFirmware(req.params.name)).find((x) => x.id === req.params.id);
  const ext = path.extname(f);
  const nice = `${req.params.name}${fw?.version ? '-' + fw.version : ''}-${req.params.id}${req.params.file.replace(/^firmware/, '').replace(ext, '')}${ext}`;
  reply.header('content-disposition', `attachment; filename="${nice}"`);
  reply.type('application/octet-stream');
  return reply.send(fs.createReadStream(f));
});

app.post('/api/status/refresh', async () => {
  await refreshNow();
  return Object.fromEntries(status);
});
app.get('/api/discovered', async () => {
  const devices = (await store.listDevices()).map((d) => d.def).filter((d) => !!d);
  return [...found.values()].map((f) => ({ ...f, device: devices.find((d) => d!.ota?.host && (d!.ota.host === f.ip || d!.ota.host.replace(/\.$/, '') === f.host?.replace(/\.$/, '')))?.name }));
});

// ---------- Projekte ----------

app.get('/api/projects', async () => {
  const devs = (await store.listDevices()).map((d) => d.def).filter((d) => !!d);
  return (await store.listProjects()).map((p) => ({ name: p, devices: devs.filter((d) => d!.project === p).map((d) => d!.name) }));
});
app.post<{ Body: { name: string } }>('/api/projects', async (req) => {
  await store.createProject(req.body.name);
  return { ok: true };
});
app.post<{ Body: { path: string } }>('/api/projects/import/preview', async (req) => previewImport(cleanPath(req.body.path)));
app.post('/api/projects/import-zip/preview', async (req) => {
  const file = await req.file();
  if (!file) throw new UserError('Keine Datei');
  const upload = await stageZip(await file.toBuffer());
  return { upload, ...(await previewZip(upload)) };
});
app.post<{ Body: ImportOptions & { path?: string; upload?: string } }>('/api/projects/import', async (req) => {
  const { path: p, upload, ...opts } = req.body;
  if (!p && !upload) throw new UserError('Ordner oder Upload fehlt');
  const title = upload ? 'Import (ZIP)' : `Import ${path.basename(cleanPath(p!))}`;
  const job = jobs.start('import', title, {}, (ctx) => (upload ? importZip(upload, opts, ctx) : importProject(cleanPath(p!), opts, ctx)));
  const done = await jobs.wait(job);
  if (done.state === 'failed') throw new UserError(done.error ?? 'Import fehlgeschlagen');
  return done.result;
});app.get<{ Params: { p: string } }>('/api/projects/:p/files', async (req) => store.projectFiles(req.params.p));
app.get<{ Params: { p: string }; Querystring: { path: string } }>('/api/projects/:p/file', async (req) => ({ content: await store.readProjectFile(req.params.p, req.query.path) }));
app.put<{ Params: { p: string }; Querystring: { path: string }; Body: { content: string } }>('/api/projects/:p/file', async (req) => {
  await store.writeProjectFile(req.params.p, req.query.path, req.body.content);
  return { ok: true };
});
app.delete<{ Params: { p: string }; Querystring: { path: string } }>('/api/projects/:p/file', async (req) => {
  await store.deleteProjectFile(req.params.p, req.query.path);
  return { ok: true };
});

// ---------- Boards / Cores ----------

app.get('/api/cores', async () => pk.listCores());
app.post('/api/cores/refresh', async () => {
  const job = jobs.start('index', 'Paket-Indizes aktualisieren', { dedupe: true }, async (ctx) => {
    const c = await pk.loadIndexes(true, ctx);
    ctx.log(`${c.platforms.length} Core-Versionen${c.errors.length ? `, ${c.errors.length} Fehler` : ''}`);
  });
  return { job: job.id };
});
app.get<{ Params: { core: string } }>('/api/cores/:core/boards', async (req) => {
  const core = req.params.core;
  if (!(await pk.hasCoreDefs(core))) {
    const pl = await pk.findPlatform(core);
    return { ready: false, size: Number(pl.size) || 0 };
  }
  return { ready: true, boards: await pk.listBoards(core), knownBad: pk.knownBadFor(core) };
});
app.post<{ Params: { core: string } }>('/api/cores/:core/defs', async (req) => {
  const core = req.params.core;
  await pk.findPlatform(core);
  const job = jobs.start('core', `Core ${core} laden`, { dedupe: true }, (ctx) => pk.ensureCoreDefs(core, ctx));
  return { job: job.id };
});
app.get('/api/toolchain', async () => pk.toolchainOverview());
app.post('/api/toolchain/cleanup', async () => ({ freed: await pk.removeOrphanTools() }));
app.delete<{ Params: { core: string } }>('/api/toolchain/:core', async (req) => {
  await pk.removeCore(req.params.core);
  return { ok: true };
});

// Eigener Paket-Index für arduino-cli (nur benötigte Werkzeuge)
app.get<{ Params: { file: string } }>('/pkgindex/:file', async (req) => pk.servedIndex(req.params.file));

// ---------- Bibliotheken ----------

app.get<{ Querystring: { q?: string } }>('/api/libraries/search', async (req) => libs.searchRegistry(req.query.q ?? ''));
app.get('/api/libraries/own', async () => libs.listOwn());
app.get('/api/libraries/usage', async () => libs.usage());
app.post<{ Body: { url: string; ref?: string } }>('/api/libraries/git', async (req) => {
  const spec = req.body.ref ? `${req.body.url}#${req.body.ref}` : req.body.url;
  const job = jobs.start('library', `Git ${spec}`, {}, (ctx) => libs.fetchGit(spec, ctx));
  const done = await jobs.wait(job);
  if (done.state === 'failed') throw new UserError(done.error ?? 'Fehlgeschlagen');
  return { ok: true };
});
app.post<{ Body: { path: string } }>('/api/libraries/local', async (req) => libs.importLocal(req.body.path));
app.post('/api/libraries/zip', async (req) => {
  const file = await req.file();
  if (!file) throw new UserError('Keine Datei');
  return libs.importZip(await file.toBuffer());
});
app.delete<{ Params: { kind: 'git' | 'local'; id: string } }>('/api/libraries/own/:kind/:id', async (req) => {
  await libs.removeOwn(req.params.kind, req.params.id);
  return { ok: true };
});

// ---------- Oberfläche ----------

const here = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(here, '..', '..', 'web', 'dist');
if (fs.existsSync(webDist)) {
  await app.register(fastifyStatic, { root: webDist, prefix: '/' });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.url.startsWith('/pkgindex/')) return reply.status(404).send({ error: 'Nicht gefunden' });
    return reply.sendFile('index.html');
  });
} else {
  app.get('/', async () => ({ hint: 'Oberfläche noch nicht gebaut: npm run build -w web' }));
}

// ---------- Start ----------

for (const d of [P.projects, P.devices, P.libraries, P.firmware, P.builds, P.indexes]) await ensureDir(d);
jobs.persistTo(path.join(DATA, 'jobs.json'));
await app.listen({ port: PORT, host: HOST });
console.log(`Sketchyard ${APP_VERSION} läuft auf http://localhost:${PORT}  (Daten: ${DATA})`);

// Im Hintergrund: arduino-cli bereitstellen, Indizes laden, Gerätesuche starten
jobs.start('setup', 'Start: arduino-cli und Paket-Indizes', { lock: ['cli'], dedupe: true }, async (ctx) => {
  await ensureCli(ctx);
  const c = await pk.loadIndexes(false, ctx);
  ctx.log(`${c.platforms.length} Core-Versionen bekannt`);
});
startDiscovery();
void startMqtt();
