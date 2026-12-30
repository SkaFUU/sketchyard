// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 1.2 Umstieg von ESPHome per OTA: nachgebautes ESPHome-Gerät, Anmeldung, Fehlercodes, Rückfall-Erkennung.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import { esphomeAnswers, esphomeOta, waitAfterEsphome } from '../src/esphomeota.js';
import { OtaAuthError } from '../src/espota.js';
import { setAvail, setReport } from '../src/devstate.js';
import { esphomePossible } from '../src/flash.js';

const h = (a: string, s: string | Buffer) => crypto.createHash(a).update(s).digest('hex');

interface Opts {
  version?: 1 | 2;
  /** 0x48 erweitert, 0x40/0x46 älter */
  ack?: number;
  password?: string;
  algo?: 'sha256' | 'md5';
  /** Fehlerbyte statt der Antwort an dieser Stelle */
  fail?: { at: 'size' | 'data' | 'end'; code: number };
  /** Verbindung mitten in den Daten trennen */
  drop?: boolean;
  /** nach der Begrüßung schweigen */
  mute?: boolean;
}

/** ESPHome-Gerät: prüft jedes Byte des Protokolls und liefert die empfangene Firmware. */
async function fake(o: Opts = {}) {
  const got: { data?: Buffer; otaType?: number; feature?: number; ackEnd?: number } = {};
  const errors: Error[] = [];
  const server = net.createServer((c) => {
    c.on('error', () => {});
    let buf = Buffer.alloc(0);
    let wake: (() => void) | undefined;
    let ended = false;
    c.on('data', (d) => { buf = Buffer.concat([buf, d]); wake?.(); });
    c.on('end', () => { ended = true; wake?.(); });
    c.on('close', () => { ended = true; wake?.(); });
    const take = async (n: number) => {
      while (buf.length < n) {
        if (ended) throw new Error('zu');
        await new Promise<void>((r) => (wake = r));
      }
      const x = buf.subarray(0, n);
      buf = buf.subarray(n);
      return x;
    };
    const say = (...b: number[]) => c.write(Buffer.from(b));
    void (async () => {
      const v = o.version ?? 2;
      const ack = o.ack ?? 0x48;
      assert.deepEqual([...(await take(5))], [0x6c, 0x26, 0xf7, 0x5c, 0x45]);
      say(0x00, v);
      got.feature = (await take(1))[0];
      if (o.mute) return;
      if (ack === 0x48) say(0x48, 0x00);
      else say(ack);
      if (o.password !== undefined) {
        const algo = o.algo ?? 'sha256';
        const len = algo === 'sha256' ? 64 : 32;
        const nonce = h(algo, crypto.randomBytes(8));
        c.write(Buffer.concat([Buffer.from([algo === 'sha256' ? 0x02 : 0x01]), Buffer.from(nonce)]));
        const cnonce = (await take(len)).toString();
        const resp = (await take(len)).toString();
        if (resp !== h(algo, o.password + nonce + cnonce)) { say(0x82); c.end(); return; }
      }
      say(0x41);
      if (ack === 0x48) got.otaType = (await take(1))[0];
      const size = (await take(4)).readUInt32BE();
      if (o.fail?.at === 'size') { say(o.fail.code); c.end(); return; }
      say(0x42);
      const md5 = (await take(32)).toString();
      say(0x43);
      const parts: Buffer[] = [];
      for (let n = 0; n < size; ) {
        const p = Buffer.from(await take(Math.min(8192, size - n)));
        parts.push(p);
        n += p.length;
        if (o.drop) { c.destroy(); return; }
        if (o.fail?.at === 'data') { say(o.fail.code); c.end(); return; }
        if (v === 2) say(0x47);
      }
      const data = Buffer.concat(parts);
      say(0x44);
      if (h('md5', data) !== md5) { say(0x8b); c.end(); return; }
      if (o.fail?.at === 'end') { say(o.fail.code); c.end(); return; }
      say(0x45);
      got.ackEnd = (await take(1))[0];
      got.data = data;
      c.end();
    })().catch((e) => e.message !== 'zu' && errors.push(e));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return { port, got, errors, close: () => server.close() };
}

const fw = crypto.randomBytes(8192 * 5 + 1234);
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };

async function run(o: Opts, password?: string, data = fw) {
  const d = await fake(o);
  const log: string[] = [];
  let last = 0;
  try {
    await esphomeOta({ host: '127.0.0.1', port: d.port, data, password, log: (s) => log.push(s), onProgress: (n) => (last = n), handshakeTimeoutMs: 1500, dataTimeoutMs: 1500 });
    await until(() => !!d.got.data);
    assert.deepEqual(d.errors, []);
    return { got: d.got, log, last };
  } finally {
    d.close();
    if (password) assert.ok(!log.join('\n').includes(password), 'Passwort im Protokoll');
  }
}

for (const version of [1, 2] as const)
  for (const ack of [0x48, 0x40, 0x46])
    for (const algo of ['sha256', 'md5'] as const)
      test(`ESPHome-OTA: Version ${version}, Antwort 0x${ack.toString(16)}, ${algo}`, async () => {
        const r = await run({ version, ack, algo, password: 'Erfunden-ä1' }, 'Erfunden-ä1');
        assert.ok(r.got.data?.equals(fw));
        assert.equal(r.got.feature, 0x06);
        assert.equal(r.got.otaType, ack === 0x48 ? 0 : undefined);
        assert.equal(r.got.ackEnd, 0);
        assert.equal(r.last, fw.length);
      });

test('ESPHome-OTA: ohne Passwort, Größe genau ein Vielfaches der Blockgröße', async () => {
  const data = crypto.randomBytes(8192 * 3);
  const r = await run({}, undefined, data);
  assert.ok(r.got.data?.equals(data));
  // Passwort eingegeben, Gerät hat keines: geht trotzdem
  assert.ok((await run({}, 'unnoetig1')).got.data?.equals(fw));
});

test('ESPHome-OTA: falsches und fehlendes Passwort → OtaAuthError, keine Daten gesendet', async () => {
  await assert.rejects(run({ password: 'richtig1' }, 'falsch-22'), (e) => e instanceof OtaAuthError);
  await assert.rejects(run({ password: 'richtig1' }), (e) => e instanceof OtaAuthError);
});

test('ESPHome-OTA: Fehlercodes werden zur Meldung', async () => {
  await assert.rejects(run({ fail: { at: 'size', code: 0x89 } }), /OTA-Bereich.*0x89/);
  await assert.rejects(run({ fail: { at: 'data', code: 0x83 } }), /0x83/);
  await assert.rejects(run({ version: 1, fail: { at: 'data', code: 0x83 } }, undefined, crypto.randomBytes(3_000_000)), /0x83|Verbindung zum Gerät/);
  await assert.rejects(run({ fail: { at: 'end', code: 0x84 } }), /falscher Chip.*0x84/);
  await assert.rejects(run({ fail: { at: 'end', code: 0xee } }), /unbekannter Fehler.*0xee/);
});

test('ESPHome-OTA: Abbruch, Schweigen und kein Gerät enden mit Fehler statt zu hängen', async () => {
  await assert.rejects(run({ drop: true }), /Verbindung zum Gerät/);
  await assert.rejects(run({ version: 1, drop: true }, undefined, crypto.randomBytes(3_000_000)), /Verbindung zum Gerät/);
  await assert.rejects(run({ mute: true }), /Keine Antwort vom Gerät/);
  const d = await fake();
  d.close();
  await assert.rejects(esphomeOta({ host: '127.0.0.1', port: d.port, data: fw }), /Kein ESPHome/);
});

test('ESPHome erkennen: nur bei richtiger Begrüßung', async () => {
  const d = await fake();
  assert.equal(await esphomeAnswers('127.0.0.1', d.port, 500), true);
  d.close();
  const other = net.createServer((c) => { c.on('error', () => {}); c.end('HTTP/1.1 400\r\n'); });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  const port = (other.address() as net.AddressInfo).port;
  assert.equal(await esphomeAnswers('127.0.0.1', port, 500), false);
  other.close();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await esphomeAnswers('127.0.0.1', port, 500), false);
});

