// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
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
import { clearBlocksDelivered, firmwareDir, listFirmware, startBuild, startLibBuild, fqbnFull } from './build.js';
import * as bulk from './bulk.js';
import { libUpdateFor } from './libchanges.js';
import { EXT_BOARDS } from './extboards.js';
import { extImage, extManifest, registerExtFlash } from './extflash.js';
import { assertFlashAllowed,defaultOtaPort, listSerialPorts, otaMethod, otaPossible, preFlashChecks, runningBytes, startFlash, startUsbFlash, stateHost } from './flash.js';
import { events as discEvents, found, refreshNow, startDiscovery, status } from './discovery.js';
import { importProject, importZip, previewImport, previewZip, stageZip, type ImportOptions } from './importer.js';

const cleanPath = (p: string) => (p ?? '').trim().replace(/^"|"$/g, '');
import { ensureDir, safeJoin, UserError } from './util.js';
import { haOrphans, legacyTopics, loraBlock, loraBlockState, loraForget, loraUnblock, mqttInfo, mqttState, publishAll, publishWatch, removeHaOrphans, removeLegacyTopics, sendDeviceCommand, startMqtt } from './mqtt.js';
import { checkWrite, needsFull, noteRequested, WATCH_SECONDS, watchSupport, watchView, watchWriterFor } from './watch.js';
import type { FastifyRequest } from 'fastify';
import { clearLogs, devEvents, getLogs, runningVersion, runtime } from './devstate.js';
import { appTimeZone, blocksSupported, bundledVersion, defaultBlocks, ethernetDefines, haValuesCheck, hasBlocks, loraDefines, loraGatewayDefines, loraFreshNetId, loraGatewayNetIdKnown, loraNetMembers, mqttAuthMissing, mqttForeignBroker, mqttPasswordName, objectId, persistInterval, sleepDefines } from './blocks.js';
import { normSpec, wsUrl } from './havalues.js';
import { haEntities, haValuesInfo, startHaValues } from './havalues-run.js';
import { posixTz, timeZones } from './tz.js';
import { haLocation, haTimeZone } from './ha.js';
import { devicePins, ioContext, ioIssues, missingIoLibs, unusedIoLibs } from './iotable.js';
import { assignPins, assistModules, checkAssistBoard, checkPicks, type AssistPick } from './assign.js';
import { checkIo, ioLibs, rowPins, validateIo, type IoItem } from './io.js';
import { wiringMissingPage, wiringPage } from './wiring/page.js';
import { getProfile, listProfiles } from './profiles.js';
import { modulesForWeb } from './modules.js';
import { addGitModule, createOwnModule, importOwnModuleZip, MAX_ZIP_BYTES, modulesWhere, ownModules, ownModuleZip, parseModuleGit, removeOwnModule, scanOwnModules } from './ownmodules.js';
import { planWebFlash, reportWebFlash, startWebFlash } from './webflash.js';
import { passwordChangePending } from './otaauth.js';
import { isReservedWord } from './secretpolicy.js';
import { deviceSecretKeys } from './devsecret.js';
import { hotspotFallback, setupState, wifiSecrets } from './setup.js';
import { getDefaults, setDefaults, wifiModeOf, type DefaultsBody } from './defaults.js';
import { applyBackup, createBackup, defaultChoice, stageBackup, type Choice, type FirmwareChoice } from './backup.js';
import { applyPackage, createPackage, packagePreview, stagePackage, type PackageChoices } from './package.js';
import { applyModule, createProjectFrom, makeDir, moduleChange, renamePath, type ProjectTemplate } from './projects.js';
import { historyChanges, historyFile, historyInfo, restoreState, saveState } from './history.js';
import { exampleBoardProblem, exampleFile, exampleIo, getExample, listExamples, projectExample } from './examples.js';
import { curLang, langOf, setBackgroundLang, tr, withLang } from './i18n.js';
import { authOn, initAuth, registerAuth } from './auth.js';
import * as mcp from './mcp.js';
import { registerCsrf } from './csrf.js';
import { ensureSecret, generateSecret, randomSecret, type SecretKind } from './secretgen.js';
import { devIdHex } from './loranet.js';

// Fehler in Hintergrundarbeit (MQTT, Gerätesuche) dürfen den Server nie beenden
process.on('unhandledRejection', (e) => console.error('Background error:', store.redactSecrets(String((e as Error)?.stack ?? e))));

const app = Fastify({ logger: { level: process.env.SKETCHYARD_LOG || 'warn' }, bodyLimit: 20 * 1024 * 1024 });
// Sprache je Anfrage (x-sy-lang der App) – gilt auch für Aufgaben, die die Anfrage startet
app.addHook('onRequest', (req, _reply, done) => withLang(langOf(req.headers), done));
// Ändernde Anfragen nur von der eigenen Oberfläche (auch Uploads, auch ohne Anmeldung)
registerCsrf(app);

/** Läuft als Home-Assistant-App? Dann nur über Ingress (HA-Anmeldung) erreichbar. */
const IN_HA = !!process.env.SUPERVISOR_TOKEN;
const INGRESS_PROXY = '172.30.32.2';
if (IN_HA && process.env.SKETCHYARD_DIRECT_ACCESS !== '1') {
  // Die App hat keine eigene Anmeldung: mit host_network wäre der Port sonst im ganzen LAN offen.
  app.addHook('onRequest', async (req, reply) => {
    const ip = req.socket.remoteAddress?.replace(/^::ffff:/, '');
    if (ip === INGRESS_PROXY || ip === '127.0.0.1' || ip === '::1') return;
    reply.code(403).send({ error: tr('Sketchyard can only be reached through Home Assistant (sidebar)') });
  });
}
// Fehlerformat {error} – vor allen Routen setzen, Fastify bindet den Handler beim Anlegen der Route
app.setErrorHandler((err: Error & { status?: number; statusCode?: number }, _req, reply) => {
  // isomorphic-git: ungültiger Pfad im Verlauf → Fehler der Anfrage, kein Serverfehler
  const badPath = (err as { code?: string }).code === 'UnsafeFilepathError';
  const code = err.statusCode ?? (err instanceof UserError || badPath ? 400 : 500);
  if (code >= 500) app.log.error(err);
  reply.status(code).send({ error: store.redactSecrets(err.message) });
});

// Ohne HA (Docker): eigene Anmeldung; sonst meldet /api/auth „aus“
const AUTH = authOn(IN_HA);
if (AUTH) {
  await initAuth();
  await registerAuth(app);
} else app.get('/api/auth', async () => ({ on: false }));
await app.register(multipart, { limits: { fileSize: 200 * 1024 * 1024 } });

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
  s.send('runtime', Object.fromEntries(runtime));
  const onJob = (j: Job) => s.send('job', jobs.summary(j));
  const onStatus = () => s.send('status', Object.fromEntries(status));
  const onRt = (name: string, r: unknown) => s.send('devstate', { name, runtime: r });
  const onLog = (name: string, line: unknown) => s.send('devlog', { name, line });
  // KI-Schnittstelle: offene Flash-Anfragen (Banner), Aktivität, Zustand
  const onMcp = () => void mcp.mcpState().then((m) => s.send('mcp', m)).catch(() => undefined);
  onMcp();
  mcp.mcpEvents.on('state', onMcp);
  s.onClose(() => mcp.mcpEvents.off('state', onMcp));
  jobs.on('update', onJob);
  discEvents.on('status', onStatus);
  devEvents.on('state', onRt);
  devEvents.on('log', onLog);
  s.onClose(() => {
    jobs.off('update', onJob);
    discEvents.off('status', onStatus);
    devEvents.off('state', onRt);
    devEvents.off('log', onLog);
  });
});

app.get<{ Params: { id: string } }>('/api/jobs/:id/stream', (req, reply) => {
  const job = jobs.get(req.params.id);
  if (!job) return reply.status(404).send({ error: tr('Job not found') });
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
  if (!j) throw new UserError(tr('Job not found'));
  return { ...jobs.summary(j), log: j.log };
});

// ---------- Allgemein ----------

