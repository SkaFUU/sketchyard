// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 1.2 Umstieg von ESPHome: ganzer Flash-Auftrag gegen ein nachgebautes ESPHome auf 127.0.0.1:3232 –
// Erfolg (mit und ohne Baustein status), falsches Passwort, Rückfall auf ESPHome (auch nach einer Meldung), keine Rückmeldung, Schutz. Alle Werte sind erfunden.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-esphflash-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const { P } = await import('../src/config.js');
const { startFlash, esphomeWait } = await import('../src/flash.js');
const { jobs } = await import('../src/jobs.js');
const { fqbnFull } = await import('../src/build.js');
const { getState, installedOf, loadDevice, addRedaction } = await import('../src/store.js');
const { loginCandidates } = await import('../src/otaauth.js');
const { setAvail, setReport } = await import('../src/devstate.js');

const PW = 'EspHomePw-1';
const NEU = 'SketchyardPw-2';
const bin = crypto.randomBytes(20_000);
const ID = '20261230-120000';

fs.mkdirSync(P.devices, { recursive: true });
fs.writeFileSync(P.secrets, `neu_pw: ${NEU}\n`);
async function device(name: string, fqbn = 'esp32:esp32:heltec_wifi_lora_32_V3', extra = '', meta: object = {}) {
  const core = fqbn.split(':').slice(0, 2).join(':');
  fs.writeFileSync(path.join(P.devices, `${name}.yaml`), `name: ${name}\nproject: ${name}\nboard:\n  core: ${core}@3.0.0\n  fqbn: ${fqbn}\n  options: {}\nota:\n  host: 127.0.0.1\n  port: 4000\n  password: !secret neu_pw\n${extra}`);
  const dir = path.join(P.firmware, name, ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'firmware.bin'), bin);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: ID, device: name, project: name, version: '2.0.0', core, fqbn: fqbnFull(await loadDevice(name)), builtAt: new Date().toISOString(), files: ['firmware.bin'], sha256: '', md5: '', binBytes: bin.length, ...meta }));
}

let received: Buffer[] = [];
let onDone: () => void = () => {};
/** Nach dem Senden startet Sketchyard: ESPHome antwortet nicht mehr */
let gone = false;
Object.assign(esphomeWait, { timeoutMs: 1500, settleMs: 400, graceMs: 100, intervalMs: 50 });
/** ESPHome mit SHA256-Passwort, Protokoll 2, erweitert */
const server = net.createServer((c) => {
  c.on('error', () => {});
  if (gone) return void c.destroy();
  const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
  const nonce = sha(String(Math.random()));
  let buf = Buffer.alloc(0);
  let step = 0;
  let size = 0;
  let n = 0;
  let acked = 0;
  c.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    const need = [5, 1, 128, 5, 32];
    while (step < 5 && buf.length >= need[step]) {
      const x = buf.subarray(0, need[step]);
      buf = buf.subarray(need[step]);
      if (step === 0) c.write(Buffer.from([0, 2]));
      if (step === 1) c.write(Buffer.concat([Buffer.from([0x48, 0, 2]), Buffer.from(nonce)]));
      if (step === 2) {
        const s = x.toString();
        if (s.slice(64) !== sha(PW + nonce + s.slice(0, 64))) return void c.end(Buffer.from([0x82]));
        c.write(Buffer.from([0x41]));
      }
      if (step === 3) { size = x.readUInt32BE(1); c.write(Buffer.from([0x42])); }
      if (step === 4) c.write(Buffer.from([0x43]));
      step++;
    }
    if (step < 5 || !buf.length || acked >= size) return;
    received.push(buf);
    n += buf.length;
    buf = Buffer.alloc(0);
    while (acked < size && n >= Math.min(acked + 8192, size)) { acked = Math.min(acked + 8192, size); c.write(Buffer.from([0x47])); }
    if (acked >= size) { c.write(Buffer.from([0x44, 0x45])); onDone(); }
  });
});
await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(3232, '127.0.0.1', res); });
after(() => server.close());

const flash = async (name: string, o: object = {}) => {
  received = [];
  gone = false;
  addRedaction(PW);
  return jobs.wait(startFlash(name, undefined, { source: 'ui', esphome: true, oldPassword: PW, ...o }));
};