test('Nach dem Senden: neue Firmware, Rückfall auf ESPHome oder keine Meldung', async () => {
  const d = await fake();
  const base = { host: '127.0.0.1', port: d.port, version: '2.0', graceMs: 60, intervalMs: 20 };
  assert.equal(await waitAfterEsphome({ ...base, device: 'esph1', since: Date.now(), timeoutMs: 3000 }), 'esphome');
  // meldet sich die neue Firmware in der Schonzeit, zählt das – auch wenn das alte ESPHome noch antwortet
  const p = waitAfterEsphome({ ...base, device: 'esph1', since: Date.now() - 1, timeoutMs: 3000 });
  setAvail('esph1', true);
  setReport('esph1', { version: '2.0' });
  assert.equal(await p, 'sketchyard');
  d.close();
  // andere Version und Meldungen anderer Geräte zählen nicht
  const q = waitAfterEsphome({ ...base, device: 'esph2', since: Date.now() - 1, timeoutMs: 300 });
  setAvail('esph2', true);
  setReport('esph2', { version: '1.0' });
  setAvail('esph3', true);
  setReport('esph3', { version: '2.0' });
  assert.equal(await q, 'unknown');
});

test('Nach dem Senden ohne Baustein status: „online“ allein zählt, wenn es so bleibt', async () => {
  const d = await fake();
  d.close(); // ESPHome antwortet nicht mehr
  const base = { host: '127.0.0.1', port: d.port, version: '2.0', graceMs: 20, intervalMs: 20 };
  const t0 = Date.now();
  const p = waitAfterEsphome({ ...base, device: 'esph4', since: t0 - 1, timeoutMs: 5000, settleMs: 100 });
  setAvail('esph4', true);
  assert.equal(await p, 'sketchyard');
  assert.ok(Date.now() - t0 >= 100 && Date.now() - t0 < 4000);
  // wieder offline → keine Rückmeldung
  const q = waitAfterEsphome({ ...base, device: 'esph5', since: Date.now() - 1, timeoutMs: 300, settleMs: 200 });
  setAvail('esph5', true);
  setAvail('esph5', false);
  assert.equal(await q, 'unknown');
  // „online“ von vor dem Senden zählt nicht
  setAvail('esph6', true);
  assert.equal(await waitAfterEsphome({ ...base, device: 'esph6', since: Date.now() + 1, timeoutMs: 200, settleMs: 20 }), 'unknown');
});

test('Umstieg nur für ESP32 mit OTA', () => {
  const def = (fqbn: string, method?: string) => ({ name: 'x', board: { fqbn }, ota: { method } }) as unknown as Parameters<typeof esphomePossible>[0];
  assert.equal(esphomePossible(def('esp32:esp32:heltec_wifi_lora_32_V3')), true);
  assert.equal(esphomePossible(def('esp32:esp32:esp32', 'none')), false);
  assert.equal(esphomePossible(def('esp8266:esp8266:d1_mini')), false);
  assert.equal(esphomePossible(def('rp2040:rp2040:rpipicow')), false);
});