app.get('/api/info', async () => ({ version: APP_VERSION, data: DATA, port: PORT, platform: process.platform, ha: IN_HA, auth: AUTH, docker: !IN_HA && process.env.SKETCHYARD_DOCKER === '1' }));
app.get('/api/settings', async () => store.getSettings());
app.put<{ Body: Partial<store.Settings> }>('/api/settings', async (req) => {
  const cur = await store.getSettings();
  if (req.body.indexUrls) {
    const urls = req.body.indexUrls.map((u) => u.trim()).filter(Boolean);
    for (const u of urls) if (!/^https?:\/\//.test(u)) throw new UserError(tr('Not a valid URL: {url}', { url: u }));
    cur.indexUrls = urls;
  }
  if (req.body.mqtt !== undefined) {
    const m = req.body.mqtt;
    if (m?.url && !/^mqtts?:\/\/[^\s/]+(:\d+)?\/?$/.test(m.url.trim())) throw new UserError(tr('Please give the MQTT address as mqtt://host:1883'));
    cur.mqtt = m?.url ? { url: m.url.trim(), username: m.username?.trim() || undefined, passwordSecret: m.passwordSecret?.trim() || undefined } : undefined;
  }
  if (req.body.deviceMqtt !== undefined) {
    const m = req.body.deviceMqtt;
    if (m?.host && !/^[\w.-]+$/.test(m.host.trim())) throw new UserError(tr('Broker for devices: IP or name only, e.g. 192.168.1.10'));
    if (m?.port !== undefined && m.port !== null && (!Number.isInteger(Number(m.port)) || Number(m.port) < 1 || Number(m.port) > 65535)) throw new UserError('Port 1–65535');
    cur.deviceMqtt = m?.host
      ? { host: m.host.trim(), port: m.port ? Number(m.port) : undefined, username: m.username?.trim() || undefined, passwordSecret: m.passwordSecret?.trim() || undefined }
      : undefined;
  }
  if (req.body.mqttForce !== undefined) cur.mqttForce = !!req.body.mqttForce || undefined;
  if (req.body.deviceLang !== undefined) cur.deviceLang = req.body.deviceLang === 'de' ? 'de' : 'en';
  if (req.body.haApi !== undefined) {
    // Home Assistant außerhalb der HA-App (A24): Adresse + Long-Lived-Token als Secret-Name (nie der Token selbst)
    const h = req.body.haApi;
    const url = h?.url?.trim();
    if (url) {
      wsUrl(url); // prüft das Format
      const sec = h?.tokenSecret?.trim();
      if (sec && !(sec in (await store.loadSecrets()))) throw new UserError(`${tr('Home Assistant token')}: ${tr('“{name}” does not exist in secrets.yaml', { name: sec })}`);
      cur.haApi = { url, ...(sec ? { tokenSecret: sec } : {}) };
    } else cur.haApi = undefined;
  }
  await store.saveSettings(cur);
  if (req.body.haApi !== undefined) void startHaValues();
  setBackgroundLang(cur.deviceLang);
  // Entitätsnamen der App folgen der Gerätesprache → Discovery neu senden
  if (req.body.deviceLang !== undefined) void publishAll().catch(() => {});
  if (req.body.mqtt !== undefined || req.body.mqttForce !== undefined) await startMqtt();
  return { ok: true };
});
// Standard-Zugangsdaten (0.25.1): WLAN + MQTT für Geräte; Passwörter nur „gesetzt“, nie der Wert. Kein MCP-Zugriff.
app.get('/api/defaults', async () => getDefaults());
app.put<{ Body: DefaultsBody }>('/api/defaults', async (req) => {
  const r = await setDefaults(req.body ?? {});
  void publishAll();
  return r;
});
app.get('/api/mqtt', async () => mqttInfo());
// Werte aus Home Assistant (A24): Zustand und Auswahl (nur lesend)
app.get('/api/havalues', async () => ({ ...haValuesInfo(), ha: IN_HA, env: !!(process.env.SKETCHYARD_HA_URL && process.env.SKETCHYARD_HA_TOKEN) }));
app.get('/api/havalues/entities', async () => haEntities());

// ---------- KI-Schnittstelle (MCP, A25) ----------

// Endpunkt für KI-Clients: eigener Schlüssel statt Sitzung. In HA hier nur über Ingress/lokal –
// aus dem LAN über den eigenen Port mcp_port (zweiter Listener, nur /mcp).
app.route({ method: ['GET', 'POST', 'DELETE'], url: '/mcp', handler: mcp.handleMcp });
app.get('/api/mcp', async () => mcp.mcpState());
app.put<{ Body: Partial<mcp.McpSwitches> }>('/api/mcp', async (req) => mcp.setSwitches(req.body ?? {}));
app.post('/api/mcp/token', async () => ({ token: await mcp.newToken() }));
app.delete('/api/mcp/token', async () => {
  await mcp.deleteToken();
  return { ok: true };
});
app.delete('/api/mcp/activity', async () => {
  await mcp.clearActivity();
  return { ok: true };
});
app.post<{ Params: { id: string; what: string } }>('/api/mcp/requests/:id/:what', async (req) => {
  if (req.params.what !== 'allow' && req.params.what !== 'reject') throw new UserError(tr('Not found'));
  return mcp.decideRequest(req.params.id, req.params.what === 'allow');
});

// ---------- Sicherung ----------

app.get<{ Querystring: { secrets?: string; firmware?: FirmwareChoice } }>('/api/backup', async (req, reply) => {
  const fw = (['none', 'flashed', 'all'] as const).includes(req.query.firmware as FirmwareChoice) ? (req.query.firmware as FirmwareChoice) : 'flashed';
  const { buffer, filename } = await createBackup({ secrets: req.query.secrets === '1', firmware: fw });
  reply.header('content-disposition', `attachment; filename="${filename}"`);
  reply.type('application/zip');
  return reply.send(buffer);
});
app.post('/api/backup/preview', async (req) => {
  const file = await req.file();
  if (!file) throw new UserError(tr('No file'));
  const r = await stageBackup(await file.toBuffer());
  return { ...r, items: r.items.map((i) => ({ ...i, choice: defaultChoice(i) })) };
});
app.post<{ Body: { upload: string; choices: Record<string, Choice> } }>('/api/backup/import', async (req) => {
  const r = await applyBackup(req.body.upload, req.body.choices ?? {});
  void publishAll();
  return r;
});

// ---------- Projekt-Paket (M7) ----------

type PkgQuery = { devices?: string; firmware?: string };
// devices fehlt → alle Geräte; devices= (leer) → keine Geräte, nur das Projekt
const pkgOpts = (q: PkgQuery) => ({ devices: typeof q.devices === 'string' ? q.devices.split(',').filter(Boolean) : undefined, firmware: q.firmware === '1' });
app.get<{ Params: { name: string }; Querystring: PkgQuery }>('/api/projects/:name/package/preview', async (req) => packagePreview(req.params.name, pkgOpts(req.query)));
app.get<{ Params: { name: string }; Querystring: PkgQuery }>('/api/projects/:name/package', async (req, reply) => {
  const { buffer, filename } = await createPackage(req.params.name, pkgOpts(req.query));
  reply.header('content-disposition', `attachment; filename="${filename}"`);
  reply.type('application/zip');
  return reply.send(buffer);
});
app.post('/api/package/preview', async (req) => {
  const file = await req.file();
  if (!file) throw new UserError(tr('No file'));
  return stagePackage(await file.toBuffer());
});
app.post<{ Body: PackageChoices & { upload: string } }>('/api/package/import', async (req) => {
  const { upload, ...choices } = req.body ?? ({} as PackageChoices & { upload: string });
  const r = await applyPackage(upload, choices);
  void publishAll();
  return r;
});
app.get('/api/secrets', async () => ({ text: await store.readSecretsText() }));
// Nur die Namen (Auswahllisten in Formularen) – Werte bleiben verdeckt
app.get('/api/secrets/names', async () => Object.keys(await store.loadSecrets()).sort());
// Name des gespeicherten WLANs für den Anlege-Assistenten („Gespeichertes WLAN verwenden (…)“) – nie das Passwort
app.get('/api/secrets/wifi-name', async () => {
  const s = (await store.loadSecrets()).wifi_ssid;
  return { ssid: s === null || s === undefined || typeof s === 'object' ? null : String(s) };
});
// Einträge für die verdeckte Liste (Anzeige maskiert, „zeigen“ im Browser)
app.get('/api/secrets/entries', async () =>
  Object.entries(await store.loadSecrets()).map(([key, v]) => {
    const value = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    // reserved: Wert ist ein App-Wort (sketchyard …) – wird nie ausgeblendet, UI warnt (0.26.2)
    return { key, value, reserved: isReservedWord(value) };
  }),
);
app.put<{ Body: { key: string; value: string } }>('/api/secrets/entry', async (req) => {
  await store.setSecret(req.body.key?.trim(), String(req.body.value ?? ''));
  return { ok: true };
});
// Zufällig erzeugen (LoRa-Schlüssel, OTA-Passwort) – Antwort ohne Wert; vorhandenes nur mit overwrite
app.post<{ Body: { key: string; kind: SecretKind; overwrite?: boolean } }>('/api/secrets/generate', async (req) =>
  ({ ok: true, ...(await generateSecret(String(req.body?.key ?? '').trim(), req.body?.kind, req.body?.overwrite === true)) }),
);
app.delete<{ Params: { key: string } }>('/api/secrets/entry/:key', async (req) => {
  await store.removeSecret(req.params.key);
  return { ok: true };
});
app.put<{ Body: { text: string } }>('/api/secrets', async (req) => {
  try {
    await store.writeSecretsText(req.body.text);
  } catch (e) {
    throw new UserError(tr('YAML error: {msg}', { msg: (e as Error).message }));
  }
  return { ok: true };
});

// ---------- Geräte ----------

async function deviceSummary(e: store.DeviceEntry) {
  const name = path.basename(e.file, '.yaml');
  const st = (await store.getState())[name] ?? {};
  const d = e.def;
  const fws = d ? await listFirmware(name) : [];
  const fw = fws[0];
  return {
    name,
    error: e.error,
    project: d?.project,
    core: d?.board.core,
    fqbn: d ? fqbnFull(d) : undefined,
    board: d?.board.fqbn.split(':')[2],
    host: d?.ota?.host?.trim() || undefined,
    // ota.host leer: IP, die das Gerät gerade per MQTT meldet (nicht bei Schlafgeräten) – nur als Angebot für den
    // Flash aus der Oberfläche, nach Bestätigung genau dieser IP
    hostState: d ? stateHost(d, name) : undefined,
    port: d ? (d.ota?.port ?? defaultOtaPort(d)) : undefined,
    ota: d ? otaPossible(d) : false,
    method: d ? otaMethod(d) : undefined,
    protected: !!d?.protected,
    // 1.1: Anzeigename, nur für die App
    friendlyName: d?.friendly_name?.trim() || undefined,
    version: d?.defines?.FW_VERSION !== undefined ? String(d.defines.FW_VERSION) : undefined,
    status: status.get(name),
    lastBuild: st.lastBuild,
    lastFlash: st.lastFlash,
    latestFirmware: fw ? { id: fw.id, version: fw.version, builtAt: fw.builtAt } : undefined,
    // nur wenn Sketchyard schon geflasht hat – sonst ist unbekannt, was auf dem Gerät läuft
    installed: store.installedOf(st),
    updateDue: !!fw && !!store.installedOf(st) && store.installedOf(st)!.id !== fw.id,
    knownBad: d ? pk.knownBadFor(d.board.core, d) : undefined,
    // M7: neueste für dieses Gerät freie Core-Version; nur gesperrte neuere → Hinweis statt Abzeichen.
    // Rückweg nur, solange die alte Version noch installiert ist
    ...(d ? await pk.newerCore(d.board.core, d).then((n) => ({ coreNewer: n.version, coreNewerBlocked: n.blocked })).catch(() => ({})) : {}),
    corePrev: d && st.prevCore && st.prevCore !== d.board.core && (await pk.installedCoreDirs(st.prevCore).catch(() => [])).length ? st.prevCore : undefined,
    // was das Gerät selbst meldet (Baustein status bzw. mDNS) – nur dann „läuft“
    runtime: runtime.get(name),
    runningVersion: runningVersion(name),
    blocks: d?.sketchyard ? { status: !!d.sketchyard.status, logs: !!d.sketchyard.logs, ota: !!d.sketchyard.ota, network: !!d.sketchyard.network, version: d.sketchyard.version, watch: !watchSupport(d), ...(d.sketchyard.lora_gateway ? { loraGw: true, loraNet: !!d.sketchyard.lora_gateway.net_key } : {}) } : undefined,
    running: jobs.jobs.filter((j) => j.device === name && (j.state === 'running' || j.state === 'queued')).map((j) => ({ id: j.id, kind: j.kind })),
    // Übersicht: Klarname des Boards statt ID, veraltete Geräte-Bibliothek
    boardName: d ? await boardNameOf(d.board.core, d.board.fqbn.split(':')[2]) : undefined,
    // MQTT-Gerät, aber unter „MQTT für Geräte“ fehlt die Anmeldung (der Broker weist es ab)
    mqttNoAuth: d ? mqttAuthMissing(d, (await store.getSettings()).deviceMqtt) : false,
    // 1.0: eigener MQTT-Zugang; fremder Broker → Status/Logs nicht in der App
    mqttOwn: !!d?.sketchyard?.mqtt?.host,
    mqttForeign: d ? mqttForeignBroker(d, (await store.getSettings()).deviceMqtt) : false,
    // WLAN: Standard (wifi_ssid/wifi_password) oder eigenes – Badge „eigenes WLAN“
    wifiMode: d ? wifiModeOf(d) : undefined,
    // 1.1.3: neuere Geräte-Bibliothek mit Änderungen für dieses Gerät (nach dem, was darauf läuft)
    libUpdate: d ? await libUpdateFor(d, fws) : undefined,
    // 0.26.1: OTA-Passwort geändert, Gerät hat noch das alte (nur Ja/Nein, nie Werte)
    otaPwPending: d ? await otaPwPendingOf(name, d) : false,
  };
}

async function otaPwPendingOf(name: string, d: store.DeviceDef): Promise<boolean> {
  try {
    const { p } = await store.resolveSecrets({ p: d.ota?.password });
    return await passwordChangePending(name, p);
  } catch {
    return false; // Geheimnis fehlt → keine Aussage
  }
}

/** Klarname eines Boards aus boards.txt (nur wenn der Core schon geladen ist – sonst undefined). */
async function boardNameOf(core: string, id: string | undefined) {
  if (!id || !(await pk.hasCoreDefs(core).catch(() => false))) return undefined;
  return (await pk.listBoards(core).catch(() => [])).find((b) => b.id === id)?.name;
}

app.get('/api/devices', async () => Promise.all((await store.listDevices()).map(deviceSummary)));
app.get<{ Params: { name: string } }>('/api/devices/:name', async (req) => {
  const e = await store.getDevice(req.params.name);
  const d = e.def;
  const pw = d?.ota?.password;
  return {
    ...(await deviceSummary(e)),
    yaml: e.yaml,
    // Werkzeuge für Board/Core schon geladen → kein Hinweis „erster Bau ca. 5 min“ (A15)
    toolsReady: d ? await pk.toolsReady(d) : false,
    libraries: d?.libraries ?? [],
    options: d?.board.options ?? {},
    // Rohwerte fürs Formular – Passwörter nur als Name des Secrets, nie der Wert
    otaRaw: { host: d?.ota?.host ?? '', port: d?.ota?.port ?? null, method: d?.ota?.method ?? '', passwordSecret: pw instanceof store.Secret ? pw.name : null, passwordPlain: pw !== undefined && pw !== null && !(pw instanceof store.Secret) },
    blocksRaw: d?.sketchyard
      ? {
          ...d.sketchyard,
          network: d.sketchyard.network
            ? {
                ...d.sketchyard.network,
                ssid: d.sketchyard.network.ssid instanceof store.Secret ? d.sketchyard.network.ssid.name : undefined,
                password: d.sketchyard.network.password instanceof store.Secret ? d.sketchyard.network.password.name : undefined,
                hotspot: d.sketchyard.network.hotspot
                  ? {
                      after_min: d.sketchyard.network.hotspot.after_min ?? 3,
                      password: d.sketchyard.network.hotspot.password instanceof store.Secret ? d.sketchyard.network.hotspot.password.name : undefined,
                    }
                  : undefined,
              }
            : undefined,
          // 1.0: MQTT des Geräts – Passwort nur als Name des Secrets
          mqtt: d.sketchyard.mqtt
            ? {
                host: d.sketchyard.mqtt.host,
                port: d.sketchyard.mqtt.port,
                user: d.sketchyard.mqtt.user instanceof store.Secret ? undefined : (d.sketchyard.mqtt.user as string | undefined),
                userSecret: d.sketchyard.mqtt.user instanceof store.Secret ? d.sketchyard.mqtt.user.name : undefined,
                password: d.sketchyard.mqtt.password instanceof store.Secret ? d.sketchyard.mqtt.password.name : undefined,
              }
            : undefined,
        }
      : null,
    blocksSupported: d ? blocksSupported(d.board.fqbn) : false,
    libBundled: await bundledVersion(),
    setup: d ? await setupState(d, { configured: !!mqttState.source, connected: mqttState.connected }) : undefined,
    defines: Object.entries(d?.defines ?? {}).map(([key, v]) =>
      v instanceof store.Secret ? { key, type: 'secret', secret: v.name } : { key, type: typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'bool' : 'text', value: v === null || v === undefined ? '' : v },
    ),
  };
});

interface OtaBody {
  host?: string;
  port?: number | null;
  method?: 'espota' | 'http' | 'none' | '';
  /** Klartext → wird in secrets.yaml als <gerät>_ota abgelegt */
  password?: string;
  /** vorhandenen Eintrag aus secrets.yaml verwenden ('' = kein Passwort) */
  passwordSecret?: string;
}

/** OTA-Angaben in ein YAML-Dokument schreiben; Passwort nur als !secret. */
async function applyOta(doc: { setIn(p: unknown[], v: unknown): void; deleteIn(p: unknown[]): boolean }, name: string, o: OtaBody) {
  if (o.host !== undefined) doc.setIn(['ota', 'host'], o.host.trim());
  if (o.port !== undefined) {
    if (o.port === null || !o.port) doc.deleteIn(['ota', 'port']);
    else if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new UserError('Port 1–65535');
    else doc.setIn(['ota', 'port'], o.port);
  }
  if (o.method !== undefined) {
    if (!o.method) doc.deleteIn(['ota', 'method']);
    else doc.setIn(['ota', 'method'], o.method);
  }
  if (o.password) {
    const { ota: key } = await deviceSecretKeys(name, ['ota'] as const);
    await store.setSecret(key, o.password, `OTA-Passwort ${name}`);
    doc.setIn(['ota', 'password'], new store.Secret(key));
  } else if (o.passwordSecret !== undefined) {
    if (!o.passwordSecret) doc.deleteIn(['ota', 'password']);
    else {
      if (!(o.passwordSecret in (await store.loadSecrets()))) throw new UserError(tr('“{name}” does not exist in secrets.yaml', { name: o.passwordSecret }));
      doc.setIn(['ota', 'password'], new store.Secret(o.passwordSecret));
    }
  }
}

app.get('/api/profiles', async () => listProfiles());
// Arten der Pin-Tabelle aus den Modul-Manifesten (Auswahl, Pin-Markierung, Palette)
app.get('/api/modules', async () => modulesForWeb());
// Eigene Module (A23): DATA/modules und Git (URL + Commit)
app.get('/api/modules/own', async () => ownModules());
app.get('/api/modules/own/where', async () => modulesWhere());
app.post('/api/modules/own/rescan', async () => scanOwnModules());
app.post<{ Body: { url: string; commit: string; trust?: boolean } }>('/api/modules/own/git', async (req) => {
  if (req.body?.trust !== true) throw new UserError(tr('Confirm first: own modules run their code on your device when it is built'));
  parseModuleGit(req.body.url, req.body.commit);
  const job = jobs.start('library', `Module ${req.body.url}@${String(req.body.commit).slice(0, 12)}`, {}, (ctx) => addGitModule(req.body.url, req.body.commit, ctx));
  const done = await jobs.wait(job);
  if (done.state === 'failed') throw new UserError(done.error ?? 'Fehlgeschlagen');
  return ownModules();
});
app.delete<{ Querystring: { folder: string } }>('/api/modules/own', async (req) => {
  await removeOwnModule(String(req.query.folder ?? ''));
  return ownModules();
});
// Assistent „Neues Modul“ (I2C) und ZIP hin/zurück (HA-App/Docker: kein Zugriff auf den Datenordner)
app.post('/api/modules/own/new', async (req) => {
  const r = await createOwnModule(req.body);
  return { ...r, list: ownModules() };
});
app.get<{ Querystring: { folder: string } }>('/api/modules/own/zip', async (req, reply) => {
  const { buffer, filename } = await ownModuleZip(String(req.query.folder ?? ''));
  reply.header('content-disposition', `attachment; filename="${filename}"`);
  reply.type('application/zip');
  return reply.send(buffer);
});
app.post<{ Querystring: { overwrite?: string } }>('/api/modules/own/zip', async (req) => {
  const file = await req.file({ limits: { fileSize: MAX_ZIP_BYTES } });
  if (!file) throw new UserError(tr('No file'));
  const buf = await file.toBuffer().catch(() => null);
  if (!buf || file.file.truncated) throw new UserError(tr('ZIP larger than {n} MB', { n: MAX_ZIP_BYTES / 1048576 }));
  const r = await importOwnModuleZip(buf, req.query.overwrite === '1');
  return { ...r, list: ownModules() };
});

app.post<{
  Body: {
    name: string;
    project: string;
    core: string;
    fqbn: string;
    options?: Record<string, string>;
    host?: string;
    newProject?: boolean;
    template?: ProjectTemplate;
    example?: string;
    ota?: OtaBody;
    protected?: boolean;
    profile?: string;
    /** Baustein ha gleich an (Standard: an, wenn der Broker für Geräte eingetragen ist) */
    ha?: boolean;
    /** OTA-Passwort automatisch erzeugen und als Secret <gerät>_ota ablegen (wenn keins angegeben) */
    otaAuto?: boolean;
    /** Hotspot als Rückfall mit ap_password (Assistent) */
    hotspot?: boolean;
    /** neues WLAN gleich als Secrets ablegen (sonst wifi_ssid/wifi_password aus secrets.yaml) */
    wifi?: { ssid: string; password?: string } | false;
    /** Assistent (A35): Module mit Anzahl – Pins schlägt der Server vor (nur neues Projekt mit Vorlage) */
    modules?: AssistPick[];
  };
}>(
  '/api/devices',
  async (req) => {
    const b = req.body;
    store.checkDeviceName(b.name);
    // Vorlage mit Bibliothek, wenn das Board Bausteine kann – dann auch die Bausteine einschalten
    const tpl = b.template ?? 'modules';
    const exists = (await store.listProjects()).includes(b.project);
    // Gerät zu einem Projekt aus einem Beispiel (Projektseite): erstes Gerät bekommt das Beispiel
    // (Pin-Tabelle, Bibliotheken, Bausteine) – weitere Geräte haben ihre eigene Tabelle schon
    const fromProject =
      exists && !(await store.listDevices()).some((d) => d.def?.project === b.project) ? await projectExample(store.projectDir(b.project)) : undefined;
    const example = b.newProject && !exists ? (b.example ? await getExample(b.example) : tpl === 'ha-demo' ? await getExample('AllFeatures') : undefined) : fromProject;
    if (example) {
      const problem = exampleBoardProblem(example, b.fqbn);
      if (problem) throw new UserError(problem);
    }
    const withLib = blocksSupported(b.fqbn) && tpl !== 'empty';
    const newProject = b.newProject && !exists;
    const def: store.DeviceDef = { name: b.name, project: b.project, board: { core: b.core, fqbn: b.fqbn, options: b.options ?? {} }, libraries: [], defines: { FW_VERSION: '1.0.0' }, ota: { host: (b.ota?.host ?? b.host ?? '').trim() } };
    if (b.protected) def.protected = true;
    // Modulauswahl vor dem Anlegen prüfen – sonst bliebe ein halbes Projekt zurück
    const picks = b.modules == null ? [] : checkPicks(b.modules);
    const prof = b.profile ? getProfile(b.profile) : undefined;
    if (b.profile && !prof) throw new UserError(tr('“profile”: unknown hardware profile – known: {list}', { list: listProfiles().map((x) => x.id).join(', ') }));
    if (prof) {
      if (prof.fqbn !== b.fqbn) throw new UserError(tr('“profile” {id} belongs to the board {fqbn}', { id: prof.id, fqbn: prof.fqbn }));
      def.profile = prof.id;
      // Board-Optionen des Profils (Flash-Größe, Flash-Modus) – ausdrücklich gewählte bleiben
      def.board.options = { ...prof.options, ...(b.options ?? {}) };
    }
    if (example?.libraries.length) def.libraries = [...example.libraries];
    // Beispiel mit Pin-Tabelle: Pins passend zum Chip eintragen, Sensor-Bibliotheken dazu
    if (example?.io?.length) {
      const { board } = await devicePins(def);
      const items = board ? exampleIo(example, board.family) : null;
      if (!items) throw new UserError(tr('The example “{title}” has no pins for this board ({board})', { title: example.title, board: board?.title ?? tr('no pin data') }));
      validateIo(items, Object.keys(def.defines ?? {}));
      def.io = items;
      def.libraries = [...new Set([...(def.libraries ?? []), ...ioLibs(items)])];
    }
    // Hardware-Profil: fest verbaute LED, Taster, Vext als Zeilen vorbelegen (Beispiel-Zeilen bleiben, wo sie nicht kollidieren)
    if (prof && withLib) {
      const own = def.io ?? [];
      const taken = new Set(prof.io.flatMap((p) => rowPins(p).map((x) => x.gpio)));
      def.io = [...prof.io.map((r) => ({ ...r })), ...own.filter((r) => !prof.io.some((p) => p.name === r.name) && !rowPins(r).some((x) => taken.has(x.gpio)))];
      // Expander-Kanäle, deren Expander-Zeile wegfiel, fallen mit weg
      def.io = def.io.filter((r) => !r.exp || def.io!.some((x) => x.name === r.exp && !x.exp));
      validateIo(def.io, Object.keys(def.defines ?? {}));
      // Display-Bibliotheken der Profil-Zeilen
      def.libraries = [...new Set([...(def.libraries ?? []), ...ioLibs(def.io)])];
    }
    // Hotspot als Rückfall (0.20): ap_password vor dem Anlegen prüfen – sonst bliebe ein halbes Projekt zurück
    const hotspot = b.hotspot ? await hotspotFallback() : null;
    if (b.hotspot && !hotspot) throw new UserError(tr('Hotspot password “{name}” must have 8 to 63 characters', { name: 'ap_password' }));
    if (newProject) await createProjectFrom(b.project, tpl, withLib, example);
    // Bausteine, die das Beispiel braucht (z. B. ha), gleich mit einschalten
    const extra = Object.fromEntries((example?.blocks ?? []).filter((k) => k === 'ha' || k === 'time' || k === 'sleep').map((k) => [k, true]));
    if ((b.newProject || fromProject) && withLib) {
      def.sketchyard = { ...(await defaultBlocks(def)), ...extra };
      // Neuling-Weg: HA gleich an, sobald der Broker für Geräte steht (die HA-Haken der Pins wirken sonst nicht)
      if (b.ha ?? !!(await store.getSettings()).deviceMqtt?.host) def.sketchyard.ha = true;
      else if (b.ha === false && !extra.ha) delete def.sketchyard.ha;
      if (def.sketchyard.network?.type === 'wifi') {
        // „Später“: wirklich kein WLAN eintragen (Checkliste zeigt „WLAN fehlt“, Improv bleibt an)
        if (b.wifi === false) {
          const { ssid: _s, password: _p, ...rest } = def.sketchyard.network;
          def.sketchyard.network = { ...rest, improv: true };
        } else if (b.wifi?.ssid?.trim()) def.sketchyard.network = { ...def.sketchyard.network, ...(await wifiSecrets(b.name, b.wifi)) };
        if (hotspot) def.sketchyard.network = { ...def.sketchyard.network, hotspot };
      }
    }
    // Assistent: gewählte Module mit vorgeschlagenen Pins (vorhandene Zeilen bleiben, was nicht passt, bleibt weg)
    if (picks.length && newProject && withLib && !example && def.sketchyard) {
      const r = assignPins(picks, await ioContext(def), def.io ?? []);
      if (!def.sketchyard.ha) for (const it of r.io) if (!prof?.io.some((p) => p.name === it.name)) delete it.ha;
      validateIo(r.io, Object.keys(def.defines ?? {}));
      def.io = r.io;
      def.libraries = [...new Set([...(def.libraries ?? []), ...ioLibs(r.io)])];
    }
    // Profil mit Baustein ha: Akku und GPS gleich als HA-Entitäten
    if (prof && def.sketchyard?.ha) for (const r of def.io ?? []) if ((r.type === 'battery' || r.type === 'gnss') && prof.io.some((p) => p.name === r.name)) r.ha = true;
    await store.createDevice(def, ` Device ${b.name}\n Passwords as  !secret name  (secrets.yaml), e.g.  password: !secret ota_password`);
    // Ohne angegebenes Passwort: eines erzeugen (niemand muss es kennen – die App setzt es beim Bauen ein)
    const ota: OtaBody = { ...(b.ota ?? {}) };
    if (b.otaAuto && otaPossible(def) && !ota.password && !ota.passwordSecret) ota.password = crypto.randomBytes(12).toString('base64url');
    if (b.ota || ota.password) await store.patchDevice(b.name, (doc) => applyOta(doc, b.name, ota));
    void publishAll();
    return { ok: true };
  },
);

// Assistent (A35): angebotene Module und Pin-Vorschlag für Board/Profil – derselbe Weg wie beim Anlegen
app.post<{ Body: { core: string; fqbn: string; options?: Record<string, string>; profile?: string; modules?: AssistPick[] } }>('/api/assist/pins', async (req) => {
  const b = req.body ?? ({} as typeof req.body);
  await checkAssistBoard(b.core, b.fqbn, pk.hasCoreDefs);
  const picks = checkPicks(b.modules ?? []);
  const def: store.DeviceDef = { name: 'assist', project: 'assist', board: { core: b.core, fqbn: b.fqbn, options: b.options ?? {} }, libraries: [], defines: {}, ota: { host: '' } };
  const prof = b.profile ? getProfile(b.profile) : undefined;
  if (prof && prof.fqbn === b.fqbn) {
    def.profile = prof.id;
    def.board.options = { ...prof.options, ...(b.options ?? {}) };
    def.io = prof.io.map((r) => ({ ...r }));
  }
  if (!blocksSupported(b.fqbn)) return { offered: [], io: def.io ?? [], skipped: [] };
  def.sketchyard = { ...(await defaultBlocks(def)), ha: true };
  const ctx = await ioContext(def, undefined, []);
  const offered = ctx.board ? assistModules(ctx.board.family, ctx).map((m) => ({ id: m.id, title: m.title[curLang()], group: m.group })) : [];
  const r = assignPins(picks, ctx, def.io ?? []);
  return { offered, existing: (def.io ?? []).length, ...r, board: ctx.board?.title ?? '' };
});

app.put<{ Params: { name: string }; Body: { yaml: string } }>('/api/devices/:name', async (req) => {
  await store.saveDeviceYaml(req.params.name, req.body.yaml);
  void publishAll();
  return { ok: true };
});

app.patch<{ Params: { name: string }; Body: OtaBody }>('/api/devices/:name/ota', async (req) => {
  await store.patchDevice(req.params.name, (doc) => applyOta(doc, req.params.name, req.body ?? {}));
  void publishAll();
  return { ok: true };
});

app.patch<{ Params: { name: string }; Body: { protected: boolean; confirm?: string } }>('/api/devices/:name/protected', async (req) => {
  // Schutz aufheben ist selbst eine Schutz-Handlung → auch hier den Namen verlangen
  const def = await store.loadDevice(req.params.name);
  if (def.protected && !req.body.protected && (req.body.confirm ?? '').trim() !== def.name) throw new UserError(tr('Type the device name to remove the protection'));
  await store.patchDevice(req.params.name, (doc) => {
    if (req.body.protected) doc.setIn(['protected'], true);
    else doc.deleteIn(['protected']);
  });
  void publishAll();
  return { ok: true };
});

// 1.1: Anzeigename – nur in der App; Topics, HA-Einträge und Firmware hängen weiter am Gerätenamen
app.patch<{ Params: { name: string }; Body: { friendlyName?: string | null } }>('/api/devices/:name/friendly-name', async (req) => {
  return { ok: true, friendlyName: await store.setFriendlyName(req.params.name, req.body?.friendlyName) };
});

// 1.1: Build-Zwischenstand löschen; gespeicherte Firmware (Rückweg) bleibt
app.delete<{ Params: { name: string } }>('/api/devices/:name/build-files', async (req) => {
  const name = req.params.name;
  return { ok: true, ...(await store.clearBuildFiles(name, () => jobs.jobs.some((j) => j.device === name && (j.state === 'running' || j.state === 'queued')))) };
});

/**
 * Bausteine setzen. `enabled: false` entfernt den Block (Sketch ohne Bibliothek). Fehlt er noch,
 * kommt der Vorschlag fürs Board dazu. WLAN-Zugang nur als { secret: name }.
 */
type SecretRef = { secret: string } | null | undefined;
type RadioBody = { frequency?: number | string; bandwidth?: number | string; spreading_factor?: number | string; coding_rate?: string; sync_word?: number | string; tcxo?: number | string; power?: number | string };
type LoraBody = RadioBody & { key?: SecretRef; network?: string | null; cmd_reserve_pct?: number | string | null; poll_s?: number | string | null; assume_state?: boolean };
/** Ganze Zahl aus dem Formular (leer = Standard der Bibliothek, Eintrag entfällt). */
function intForm<K extends string>(block: string, k: K, v: number | string | null | undefined, max: number): { [P in K]?: number } {
  if (v === undefined || v === null || String(v).trim() === '') return {};
  const x = Number(String(v).trim());
  if (!Number.isInteger(x) || x < 0 || x > max) throw new UserError(tr('{block}: {k} must be a whole number 0 to {max}', { block, k, max }));
  return { [k]: x } as { [P in K]?: number };
}
/** lora: Befehls-Reserve (A33), Abfrage und „Schalter springt nicht zurück“ (1.3). */
const loraCmdForm = (lo: LoraBody) => ({
  ...intForm(tr('Block lora'), 'cmd_reserve_pct', lo.cmd_reserve_pct, 50),
  ...intForm(tr('Block lora'), 'poll_s', lo.poll_s, 3600),
  ...(lo.assume_state === true ? { assume_state: true } : {}),
});
type LoraGwBody = RadioBody & { cmd_valid_min?: number | string | null; devices?: { name?: string; key?: SecretRef }[]; net_key?: SecretRef | true; clear_blocks?: boolean };
type SleepBody = { seconds?: number | string | null; awake_s?: number | string | null; wake_pin?: number | string | null; wake_level?: string };
/** Funkwerte aus dem Formular (leer = Standard der Bibliothek). */
function radioForm(r: RadioBody, block: string) {
  const o: Omit<NonNullable<store.Blocks['lora']>, 'key'> = {};
  for (const k of ['frequency', 'bandwidth', 'spreading_factor', 'sync_word', 'tcxo', 'power'] as const) {
    const v = r[k];
    if (v === undefined || v === null || String(v).trim() === '') continue;
    const x = Number(String(v).trim().replace(',', '.'));
    if (!Number.isFinite(x)) throw new UserError(tr('{block}: {k} must be a number', { block, k }));
    o[k] = x;
  }
  if (r.coding_rate) o.coding_rate = String(r.coding_rate);
  return o;
}
app.put<{
  Params: { name: string };
  Body: { enabled: boolean; version?: string; network?: { type: 'wifi' | 'ethernet'; chip?: string; cs?: number; ssid?: SecretRef; password?: SecretRef; restart_s?: number; tx_power?: number | null; fallback_s?: number | null; hotspot?: { after_min?: number | string; password?: SecretRef } | null; improv?: boolean } | null; ota?: boolean | Record<string, number>; status?: boolean; logs?: boolean | { level?: string }; ha?: boolean | { device_id?: string; prefix?: string }; time?: boolean | { tz?: string; ntp?: string[]; lat?: number | string | null; lon?: number | string | null; ha?: boolean } | null; persist?: { interval_s?: number | string } | null; lora?: LoraBody | null; lora_gateway?: LoraGwBody | null; sleep?: SleepBody | null; ha_values?: Record<string, string | { entity: string; attribute?: string }> | null };
}>('/api/devices/:name/blocks', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const b = req.body;
  if (!b.enabled) {
    await store.patchDevice(req.params.name, (doc) => void doc.deleteIn(['sketchyard']));
    return { ok: true };
  }
  if (!blocksSupported(def.board.fqbn)) throw new UserError(tr('Blocks exist for RP2040/RP2350 (arduino-pico), ESP32 and ESP8266'));
  const cur = def.sketchyard ?? (await defaultBlocks(def));
  const secrets = await store.loadSecrets();
  const ref = (r: SecretRef, what: string) => {
    if (!r?.secret) return undefined;
    if (!(r.secret in secrets)) throw new UserError(`${what}: ${tr('“{name}” does not exist in secrets.yaml', { name: r.secret })}`);
    return new store.Secret(r.secret);
  };
  const next: store.Blocks = { version: b.version ?? cur.version ?? (await bundledVersion()) };
  // automatisch anzulegende Secrets: erst prüfen (mit Platzhalter), am Ende schreiben – ein abgelehntes Speichern legt nichts an
  const pendingGen: string[] = [];
  const n = b.network === undefined ? cur.network : b.network;
  if (n) {
    next.network =
      n.type === 'wifi'
        ? { type: 'wifi', ...(b.network ? { ssid: ref(b.network.ssid as SecretRef, tr('WiFi name')), password: ref(b.network.password as SecretRef, tr('WiFi password')) } : { ssid: n.ssid, password: n.password }) }
        : n.chip === 'lan8720'
          ? // 0.23: WLAN als Rückfall (nur ESP32/LAN8720), aktiv nur mit WLAN-Namen
            { type: 'ethernet', chip: 'lan8720', ...(b.network ? { ssid: ref(b.network.ssid as SecretRef, tr('WiFi name')), password: ref(b.network.password as SecretRef, tr('WiFi password')) } : { ssid: n.ssid, password: n.password }) }
          : { type: 'ethernet', chip: (n.chip as 'w5500') ?? 'w5500', cs: n.cs ?? 17 };
    if (next.network.type === 'ethernet') {
      if (!next.network.ssid) delete next.network.ssid, delete next.network.password;
      else if (!next.network.password) delete next.network.password;
      const fs = b.network ? b.network.fallback_s : n.fallback_s;
      if (next.network.ssid && fs !== undefined && fs !== null) {
        const s = Number(fs);
        if (!Number.isInteger(s) || s < 5 || s > 600) throw new UserError(tr('WiFi fallback after 5 to 600 s without LAN'));
        next.network.fallback_s = s;
      }
    }
    if (n.restart_s !== undefined && n.restart_s !== null) next.network.restart_s = Number(n.restart_s);
    if (next.network.type === 'wifi') {
      // Sendeleistung: aus dem Formular (null = Standard), sonst bisheriger Wert
      const tx = b.network ? b.network.tx_power : n.tx_power;
      if (tx !== undefined && tx !== null) {
        const p = Number(tx);
        if (!Number.isFinite(p) || p < 2 || p > 20.5) throw new UserError(tr('Transmit power in dBm between 2 and 20.5'));
        next.network.tx_power = p;
      }
      // Hotspot (WLAN-Notfall): aus dem Formular (null = aus), sonst bisheriger Wert
      const hs = b.network ? b.network.hotspot : n.hotspot;
      if (hs) {
        const after = Number(hs.after_min ?? 3);
        if (!Number.isFinite(after) || after < 1 || after > 60) throw new UserError(tr('Hotspot after 1 to 60 minutes without WiFi'));
        const pw = b.network ? ref(hs.password as SecretRef, tr('Hotspot password')) : (hs.password as store.Secret | undefined);
        if (!pw) throw new UserError(tr('The hotspot needs a password from secrets.yaml (e.g. ap_password, at least 8 characters)'));
        const len = String(secrets[pw.name] ?? '').length;
        if (len < 8 || len > 63) throw new UserError(tr('Hotspot password “{name}” must have 8 to 63 characters', { name: pw.name }));
        next.network.hotspot = { after_min: after, password: pw };
      }
      if (b.network ? b.network.improv : n.improv) next.network.improv = true;
      if (!next.network.ssid) delete next.network.ssid;
      if (!next.network.password) delete next.network.password;
    } else await ethernetDefines({ ...def, sketchyard: next }); // gleiche Prüfung wie beim Bauen: Chip passt zum Board
  }
  const pick = <K extends 'ota' | 'status' | 'logs' | 'ha'>(k: K) => (b[k] === undefined ? cur[k] : b[k]);
  const ota = pick('ota');
  if (ota) next.ota = ota as store.Blocks['ota'];
  if (pick('status')) next.status = true;
  if (cur.mqtt) next.mqtt = cur.mqtt; // 1.0: eigener MQTT-Zugang wird nur über /mqtt-mode geändert
  const logs = pick('logs');
  if (logs) next.logs = logs as store.Blocks['logs'];
  const ha = pick('ha');
  if (ha) {
    if (typeof ha === 'object' && ha.device_id && !/^[A-Za-z0-9_-]+$/.test(ha.device_id)) throw new UserError(tr('HA device ID: only letters, digits, _ and -'));
    next.ha = typeof ha === 'object' && (ha.device_id || ha.prefix) ? { ...(ha.device_id ? { device_id: ha.device_id } : {}), ...(ha.prefix ? { prefix: ha.prefix } : {}) } : true;
  }
  const time = b.time === undefined ? cur.time : b.time;
  if (time) {
    const t = typeof time === 'object' ? time : {};
    if (t.tz) posixTz(t.tz);  // unbekannte Zone → Fehler beim Speichern, nicht erst beim Bauen
    const ntp = (t.ntp ?? []).map((s) => String(s).trim()).filter(Boolean);
    const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
    const lat = num(t.lat);
    const lon = num(t.lon);
    if ((lat === undefined) !== (lon === undefined)) throw new UserError(tr('Sun times: give latitude AND longitude (or leave both empty)'));
    if (lat !== undefined && (!(lat >= -90 && lat <= 90) || !(lon! >= -180 && lon! <= 180))) throw new UserError(tr('Invalid coordinates (latitude −90…90, longitude −180…180)'));
    const o: Exclude<store.Blocks['time'], boolean | undefined> = {
      ...(t.tz ? { tz: t.tz } : {}),
      ...(ntp.length ? { ntp } : {}),
      ...(lat !== undefined ? { lat, lon } : {}),
      ...(t.ha === false ? { ha: false } : {}),
    };
    next.time = Object.keys(o).length ? o : true;
  }
  // Persist-Variablen: Speicherintervall aus dem Formular (null = Standard 60 s), sonst bisheriger Wert
  const ps = b.persist === undefined ? cur.persist : b.persist;
  if (ps?.interval_s !== undefined && ps.interval_s !== null && ps.interval_s !== '') {
    const s = persistInterval(ps.interval_s);
    if (s !== 60) next.persist = { interval_s: s };
  }
  // Baustein lora: aus dem Formular (null = aus), sonst bisheriger Wert. Pins bleiben (nur in der YAML).
  const lo = b.lora === undefined ? cur.lora : b.lora;
  if (lo) {
    if (b.lora && b.lora.network) {
      // A31: abgeleiteter Schlüssel vom Gateway – Funkwerte kommen von dort, nur Leistung/TCXO bleiben hier
      const r = radioForm(b.lora, tr('Block lora'));
      next.lora = { network: String(b.lora.network).trim(), ...(r.tcxo !== undefined ? { tcxo: r.tcxo } : {}), ...(r.power !== undefined ? { power: r.power } : {}), ...loraCmdForm(b.lora), ...(cur.lora?.pins ? { pins: cur.lora.pins } : {}) };
    } else if (b.lora) {
      // ohne gewählten Schlüssel: lora_key_<gerät> – fehlt er, wird er erst nach allen Prüfungen erzeugt (A28); vorhandener bleibt
      if (!(b.lora.key as SecretRef)?.secret) {
        const auto = `lora_key_${objectId(def.name)}`;
        if (!(auto in secrets)) {
          pendingGen.push(auto);
          secrets[auto] = '(generated)';
        }
        b.lora.key = { secret: auto };
      }
      const key = ref(b.lora.key as SecretRef, tr('LoRa key'));
      if (!key) throw new UserError(tr('Block lora: choose the key (secret with 32 hex digits, one per device)'));
      next.lora = { key, ...radioForm(b.lora, tr('Block lora')), ...loraCmdForm(b.lora), ...(cur.lora?.pins ? { pins: cur.lora.pins } : {}) };
    } else next.lora = cur.lora;
    if (next.network) throw new UserError(tr('Block lora replaces the block network – switch network off'));
    // A31: Netzgeräte bekommen immer sketchyard_<name> (das Gateway erzwingt es) – abweichende Kennung fällt weg
    if (next.lora?.network && typeof next.ha === 'object' && next.ha.device_id) {
      const { device_id: _drop, ...rest } = next.ha;
      next.ha = Object.keys(rest).length ? rest : true;
    }
  }
  // Baustein lora_gateway: aus dem Formular (null = aus), sonst bisheriger Wert. Pins bleiben (nur in der YAML).
  const gw = b.lora_gateway === undefined ? cur.lora_gateway : b.lora_gateway;
  if (gw) {
    if (b.lora_gateway) {
      const devices = (b.lora_gateway.devices ?? []).map((d) => {
        const name = String(d?.name ?? '').trim();
        if (!name) throw new UserError(tr('Block lora_gateway: each radio device needs a name'));
        const key = ref(d.key as SecretRef, tr('LoRa key'));
        return key ? { name, key } : { name };
      });
      // A31: Hauptschlüssel – true = lora_net_<gateway> nehmen (fehlt er, wird er erst nach allen Prüfungen erzeugt), sonst gewähltes Secret
      let netKey: unknown;
      if (b.lora_gateway.net_key === true || (b.lora_gateway.net_key && !(b.lora_gateway.net_key as { secret?: string }).secret)) {
        const auto = `lora_net_${objectId(def.name)}`;
        if (!(auto in secrets)) {
          pendingGen.push(auto);
          secrets[auto] = '(generated)';
        }
        netKey = ref({ secret: auto }, tr('LoRa network key'));
      } else if (b.lora_gateway.net_key) netKey = ref(b.lora_gateway.net_key as SecretRef, tr('LoRa network key'));
      // A33: Netz-ID ohne Hauptschlüssel einmal würfeln und behalten (offen gespeichert, kein Geheimnis)
      const keep = cur.lora_gateway?.net_id;
      const netId = Number.isInteger(keep) && keep! >= 1 && keep! <= 0xffff ? keep : netKey ? undefined : await loraFreshNetId(def.name);
      next.lora_gateway = { ...radioForm(b.lora_gateway, tr('Block lora_gateway')), ...intForm(tr('Block lora_gateway'), 'cmd_valid_min', b.lora_gateway.cmd_valid_min, 10080), ...(cur.lora_gateway?.pins ? { pins: cur.lora_gateway.pins } : {}), ...(netKey ? { net_key: netKey } : {}), ...(netId ? { net_id: netId } : {}), devices, ...(b.lora_gateway.clear_blocks ? { clear_blocks: true } : {}) };
    } else next.lora_gateway = cur.lora_gateway;
  }
  // gleiche Prüfung wie beim Bauen: Band, Leistung, Schlüssel (Format), Bibliotheksversion, Geräteliste
  const pendingVals = Object.fromEntries(pendingGen.map((k) => [k, randomSecret('lora')]));
  if (next.lora) await loraDefines({ ...def, sketchyard: next }, pendingVals);
  if (next.lora_gateway) await loraGatewayDefines({ ...def, sketchyard: next }, pendingVals);
  // Baustein sleep: aus dem Formular (null = aus), sonst bisheriger Wert; Standardwerte fallen weg
  const sl = b.sleep === undefined ? cur.sleep : b.sleep;
  if (sl) {
    const s = (typeof sl === 'object' ? sl : {}) as SleepBody;
    const num = (v: unknown) => (v === undefined || v === null || String(v).trim() === '' ? undefined : Number(String(v).trim()));
    const o: Exclude<store.Blocks['sleep'], boolean | undefined> = {};
    const sec = num(s.seconds);
    if (sec !== undefined && sec !== 300) o.seconds = sec;
    const aw = num(s.awake_s);
    if (aw !== undefined && aw !== 30) o.awake_s = aw;
    const pin = num(s.wake_pin);
    if (pin !== undefined) {
      o.wake_pin = pin;
      if (s.wake_level === 'high') o.wake_level = 'high';
    }
    next.sleep = Object.keys(o).length ? o : true;
    await sleepDefines({ ...def, sketchyard: next }, await pk.boardChip(def).catch(() => undefined));
  }
  // Werte aus HA (A24): aus dem Formular (null/leer = aus), sonst bisheriger Wert
  const hv = b.ha_values === undefined ? cur.ha_values : b.ha_values;
  if (hv && Object.keys(hv).length) {
    next.ha_values = Object.fromEntries(
      Object.entries(hv).map(([k, v]) => {
        const s = normSpec(String(k).trim(), v);
        return [String(k).trim(), s.attribute ? s : s.entity];
      }),
    );
    await haValuesCheck({ ...def, sketchyard: next });
  }
  // alle Prüfungen bestanden: jetzt erst die automatischen Secrets anlegen (vorhandene bleiben)
  for (const k of pendingGen) await ensureSecret(k, 'lora');
  await store.patchDevice(req.params.name, (doc) => doc.setIn(['sketchyard'], doc.createNode(next)));
  void publishAll();
  return { ok: true };
});