test('Umstieg: Firmware kommt an, Meldung per MQTT, danach gilt nur das neue Passwort', async () => {
  await device('umstieg');
  onDone = () => { gone = true; setTimeout(() => { setAvail('umstieg', true, true); setReport('umstieg', { version: '2.0.0' }, true); }, 300); };
  const j = await flash('umstieg');
  onDone = () => {};
  assert.equal(j.state, 'done', j.error);
  assert.ok(Buffer.concat(received).equals(bin));
  assert.match(j.log.join('\n'), /Umstieg von ESPHome ist fertig/);
  assert.ok(!j.log.join('\n').includes(PW) && !j.log.join('\n').includes(NEU));
  assert.equal(installedOf((await getState()).umstieg)?.id, ID);
  assert.deepEqual(await loginCandidates('umstieg', NEU), [NEU]);
  for (const f of [P.otaAuth, P.state]) if (fs.existsSync(f)) assert.ok(!fs.readFileSync(f, 'utf8').includes(PW), 'ESPHome-Passwort gespeichert');
});

test('falsches Passwort: Auftrag schlägt fehl, nichts gesendet, nichts als installiert vermerkt', async () => {
  await device('falsch');
  const j = await flash('falsch', { oldPassword: 'daneben-3' });
  assert.equal(j.state, 'failed');
  assert.match(j.error ?? '', /abgelehnt[\s\S]*nichts geändert/);
  assert.equal(received.length, 0);
  assert.equal(installedOf((await getState()).falsch), undefined);
  assert.equal((await getState()).falsch.lastFlash?.esphome, true);
});

test('Rückfall: ESPHome meldet sich nach dem Neustart wieder → Fehler, nicht als installiert vermerkt', async () => {
  await device('zurueck');
  const j = await flash('zurueck');
  assert.equal(j.state, 'failed');
  assert.match(j.error ?? '', /läuft wieder ESPHome/);
  const s = (await getState()).zurueck;
  assert.equal(s.lastFlash?.ok, false);
  assert.equal(s.lastFlash?.esphome, true); // Häkchen beim nächsten Versuch wieder anbieten
  assert.equal(installedOf(s), undefined);
});

test('gemeldet, dann wieder ESPHome: kein Erfolg, auch wenn der Broker noch online sagt', async () => {
  for (const name of ['absturz', 'absturzohne']) {
    await device(name);
    onDone = () => { gone = true; setAvail(name, true, true); if (name === 'absturz') setReport(name, { version: '2.0.0' }, true); setTimeout(() => { gone = false; }, 250); };
    const j = await flash(name);
    onDone = () => {};
    assert.equal(j.state, 'failed');
    assert.match(j.error ?? '', /läuft wieder ESPHome/);
    assert.doesNotMatch(j.log.join('\n'), /Flash erfolgreich|Umstieg von ESPHome ist fertig/);
    const s = (await getState())[name];
    assert.equal(s.lastFlash?.ok, false);
    assert.equal(installedOf(s), undefined);
  }
});

test('keine Rückmeldung: weder Sketchyard noch ESPHome → Fehler mit Hinweis, kein Erfolg, nicht als installiert vermerkt', async () => {
  await device('stumm');
  onDone = () => { gone = true; };
  const j = await flash('stumm');
  onDone = () => {};
  assert.equal(j.state, 'failed');
  assert.ok(Buffer.concat(received).equals(bin));
  assert.match(j.error ?? '', /übertragen[\s\S]*nicht durchgehend online[\s\S]*Router/);
  assert.doesNotMatch(j.log.join('\n'), /Flash erfolgreich|Umstieg von ESPHome ist fertig/);
  const s = (await getState()).stumm;
  assert.equal(s.lastFlash?.ok, false);
  assert.equal(installedOf(s), undefined);
});

test('ohne Baustein status: durchgehend „online“ genügt', async () => {
  await device('ohnestatus');
  onDone = () => { gone = true; setTimeout(() => setAvail('ohnestatus', true, true), 200); };
  const j = await flash('ohnestatus');
  onDone = () => {};
  assert.equal(j.state, 'done', j.error);
  const s = (await getState()).ohnestatus;
  assert.equal(s.lastFlash?.ok, true);
  assert.equal(installedOf(s)?.id, ID);
});

