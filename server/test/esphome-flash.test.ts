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
async function device(name: string, fqbn = 'esp32:esp32:heltec_wifi_lora_32_V3', extra = '') {
  const core = fqbn.split(':').slice(0, 2).join(':');
  fs.writeFileSync(path.join(P.devices, `${name}.yaml`), `name: ${name}\nproject: ${name}\nboard:\n  core: ${core}@3.0.0\n  fqbn: ${fqbn}\n  options: {}\nota:\n  host: 127.0.0.1\n  port: 4000\n  password: !secret neu_pw\n${extra}`);
  const dir = path.join(P.firmware, name, ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'firmware.bin'), bin);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: ID, device: name, project: name, version: '2.0.0', core, fqbn: fqbnFull(await loadDevice(name)), builtAt: new Date().toISOString(), files: ['firmware.bin'], sha256: '', md5: '', binBytes: bin.length }));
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
});

test('Rückfall: ESPHome meldet sich nach dem Neustart wieder → Fehler, nicht als installiert vermerkt', async () => {
  await device('zurueck');
  const j = await flash('zurueck');
  assert.equal(j.state, 'failed');
  assert.match(j.error ?? '', /läuft wieder ESPHome/);
  const s = (await getState()).zurueck;
  assert.equal(s.lastFlash?.ok, false);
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

test('nur ESP32, geschützte Geräte nur mit Namen, Schalter nur aus der Oberfläche', async () => {
  await device('achtzwei', 'esp8266:esp8266:d1_mini');
  assert.match((await flash('achtzwei')).error ?? '', /nur beim ESP32/);
  await device('dach', undefined, 'protected: true\n');
  assert.match((await flash('dach')).error ?? '', /geschützt/);
  assert.equal(received.length, 0);
});