// A31: LoRa-Netz eines Gateways – Mitglieder (Liste/abgeleitet, Funk-ID) und gemeldete Sperrliste; nie Schlüssel
async function loraGateway(name: string) {
  const def = await store.loadDevice(name);
  if (!def.sketchyard?.lora_gateway) throw new UserError(tr('“{name}” is not a LoRa gateway (block lora_gateway)', { name: def.name }));
  return def;
}
app.get<{ Params: { name: string } }>('/api/devices/:name/lora/net', async (req) => {
  const def = await loraGateway(req.params.name);
  // A33: devId2 (Protokoll 2) zusätzlich, wenn das Gateway es kann und die Netz-ID feststeht
  const members = loraNetMembers(def, await store.listDevices(), await loraGatewayNetIdKnown(def)).map((m) => ({ name: m.name, kind: m.kind, devId: devIdHex(m.devId), ...(m.devId2 !== undefined ? { devId2: devIdHex(m.devId2) } : {}) }));
  return { netKey: !!def.sketchyard!.lora_gateway!.net_key, members, ...loraBlockState(def.name) };
});
app.post<{ Params: { name: string }; Body: { devId: string } }>('/api/devices/:name/lora/block', async (req) => {
  const def = await loraGateway(req.params.name);
  await loraBlock(def.name, String(req.body?.devId ?? ''));
  return { ok: true };
});
app.post<{ Params: { name: string }; Body: { devId: string } }>('/api/devices/:name/lora/unblock', async (req) => {
  const def = await loraGateway(req.params.name);
  const nk = def.sketchyard!.lora_gateway!.net_key;
  if (!(nk instanceof store.Secret)) throw new UserError(tr('Unblocking needs the network key of the gateway (derived keys switched on)'));
  const master = String((await store.loadSecrets())[nk.name] ?? '');
  if (!/^[0-9a-fA-F]{32}$/.test(master)) throw new UserError(tr('network key: the key must have exactly 32 hex digits (16 bytes)'));
  await loraUnblock(def.name, String(req.body?.devId ?? ''), master);
  return { ok: true };
});
// A31: gelerntes Gerät vergessen – nur mit Netzschlüssel (ohne gibt es keine Lernplätze), nie ein Listen-Gerät
app.post<{ Params: { name: string }; Body: { devId: string } }>('/api/devices/:name/lora/forget', async (req) => {
  const def = await loraGateway(req.params.name);
  if (!def.sketchyard!.lora_gateway!.net_key) throw new UserError(tr('Without network key the gateway learns no devices – there is nothing to forget'));
  const devId = String(req.body?.devId ?? '');
  const listed = loraNetMembers(def, await store.listDevices(), await loraGatewayNetIdKnown(def)).find((m) => m.kind === 'list' && (devIdHex(m.devId) === devId || (m.devId2 !== undefined && devIdHex(m.devId2) === devId)));
  if (listed) throw new UserError(tr('“{name}” is in the device list of the gateway – devices from the list cannot be forgotten (remove it from the list and build the gateway again)', { name: listed.name }));
  await loraForget(def.name, devId);
  return { ok: true };
});