test('Safe Mode: Fehler mit Hinweis, aber die neue Firmware gilt als installiert (ihr Passwort zählt)', async () => {
  await device('safe');
  onDone = () => { gone = true; setTimeout(() => { setAvail('safe', true, true); setReport('safe', { version: '2.0.0', safe_mode: true }, true); }, 200); };
  const j = await flash('safe');
  onDone = () => {};
  assert.equal(j.state, 'failed');
  assert.match(j.error ?? '', /Safe Mode[\s\S]*ohne das Häkchen/);
  assert.doesNotMatch(j.log.join('\n'), /Flash erfolgreich|Umstieg von ESPHome ist fertig/);
  const s = (await getState()).safe;
  assert.equal(s.lastFlash?.ok, false);
  assert.equal(s.lastFlash?.esphome, undefined);
  assert.equal(installedOf(s)?.id, ID);
  assert.deepEqual(await loginCandidates('safe', NEU), [NEU]);
});

test('Anzeige: nach dem Übertragen kommt „Warte auf das Gerät“ an', async () => {
  await device('anzeige');
  const seen: string[] = [];
  const h = (j: { device?: string; progress?: { text?: string } }) => { if (j.device === 'anzeige' && j.progress?.text) seen.push(j.progress.text); };
  jobs.on('update', h);
  onDone = () => { gone = true; };
  await flash('anzeige');
  onDone = () => {};
  jobs.off('update', h);
  assert.equal(seen.at(-1), 'Warte auf das Gerät');
});

test('Fortschritt: ein Stand kurz nach dem vorigen kommt verspätet an, nach dem Ende keiner mehr', async () => {
  const seen: string[] = [];
  const h = (j: { kind: string; state: string; progress?: { text?: string } }) => { if (j.kind === 'anzeigetest') seen.push(j.progress?.text ?? j.state); };
  jobs.on('update', h);
  const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  await jobs.wait(jobs.start('anzeigetest', 'x', {}, async ({ progress }) => {
    progress(1, 2, 'A');
    await pause(60);
    progress(1, 1, 'B');
    progress(1, 1, 'C');
    await pause(400);
    progress(1, 1, 'D');
    await pause(20);
    progress(1, 1, 'E');
  }));
  await pause(400);
  jobs.off('update', h);
  assert.deepEqual(seen.filter((x) => /^[A-E]$/.test(x)).slice(0, 2), ['A', 'C']);
  assert.equal(seen.at(-1), 'done');
});

test('Baustein sleep: wird beim Warten wach gehalten, der Merker ist danach gelöscht', async () => {
  const Aedes = (await import('aedes')).default as unknown as { createBroker: () => Promise<import('aedes').default> };
  const mqtt = (await import('mqtt')).default;
  const { startMqtt, stopMqtt, mqttState } = await import('../src/mqtt.js');
  const broker = await Aedes.createBroker();
  const srv = net.createServer((s) => void broker.handle(s));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `mqtt://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ indexUrls: [], mqtt: { url } }));
  const dev = mqtt.connect(url);
  try {
    for (const lives of [true, false]) {
      const name = lives ? 'schlafwach' : 'schlaftot';
      await device(name, undefined, '', { sleep: { seconds: 300 } });
      await startMqtt();
      for (let i = 0; i < 100 && !mqttState.connected; i++) await new Promise((r) => setTimeout(r, 25));
      const flags: string[] = [];
      dev.removeAllListeners('message');
      dev.on('message', (t, p) => { if (t.includes(name)) { flags.push(String(p)); if (lives && String(p) === '1') dev.publish(`sketchyard/${name}/dev/sync`, 'awake'); } });
      await dev.subscribeAsync(`sketchyard/${name}/dev/awake`);
      onDone = () => { gone = true; setTimeout(() => dev.publish(`sketchyard/${name}/dev/avail`, 'online', { retain: true }), 200); };
      const j = await flash(name);
      onDone = () => {};
      assert.equal(j.state, lives ? 'done' : 'failed', j.error);
      if (!lives) assert.match(j.error ?? '', /nicht durchgehend online/);
      for (let i = 0; i < 40 && flags.at(-1) !== ''; i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(flags.includes('1'));
      assert.equal(flags.at(-1), '', 'Merker nicht gelöscht');
    }
  } finally {
    stopMqtt();
    dev.end(true);
    srv.close();
    void broker.close();
  }
});

test('nur ESP32, geschützte Geräte nur mit Namen, Schalter nur aus der Oberfläche', async () => {
  await device('achtzwei', 'esp8266:esp8266:d1_mini');
  assert.match((await flash('achtzwei')).error ?? '', /nur beim ESP32/);
  await device('dach', undefined, 'protected: true\n');
  assert.match((await flash('dach')).error ?? '', /geschützt/);
  assert.equal(received.length, 0);
});