/** Checkliste „WLAN fehlt“: Name + Passwort als Secrets ablegen und im Baustein network eintragen (nur WLAN). */
app.put<{ Params: { name: string }; Body: { ssid?: string; password?: string } }>('/api/devices/:name/wifi', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const ssid = String(req.body?.ssid ?? '').trim();
  if (!ssid) throw new UserError(tr('Enter the WiFi name'));
  if (def.sketchyard?.network?.type !== 'wifi') throw new UserError(tr('The device has no WiFi network block'));
  const w = await wifiSecrets(def.name, { ssid, password: req.body?.password || undefined });
  await store.patchDevice(req.params.name, (doc) => {
    doc.setIn(['sketchyard', 'network', 'ssid'], doc.createNode(w.ssid));
    if (w.password) doc.setIn(['sketchyard', 'network', 'password'], doc.createNode(w.password));
  });
  void publishAll();
  return { ok: true };
});

// WLAN des Geräts (0.25.1): Standard oder eigenes. Eigenes → Secrets <gerät>_wifi_ssid/_password;
// leere Felder lassen Vorhandenes unverändert. Antwort nur mit Secret-Namen.
app.put<{ Params: { name: string }; Body: { mode?: 'default' | 'own'; ssid?: string; password?: string } }>('/api/devices/:name/wifi-mode', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const n = def.sketchyard?.network;
  if (!n || (n.type !== 'wifi' && !n.ssid)) throw new UserError(tr('The device has no WiFi network block'));
  const secrets = await store.loadSecrets();
  let names: { ssid: string; password?: string };
  if (req.body?.mode === 'default') {
    if (!('wifi_ssid' in secrets)) throw new UserError(tr('No default WiFi yet – enter it under Settings → Default credentials'));
    names = { ssid: 'wifi_ssid', ...('wifi_password' in secrets ? { password: 'wifi_password' } : {}) };
  } else {
    const { wifi_ssid: sKey, wifi_password: pKey } = await deviceSecretKeys(def.name, ['wifi_ssid', 'wifi_password'] as const);
    const ssid = String(req.body?.ssid ?? '').trim();
    if (ssid.length > 32) throw new UserError(tr('WiFi name: at most 32 characters'));
    if (ssid) await store.setSecret(sKey, ssid, `WLAN-Name ${def.name}`);
    else if (!(sKey in secrets)) throw new UserError(tr('Enter the WiFi name'));
    if (req.body?.password) await store.setSecret(pKey, String(req.body.password), `WLAN-Passwort ${def.name}`);
    names = { ssid: sKey, ...(req.body?.password || pKey in secrets ? { password: pKey } : {}) };
  }
  await store.patchDevice(req.params.name, (doc) => {
    doc.setIn(['sketchyard', 'network', 'ssid'], doc.createNode(new store.Secret(names.ssid)));
    if (names.password) doc.setIn(['sketchyard', 'network', 'password'], doc.createNode(new store.Secret(names.password)));
    else doc.deleteIn(['sketchyard', 'network', 'password']);
  });
  void publishAll();
  return { ok: true, ...names };
});

// MQTT des Geräts (1.0): Standard („MQTT für Geräte“) oder eigener Zugang. Passwort → Secret
// <gerät>_mqtt_password; leeres Passwort lässt Vorhandenes unverändert. Antwort nur mit Secret-Namen.
app.put<{ Params: { name: string }; Body: { mode?: 'default' | 'own'; host?: string; port?: number | string | null; user?: string; password?: string } }>('/api/devices/:name/mqtt-mode', async (req) => {
  const def = await store.loadDevice(req.params.name);
  if (!def.sketchyard) throw new UserError(tr('The device has no blocks'));
  if (req.body?.mode === 'default') {
    await store.patchDevice(req.params.name, (doc) => void doc.deleteIn(['sketchyard', 'mqtt']));
    void publishAll();
    return { ok: true };
  }
  const host = String(req.body?.host ?? '').trim();
  if (!host || !/^[A-Za-z0-9.:_-]+$/.test(host)) throw new UserError(tr('Enter the MQTT broker (IP or name)'));
  const rawPort = req.body?.port;
  const port = rawPort === undefined || rawPort === null || String(rawPort).trim() === '' ? undefined : Number(String(rawPort).trim());
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new UserError(tr('sketchyard.mqtt.port: whole number 1 to 65535'));
  const user = String(req.body?.user ?? '').trim();
  if (/[\x00-\x1f\x7f]/.test(user)) throw new UserError(tr('sketchyard.mqtt.user: text or !secret'));
  const { mqtt_password: pKey } = await deviceSecretKeys(def.name, ['mqtt_password'] as const);
  if (req.body?.password) await store.setSecret(pKey, String(req.body.password), `MQTT-Passwort ${def.name}`);
  const pwName = mqttPasswordName(def, !!req.body?.password, pKey);
  const prevUser = def.sketchyard.mqtt?.user;
  const mq: NonNullable<store.Blocks['mqtt']> = {
    host,
    ...(port !== undefined && port !== 1883 ? { port } : {}),
    ...(user ? { user } : prevUser instanceof store.Secret ? { user: prevUser } : {}),
    ...(pwName ? { password: new store.Secret(pwName) } : {}),
  };
  await store.patchDevice(req.params.name, (doc) => doc.setIn(['sketchyard', 'mqtt'], doc.createNode(mq)));
  void publishAll();
  return { ok: true, ...(pwName ? { password: pwName } : {}) };
});

/** Baustein time: Zeitzonen-Liste, Zeitzone der App, Standort aus HA (nur in der HA-App). */
app.get('/api/time-info', async () => {
  const [loc, tz] = await Promise.all([haLocation(), haTimeZone()]);
  const ha: { lat: number; lon: number; tz?: string } | null = loc ? { ...loc, ...(tz ? { tz } : {}) } : null;
  return { tz: tz ?? appTimeZone(), zones: timeZones(), ha };
});

/** Parameter (defines) als Formular: Wert ist Text/Zahl/bool oder { secret: name }. */
app.put<{ Params: { name: string }; Body: { defines: { key: string; value?: string | number | boolean; secret?: string }[] } }>('/api/devices/:name/defines', async (req) => {
  const list = req.body.defines ?? [];
  const seen = new Set<string>();
  const secrets = await store.loadSecrets();
  for (const d of list) {
    if (!/^[A-Za-z_]\w*$/.test(d.key)) throw new UserError(tr('Invalid name “{name}” (letters, digits, _)', { name: d.key }));
    if (seen.has(d.key)) throw new UserError(tr('“{name}” twice', { name: d.key }));
    seen.add(d.key);
    if (d.secret !== undefined && !(d.secret in secrets)) throw new UserError(tr('“{name}” does not exist in secrets.yaml', { name: d.secret }));
  }
  await store.patchDevice(req.params.name, (doc) => {
    if (!list.length) doc.deleteIn(['defines']);
    else
      doc.setIn(
        ['defines'],
        doc.createNode(Object.fromEntries(list.map((d) => [d.key, d.secret !== undefined ? new store.Secret(d.secret) : d.value ?? '']))),
      );
  });
  return { ok: true };
});

/** Pin-Tabelle mit den Pins des Boards und der Prüfung (Fehler/Hinweise je Zeile). */
app.get<{ Params: { name: string } }>('/api/devices/:name/io', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const { chip, board } = await devicePins(def);
  // libVersion: Geräte-Bibliothek dieses Geräts (Analog in mV erst ab ANALOG_MV_MIN_LIB)
  const libVersion = def.sketchyard ? String(def.sketchyard.version ?? (await bundledVersion())) : null;
  return { items: def.io ?? [], chip, board, issues: await ioIssues(def), ha: !!def.sketchyard?.ha, withLib: blocksSupported(def.board.fqbn), blocks: hasBlocks(def), libVersion, lora: !!def.sketchyard?.lora };
});

/** Schaltplan aus der Pin-Tabelle (A35): eine HTML-Seite ohne externe Quellen, nur lesend. Öffnet in einem
 *  neuen Tab – der schickt kein x-sy-lang, darum ?lang=de|en (sonst Accept-Language). Lädt keinen Core. */
app.get<{ Params: { name: string }; Querystring: { lang?: string } }>('/api/devices/:name/wiring', async (req, reply) => {
  const q = req.query?.lang;
  let code = 200;
  const page = async () => {
    const def = await store.loadDevice(req.params.name).catch(() => null);
    if (!def) {
      code = 404; // unbekannt oder defekt: HTML statt rohem JSON, ohne Pfade/Details
      return wiringMissingPage(req.params.name);
    }
    const items = def.io ?? [];
    const variant = def.board.fqbn.split(':')[2] ?? '';
    if (!(await pk.hasCoreDefs(def.board.core).catch(() => false)))
      return wiringPage({ device: def.name, items, chip: '', variant, board: null, errors: [{ row: -1, level: 'error', code: 'core', text: tr('Core {core} is not loaded yet – load it first via the board selection', { core: def.board.core }) }] });
    const ctx = await ioContext(def);
    const errors = checkIo(items, ctx).filter((i) => i.level === 'error');
    return wiringPage({ device: def.name, items, chip: ctx.chip, variant, board: ctx.board, errors });
  };
  const html = q === 'de' || q === 'en' ? await withLang(q, page) : await page();
  return reply.code(code).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
});

app.put<{ Params: { name: string }; Body: { io: IoItem[] } }>('/api/devices/:name/io', async (req) => {
  const list = req.body?.io ?? [];
  // leere Felder nicht in die Datei schreiben
  const clean = list.map((it) => Object.fromEntries(Object.entries(it).filter(([, v]) => v !== undefined && v !== null && v !== ''))) as unknown as IoItem[];
  // Sensoren: ihre Bibliotheken in fester Version ins Gerät eintragen (stehen dann unter Bibliotheken)
  const before = await store.loadDevice(req.params.name);
  const addLibs = missingIoLibs(before, clean);
  // Sensorzeile entfernt: ihre (von der Tabelle eingetragenen) Bibliotheken wieder austragen
  const dropLibs = await unusedIoLibs(before, before.io ?? [], clean);
  const def = await store.patchDevice(req.params.name, (doc) => {
    if (!clean.length) doc.deleteIn(['io']);
    else doc.setIn(['io'], doc.createNode(clean, { flow: false }));
    if (addLibs.length || dropLibs.length) doc.setIn(['libraries'], doc.createNode([...(before.libraries ?? []).filter((l) => !(typeof l === 'string' && dropLibs.includes(l))), ...addLibs]));
  });
  void publishAll();
  return { ok: true, issues: await ioIssues(def), addedLibs: addLibs, removedLibs: dropLibs };
});

// withProject=true (explizit, kein stilles Kaskadieren): Projekt mit löschen, außer ein anderes Gerät nutzt es noch.
// Löschen ohne Namen-Eintippen (0.24, User): Dialog Abbrechen/Löschen reicht, auch bei geschützten Geräten.
app.delete<{ Params: { name: string }; Body: { withProject?: boolean } }>('/api/devices/:name', async (req) => {
  const def = await store.loadDevice(req.params.name).catch(() => null);
  if (req.body?.withProject !== true) {
    await store.deleteDevice(req.params.name);
    void publishAll();
    return { ok: true };
  }
  const r = await store.deleteDeviceAndProject(req.params.name, def?.project);
  void publishAll();
  if (r.projectDeleted) console.log(`Delete ${req.params.name}: project ${r.projectDeleted} removed (${r.files!.length} files): ${r.files!.join(', ')}`);
  return { ok: true, ...r };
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

app.get<{ Params: { name: string } }>('/api/devices/:name/libraries/updates', async (req) => libs.checkUpdates(await store.loadDevice(req.params.name)));

app.delete<{ Params: { name: string; idx: string } }>('/api/devices/:name/libraries/:idx', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const list = (def.libraries ?? []).slice();
  list.splice(Number(req.params.idx), 1);
  await store.patchDevice(req.params.name, (doc) => doc.setIn(['libraries'], doc.createNode(list)));
  return { ok: true };
});

// ---------- M7: Core-Version pro Gerät umstellen (Probebau, Rückweg) ----------

app.get<{ Params: { name: string } }>('/api/devices/:name/core', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const st = (await store.getState())[req.params.name] ?? {};
  const prev = st.prevCore && st.prevCore !== def.board.core && (await pk.installedCoreDirs(st.prevCore)).length ? st.prevCore : undefined;
  return { core: def.board.core, versions: await pk.coreChoices(def.board.core, def), prev, prevKnownBad: prev ? pk.knownBadFor(prev, def) : undefined };
});
app.post<{ Params: { name: string }; Body: { version: string; confirm?: boolean } }>('/api/devices/:name/core', async (req) => {
  const name = req.params.name;
  const def = await store.loadDevice(name);
  const old = def.board.core;
  const { packager, arch } = pk.parseCore(old);
  const target = `${packager}:${arch}@${String(req.body?.version ?? '').trim()}`;
  pk.parseCore(target);
  if (target === old) throw new UserError(tr('{core} is already in use', { core: old }));
  await pk.findPlatform(target);
  const bad = pk.knownBadFor(target, def);
  if (bad && !req.body.confirm) throw new UserError(tr('{core} is known to be problematic: {why}', { core: target, why: bad }));
  if (jobs.jobs.some((j) => j.device === name && (j.state === 'running' || j.state === 'queued'))) throw new UserError(tr('A job for this device is still running'));
  const job = startBuild(name, {
    core: target,
    title: `Core ${name}: ${old.split('@')[1]} → ${target.split('@')[1]}`,
    accept: async () => {
      await store.patchDevice(name, (doc) => doc.setIn(['board', 'core'], target));
      await store.updateState(name, (s) => (s.prevCore = old));
    },
  });
  return { job: job.id };
});

// ---------- M7: Alle aktualisieren (erst alle bauen, dann nacheinander per OTA) ----------

app.get('/api/update-all', async () => ({ devices: await bulk.bulkCandidates(), running: bulk.bulkActive()?.id }));
app.post<{ Body: { devices: string[]; firstAlone?: boolean; first?: string; lib?: boolean } }>('/api/update-all', async (req) => {
  const names = await bulk.checkSelection(req.body?.devices);
  return { job: bulk.startUpdateAll(names, req.body?.firstAlone !== false, typeof req.body?.first === 'string' ? req.body.first : undefined, req.body?.lib === true).id };
});
app.post('/api/update-all/cancel', async () => ({ ok: bulk.cancelUpdateAll() }));

// lib: true = mit der mitgelieferten Geräte-Bibliothek bauen und sie bei Erfolg für das Gerät festlegen
app.post<{ Params: { name: string }; Body: { lib?: boolean } | undefined }>('/api/devices/:name/build', async (req) => {
  await store.loadDevice(req.params.name);
  return { job: (req.body?.lib === true ? await startLibBuild(req.params.name) : startBuild(req.params.name)).id };
});

app.post<{ Params: { name: string }; Body: { firmware?: string; confirm?: string; expectHost?: string; oldPassword?: string; esphome?: boolean } }>('/api/devices/:name/flash', async (req) => {
  // expectHost: die gemeldete IP, die der Mensch in der Rückfrage bestätigt hat (nur wenn ota.host leer)
  const eh = req.body?.expectHost;
  // 0.26.1: bisheriges OTA-Passwort (nur Anmeldung, nur im Passwortspeicher von otaauth.ts, nie geloggt); leer = ignoriert
  const op = req.body?.oldPassword;
  const oldPassword = typeof op === 'string' && op.length > 0 && op.length <= 256 ? op : undefined;
  if (oldPassword) store.addRedaction(oldPassword);
  const auth = { source: 'ui' as const, confirm: req.body?.confirm, expectHost: typeof eh === 'string' && eh.length <= 64 ? eh : undefined, oldPassword, esphome: req.body?.esphome === true };
  await assertFlashAllowed(req.params.name, auth);
  return { job: startFlash(req.params.name, req.body?.firmware, auth).id };
});

app.post<{ Params: { name: string }; Body: { port: string; firmware?: string; confirm?: string } }>('/api/devices/:name/usb-flash', async (req) => {
  if (!req.body?.port) throw new UserError(tr('Port missing'));
  const auth = { source: 'ui' as const, confirm: req.body?.confirm };
  await assertFlashAllowed(req.params.name, auth);
  return { job: startUsbFlash(req.params.name, req.body.port, req.body.firmware, auth).id };
});

app.get('/api/serial-ports', async () => listSerialPorts());
// A34: Erweiterungsboard (sy-ext) – vorgebaute Firmware flashen oder herunterladen
app.get('/api/ext-firmware', async () => {
  const m = extManifest();
  return { version: m.firmware, boards: Object.values(EXT_BOARDS).map((p) => ({ id: p.id, title: p.title, file: p.hex })) };
});
app.get<{ Params: { file: string } }>('/api/ext-firmware/:file', async (req, reply) => {
  const p = Object.values(EXT_BOARDS).find((b) => b.hex === req.params.file);
  if (!p) throw new UserError(tr('Unknown extension board {board}', { board: req.params.file }));
  const img = await extImage(p);
  reply.header('content-type', 'application/octet-stream').header('content-disposition', `attachment; filename="sy-ext-${img.version}-${p.hex.replace(/^sy-ext-/, '')}"`);
  return reply.send(await fs.promises.readFile(img.path));
});
registerExtFlash(app, { inHa: IN_HA });

// ---------- USB-Flash im Browser (Web Serial) ----------
app.get<{ Params: { name: string }; Querystring: { firmware?: string } }>('/api/devices/:name/webflash', async (req) => planWebFlash(req.params.name, req.query.firmware));
app.post<{ Params: { name: string }; Body: { firmware?: string; confirm?: string } }>('/api/devices/:name/webflash', async (req) =>
  startWebFlash(req.params.name, req.body?.firmware, { source: 'ui', confirm: req.body?.confirm }),
);
app.post<{ Params: { id: string }; Body: { log?: string[]; progress?: { done: number; total: number; text?: string }; done?: { ok: boolean; error?: string } } }>(
  '/api/jobs/:id/webflash',
  async (req) => reportWebFlash(req.params.id, req.body ?? {}),
);

// ---------- Live: Meldungen und Befehle (Baustein status/logs) ----------

app.get<{ Params: { name: string }; Querystring: { n?: string } }>('/api/devices/:name/logs', async (req) => getLogs(store.checkDeviceName(req.params.name), Math.min(500, Number(req.query.n) || 300)));
app.delete<{ Params: { name: string } }>('/api/devices/:name/logs', async (req) => {
  await clearLogs(store.checkDeviceName(req.params.name));
  return { ok: true };
});
app.post<{ Params: { name: string }; Body: { cmd: 'restart' | 'normal' | 'safe' | 'state' | 'wifi_forget'; confirm?: string } }>('/api/devices/:name/command', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const cmd = req.body.cmd;
  if (!['restart', 'normal', 'safe', 'state', 'wifi_forget'].includes(cmd)) throw new UserError(tr('Unknown command'));
  if (!def.sketchyard?.status) throw new UserError(tr('Commands need the block status'));
  // Neustart setzt auch Ausgänge neu → bei geschützten Geräten wie beim Flashen den Namen verlangen
  if (cmd !== 'state' && def.protected && (req.body.confirm ?? '').trim() !== def.name) throw new UserError(tr('“{name}” is protected – type the device name to restart it', { name: def.name }));
  await sendDeviceCommand(def.name, cmd);
  return { ok: true };
});

// ---------- 0.23: verwaiste HA-Einträge (Vorschau, dann entfernen) ----------
app.get<{ Params: { name: string } }>('/api/devices/:name/ha-orphans', async (req) => {
  const def = await store.loadDevice(req.params.name);
  return haOrphans(def.name);
});
app.get<{ Params: { name: string }; Querystring: { base?: string } }>('/api/devices/:name/legacy-topics', async (req) => {
  const def = await store.loadDevice(req.params.name);
  return { topics: await legacyTopics(def.name, req.query.base) };
});
app.post<{ Params: { name: string }; Body: { base?: string; topics?: string[]; confirm?: string } }>('/api/devices/:name/legacy-topics', async (req) => {
  const def = await store.loadDevice(req.params.name);
  if (def.protected && (req.body?.confirm ?? '').trim() !== def.name) throw new UserError(tr('Protected device: type the device name to remove its old topics'));
  const only = Array.isArray(req.body?.topics) ? req.body.topics.filter((x): x is string => typeof x === 'string') : undefined;
  return { removed: await removeLegacyTopics(def.name, req.body?.base, only) };
});
app.post<{ Params: { name: string }; Body: { topics?: string[]; confirm?: string } }>('/api/devices/:name/ha-orphans', async (req) => {
  const def = await store.loadDevice(req.params.name);
  if (def.protected && (req.body?.confirm ?? '').trim() !== def.name) throw new UserError(tr('Protected device: type the device name to remove its orphaned entries'));
  const only = Array.isArray(req.body?.topics) ? req.body.topics.map(String) : undefined;
  return { removed: await removeHaOrphans(def.name, only) };
});

// ---------- SY_WATCH: Live-Wertetabelle (0.21) ----------

/** Wer darf schreiben: HA (Ingress nur für Admins), Docker mit Passwort, sonst nur vom selben Rechner; nie die KI-Schnittstelle. */
const watchWriter = (req: FastifyRequest) => watchWriterFor(req, IN_HA, AUTH);

async function watchDevice(name: string) {
  const def = await store.loadDevice(name);
  const why = watchSupport(def);
  if (why) throw new UserError(tr(why));
  return def;
}

app.get<{ Params: { name: string } }>('/api/devices/:name/watch', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const why = watchSupport(def);
  const w = watchWriter(req);
  return { supported: !why, reason: why ? tr(why) : undefined, connected: mqttState.connected, seconds: WATCH_SECONDS, canWrite: !w.why, writeReason: w.why, ...watchView(objectId(def.name)) };
});
/** Anfordern/verlängern (die App ruft das alle ~30 s, solange die Tabelle offen ist); on:false = aus. */
app.post<{ Params: { name: string }; Body: { on?: boolean } }>('/api/devices/:name/watch', async (req) => {
  const def = await watchDevice(req.params.name);
  const id = objectId(def.name);
  const on = req.body?.on !== false;
  await publishWatch(def.name, 'watch/set', on ? { on: WATCH_SECONDS, ...(needsFull(id) ? { full: 1 } : {}) } : { on: 0 });
  if (on) noteRequested(id);
  return { ok: true };
});
app.post<{ Params: { name: string }; Body: { n?: string; v?: number | boolean } }>('/api/devices/:name/watch/write', async (req) => {
  const def = await watchDevice(req.params.name);
  const w = watchWriter(req);
  if (w.why) throw Object.assign(new UserError(w.why), { statusCode: 403 });
  const n = String(req.body?.n ?? '');
  const v = req.body?.v;
  const err = checkWrite(objectId(def.name), n, v);
  if (err) throw new UserError(tr('“{n}” cannot be written ({err})', { n, err }));
  const num = typeof v === 'boolean' ? (v ? 1 : 0) : (v as number);
  console.log(`SY_WATCH ${def.name}: ${n} := ${num} (by ${w.who})`);
  await publishWatch(def.name, 'watch/w', { n, v: num, u: w.who });
  return { ok: true };
});

app.get<{ Params: { name: string } }>('/api/devices/:name/firmware', async (req) => {
  const def = await store.loadDevice(req.params.name);
  const st = (await store.getState())[req.params.name] ?? {};
  const list = await listFirmware(req.params.name);
  const running = runningBytes(list, store.installedOf(st)?.id);
  return list.map((f) => ({ ...f, flashed: store.installedOf(st)?.id === f.id, problems: preFlashChecks(def, f, running) }));
});

app.get<{ Params: { name: string; id: string; file: string }; Querystring: { dl?: string } }>('/api/devices/:name/firmware/:id/:file', async (req, reply) => {
  const dir = safeJoin(firmwareDir(store.checkDeviceName(req.params.name)), req.params.id);
  const f = safeJoin(dir, req.params.file);
  const fw = (await listFirmware(req.params.name)).find((x) => x.id === req.params.id);
  // A31 (N1): nur der Download-Link der Oberfläche (?dl=1) zählt als „ausgeliefert“ – der Browser-Flash holt
  // dieselben Dateien und zählt erst nach erfolgreichem Flashen (historyAfterFlash)
  if (fw && req.query.dl === '1' && (await fs.promises.stat(f).then((s) => s.isFile(), () => false))) await clearBlocksDelivered(req.params.name, fw.id);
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
  // Zuordnung über ota.host (getrimmt) oder, wenn der leer ist, über die IP, die das Gerät per MQTT meldet
  const match = (d: store.DeviceDef, f: { ip?: string; host?: string }) => {
    const h = d.ota?.host?.trim();
    if (h) return h === f.ip || h.replace(/\.$/, '') === f.host?.replace(/\.$/, '');
    const ip = stateHost(d, d.name);
    return !!ip && ip === f.ip;
  };
  return [...found.values()].map((f) => ({ ...f, device: devices.find((d) => match(d!, f))?.name }));
});

// ---------- Projekte ----------

app.get('/api/projects', async () => {
  const devs = (await store.listDevices()).map((d) => d.def).filter((d) => !!d);
  return (await store.listProjects()).map((p) => ({ name: p, devices: devs.filter((d) => d!.project === p).map((d) => d!.name) }));
});
app.post<{ Body: { name: string; template?: ProjectTemplate; example?: string } }>('/api/projects', async (req) => {
  const t = req.body.template;
  const example = req.body.example ? await getExample(req.body.example) : undefined;
  await createProjectFrom(req.body.name, t === 'empty' || t === 'ha-demo' ? t : 'modules', true, example);
  return { ok: true };
});
app.delete<{ Params: { p: string } }>('/api/projects/:p', async (req) => {
  const p = req.params.p;
  const users = (await store.listDevices()).map((d) => d.def).filter((d) => d?.project === p).map((d) => d!.name);
  if (users.length) throw new UserError(tr('Project “{name}” is still used by {list}', { name: p, list: users.join(', ') }));
  await fs.promises.rm(store.projectDir(p), { recursive: true, force: true });
  return { ok: true };
});
// Beispiel-Galerie (Beispiele der Geräte-Bibliothek)
app.get('/api/examples', async () => listExamples());
app.get<{ Params: { id: string }; Querystring: { path: string } }>('/api/examples/:id/file', async (req) => ({ content: await exampleFile(req.params.id, req.query.path ?? '') }));
app.post<{ Params: { p: string }; Body: { name: string } }>('/api/projects/:p/module/preview', async (req) => moduleChange(req.params.p, req.body.name));
app.post<{ Params: { p: string }; Body: { name: string; before: string } }>('/api/projects/:p/module', async (req) => applyModule(req.params.p, req.body.name, req.body.before));
app.post<{ Params: { p: string }; Body: { from: string; to: string } }>('/api/projects/:p/rename', async (req) => {
  await renamePath(req.params.p, req.body.from, req.body.to);
  return { ok: true };
});
app.post<{ Params: { p: string }; Body: { path: string } }>('/api/projects/:p/dir', async (req) => {
  await makeDir(req.params.p, req.body.path);
  return { ok: true };
});
app.post<{ Body: { path: string } }>('/api/projects/import/preview', async (req) => previewImport(cleanPath(req.body.path)));
app.post('/api/projects/import-zip/preview', async (req) => {
  const file = await req.file();
  if (!file) throw new UserError(tr('No file'));
  const upload = await stageZip(await file.toBuffer());
  return { upload, ...(await previewZip(upload)) };
});
app.post<{ Body: ImportOptions & { path?: string; upload?: string } }>('/api/projects/import', async (req) => {
  const { path: p, upload, ...opts } = req.body;
  if (!p && !upload) throw new UserError(tr('Folder or upload missing'));
  const title = upload ? 'Import (ZIP)' : `Import ${path.basename(cleanPath(p!))}`;
  const job = jobs.start('import', title, {}, (ctx) => (upload ? importZip(upload, opts, ctx) : importProject(cleanPath(p!), opts, ctx)));
  const done = await jobs.wait(job);
  if (done.state === 'failed') throw new UserError(done.error ?? tr('Import failed'));
  return done.result;
});
app.get<{ Params: { p: string } }>('/api/projects/:p/files', async (req) => store.projectFiles(req.params.p));
app.get<{ Params: { p: string }; Querystring: { path: string } }>('/api/projects/:p/file', async (req) => ({ content: await store.readProjectFile(req.params.p, req.query.path) }));
app.put<{ Params: { p: string }; Querystring: { path: string }; Body: { content: string } }>('/api/projects/:p/file', async (req) => {
  await store.writeProjectFile(req.params.p, req.query.path, req.body.content);
  return { ok: true };
});
app.delete<{ Params: { p: string }; Querystring: { path: string } }>('/api/projects/:p/file', async (req) => {
  await store.deleteProjectFile(req.params.p, req.query.path);
  return { ok: true };
});
// Verlauf (lokales Git je Projekt)
app.get<{ Params: { p: string } }>('/api/projects/:p/history', async (req) => historyInfo(req.params.p));
app.post<{ Params: { p: string }; Body: { note?: string } }>('/api/projects/:p/history', async (req) => saveState(req.params.p, req.body?.note));
app.get<{ Params: { p: string; oid: string } }>('/api/projects/:p/history/:oid', async (req) => historyChanges(req.params.p, req.params.oid));
app.get<{ Params: { p: string; oid: string }; Querystring: { path: string } }>('/api/projects/:p/history/:oid/file', async (req) => historyFile(req.params.p, req.params.oid, req.query.path ?? ''));
app.post<{ Params: { p: string; oid: string } }>('/api/projects/:p/history/:oid/restore', async (req) => restoreState(req.params.p, req.params.oid));

// ---------- Boards / Cores ----------

app.get('/api/cores', async () => pk.listCores());
app.post('/api/cores/refresh', async () => {
  const job = jobs.start('index', tr('Update package indexes'), { dedupe: true }, async (ctx) => {
    const c = await pk.loadIndexes(true, ctx);
    ctx.log(tr('{n} core versions', { n: c.platforms.length }) + (c.errors.length ? `, ${tr('{n} errors', { n: c.errors.length })}` : ''));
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
// Pins und Board-Bild zu einem Board (Board-Auswahl, Pinout-Seite) – ohne Gerät
app.get<{ Querystring: { core?: string; fqbn?: string; device?: string } }>('/api/pinout', async (req) => {
  const { core, fqbn, device } = req.query;
  if (device) {
    const def = await store.loadDevice(device);
    const { chip, board } = await devicePins(def);
    return { chip, board, title: def.name, items: def.io ?? [], issues: await ioIssues(def), fqbn: def.board.fqbn };
  }
  if (!core || !fqbn) throw new UserError('core and fqbn needed');
  if (!(await pk.hasCoreDefs(core))) return { chip: '', board: null, fqbn };
  const def = { name: '', project: '', board: { core, fqbn, options: {} } } as unknown as store.DeviceDef;
  const { chip, board } = await devicePins(def).catch(() => ({ chip: '', board: null }));
  return { chip, board, fqbn };
});
app.post<{ Params: { core: string } }>('/api/cores/:core/defs', async (req) => {
  const core = req.params.core;
  await pk.findPlatform(core);
  const job = jobs.start('core', tr('Load core {core}', { core }), { dedupe: true }, (ctx) => pk.ensureCoreDefs(core, ctx));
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
  if (!file) throw new UserError(tr('No file'));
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
    if (req.url.startsWith('/api/') || req.url.startsWith('/pkgindex/')) return reply.status(404).send({ error: tr('Not found') });
    return reply.sendFile('index.html');
  });
} else {
  app.get('/', async () => ({ hint: 'UI not built yet: npm run build -w web' }));
}

// ---------- Start ----------

for (const d of [P.projects, P.devices, P.libraries, P.firmware, P.builds, P.indexes]) await ensureDir(d);
jobs.persistTo(path.join(DATA, 'jobs.json'));
// Eigene Module vor dem ersten Zugriff auf Geräte einlesen (abgelehnte stoppen den Start nie)
await scanOwnModules().catch((e: Error) => console.error(`Own modules: ${e.message}`));
await store.cleanBuildTrash(); // vor dem ersten Zugriff: noch kein Löschen im Gang
await app.listen({ port: PORT, host: HOST });
console.log(`Sketchyard ${APP_VERSION} running on http://localhost:${PORT}  (data: ${DATA})`);
// KI-Schnittstelle: Flashen nur nach Klick, immer mit Quelle „mcp“ (geschützte Geräte nie)
await mcp.initMcp(app, {
  checkFlash: (device) => assertFlashAllowed(device, { source: 'mcp' }),
  startFlash: (device, firmware) => startFlash(device, firmware, { source: 'mcp' }).id,
  stageProjectZip: (buf) => stageZip(buf),
  importLibraryZip: (buf) => libs.importZip(buf),
});
setBackgroundLang((await store.getSettings()).deviceLang);

// Im Hintergrund: arduino-cli bereitstellen, Indizes laden, Gerätesuche starten
jobs.start('setup', tr('Start: arduino-cli and package indexes'), { lock: ['cli'], dedupe: true }, async (ctx) => {
  await ensureCli(ctx);
  const c = await pk.loadIndexes(false, ctx);
  ctx.log(tr('{n} core versions known', { n: c.platforms.length }));
});
startDiscovery();
void startHaValues();
void startMqtt();
