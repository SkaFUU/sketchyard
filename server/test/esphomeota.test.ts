// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 1.2 Umstieg von ESPHome per OTA: nachgebautes ESPHome-Gerät, Anmeldung, Fehlercodes, Rückfall-Erkennung.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import { esphomeAnswers, esphomeOta, waitAfterEsphome } from '../src/esphomeota.js';
import { OtaAuthError } from '../src/espota.js';
import { devEvents, setAvail, setReport } from '../src/devstate.js';
import { esphomePossible, esphomeTimes } from '../src/flash.js';
import { offerEsphome } from '../../web/src/lib/esphome.js';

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

const T = { host: '127.0.0.1', version: '2.0', graceMs: 20, intervalMs: 20, settleMs: 200, timeoutMs: 600 };
const later = (ms: number, f: () => void) => void setTimeout(f, ms);
/** Port, an dem kein ESPHome antwortet */
const silent = async () => { const d = await fake(); d.close(); return d.port; };

test('Nach dem Senden: ESPHome antwortet wieder oder niemand meldet sich', async () => {
  const d = await fake();
  assert.equal(await waitAfterEsphome({ ...T, port: d.port, device: 'esph1' }), 'esphome');
  d.close();
  assert.equal(await waitAfterEsphome({ ...T, port: await silent(), device: 'esph1' }), 'unknown');
});

test('Nach dem Senden: fertig erst, wenn das Gerät durchgehend online bleibt – mit und ohne Statusbericht', async () => {
  const port = await silent();
  for (const [device, report] of [['esph2', true], ['esph3', false]] as const) {
    const t0 = Date.now();
    const p = waitAfterEsphome({ ...T, port, device });
    setAvail(device, true, true);
    if (report) setReport(device, { version: '2.0' }, true);
    assert.equal(await p, 'sketchyard');
    assert.ok(Date.now() - t0 >= 195, 'zu früh fertig');
  }
  // erste Meldung kurz vor Ablauf: die Prüfung läuft zu Ende
  const p = waitAfterEsphome({ ...T, port, device: 'esph4', timeoutMs: 150 });
  later(100, () => setAvail('esph4', true, true));
  assert.equal(await p, 'sketchyard');
});

test('Nach dem Senden: gemeldet, dann abgestürzt → nie „fertig“, auch wenn der Broker noch online sagt', async () => {
  for (const report of [true, false]) {
    const device = report ? 'esph5' : 'esph6';
    // ESPHome kommt erst nach der Meldung zurück
    const d = await fake();
    const { port } = d;
    d.close();
    let back: net.Server | undefined;
    const p = waitAfterEsphome({ ...T, port, device });
    setAvail(device, true, true);
    if (report) setReport(device, { version: '2.0' }, true);
    later(100, () => { back = net.createServer((c) => { c.on('error', () => {}); c.on('data', () => c.write(Buffer.from([0, 2]))); }).listen(port, '127.0.0.1'); });
    assert.equal(await p, 'esphome');
    back?.close();
  }
  // ESPHome antwortet die ganze Zeit
  const d = await fake();
  const q = waitAfterEsphome({ ...T, port: d.port, device: 'esph7' });
  setAvail('esph7', true, true);
  assert.equal(await q, 'esphome');
  d.close();
});

test('Nach dem Senden: später Rückfall auf ESPHome (um den Ablauf der Wartezeit) wird als solcher gemeldet', async () => {
  // [online ab, offline ab, ESPHome ab]; Wartezeit 300, danach noch 6 Runden zu 20
  for (const [i, [on, off, back]] of ([[0, 0, 285], [0, 0, 340], [200, 350, 390]] as const).entries()) {
    const device = `esph3${i}`;
    const port = await silent();
    let srv: net.Server | undefined;
    const p = waitAfterEsphome({ ...T, port, device, timeoutMs: 300 });
    if (on) later(on, () => setAvail(device, true, true));
    if (off) later(off, () => setAvail(device, false, true));
    later(back, () => { srv = net.createServer((c) => { c.on('error', () => {}); c.on('data', () => c.write(Buffer.from([0, 2]))); }).listen(port, '127.0.0.1'); });
    assert.equal(await p, 'esphome', device);
    srv?.close();
  }
});

test('Nach dem Senden: offline, Neustart-Schleife, andere Version, altes „online“ und andere Geräte zählen nicht', async () => {
  const port = await silent();
  const run2 = (device: string) => waitAfterEsphome({ ...T, port, device, timeoutMs: 400 });
  const off = run2('esph8');
  setAvail('esph8', true, true);
  later(100, () => setAvail('esph8', false, true));
  const loop = run2('esph9');
  setAvail('esph9', true, true);
  const iv = setInterval(() => { setAvail('esph9', false, true); setAvail('esph9', true, true); }, 90);
  const other = run2('esph10');
  setAvail('esph10', true, true);
  setReport('esph10', { version: '1.0' }, true);
  // gehaltener Stand: schon vor dem Senden da und noch einmal beim Verbinden
  setAvail('esph11', true, true);
  const old = run2('esph11');
  setAvail('esph11', true);
  setReport('esph11', { version: '2.0' });
  const kept = run2('esph14');
  setAvail('esph14', true);
  const foreign = run2('esph12');
  setAvail('esph13', true, true);
  assert.deepEqual(await Promise.all([off, loop.finally(() => clearInterval(iv)), other, old, kept, foreign]), Array(6).fill('unknown'));
});

test('Nach dem Senden: Neustart-Schleife ohne „offline“ wird nie fertig (Verbinden oder Laufzeit springt zurück)', async () => {
  const port = await silent();
  const run2 = (device: string) => waitAfterEsphome({ ...T, port, device, timeoutMs: 400 });
  const a = run2('esph21');
  const b = run2('esph22');
  let up = 0;
  setAvail('esph21', true, true);
  setAvail('esph22', true, true);
  const iv = setInterval(() => { setAvail('esph21', true, true); setReport('esph22', { version: '2.0', uptime: up++ % 2 ? 5 : 60 }, true); }, 90);
  assert.deepEqual(await Promise.all([a, b]).finally(() => clearInterval(iv)), ['unknown', 'unknown']);
});

test('Nach dem Senden, Baustein sleep: fertig nur mit Lebenszeichen am Ende, sonst „unknown“ in begrenzter Zeit', async () => {
  const port = await silent();
  let pings = 0;
  const alive = (device: string, on: () => boolean) => waitAfterEsphome({ ...T, port, device, timeoutMs: 400, ping: async () => { pings++; if (on()) devEvents.emit('awake', device); else throw new Error('Broker weg'); } });
  const t0 = Date.now();
  const ok = alive('esph23', () => true);
  setAvail('esph23', true, true);
  const dead = alive('esph24', () => Date.now() - t0 < 100);
  setAvail('esph24', true, true);
  setReport('esph24', { version: '2.0', uptime: 3 }, true);
  assert.deepEqual(await Promise.all([ok, dead]), ['sketchyard', 'unknown']);
  assert.ok(pings > 4);
  assert.ok(Date.now() - t0 < 2500, 'endet nicht');
});

test('Nach dem Senden: Safe Mode am Ende ist kein fertiger Umstieg, danach normal gestartet schon', async () => {
  const port = await silent();
  const a = waitAfterEsphome({ ...T, port, device: 'esph25' });
  const b = waitAfterEsphome({ ...T, port, device: 'esph26' });
  for (const d of ['esph25', 'esph26']) { setAvail(d, true, true); setReport(d, { version: '2.0', safe_mode: true }, true); }
  later(80, () => { setAvail('esph26', true, true); setReport('esph26', { version: '2.0', safe_mode: false }, true); });
  assert.deepEqual(await Promise.all([a, b]), ['safemode', 'sketchyard']);
});

test('Nach dem Senden: am Broker schon „online“ – eine neue Meldung genügt', async () => {
  const port = await silent();
  for (const [device, f] of [['esph15', () => setAvail('esph15', true, true)], ['esph16', () => setReport('esph16', { version: '2.0' }, true)]] as const) {
    setAvail(device, true);
    const t0 = Date.now();
    const p = waitAfterEsphome({ ...T, port, device });
    later(80, f);
    assert.equal(await p, 'sketchyard');
    assert.ok(Date.now() - t0 >= 275, 'zu früh fertig');
  }
});

test('Nach dem Senden: ESPHome antwortet noch einmal oder Broker weg → die Zeit beginnt neu, nur mit neuer Meldung', async () => {
  // eine einzelne Antwort von ESPHome, danach still
  const once = async () => {
    let n = 0;
    const s = net.createServer((c) => { c.on('error', () => {}); if (n++) c.destroy(); else c.on('data', () => c.write(Buffer.from([0, 2]))); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return { port: (s.address() as net.AddressInfo).port, close: () => s.close() };
  };
  for (const again of [false, true]) {
    const s = await once();
    const device = again ? 'esph18' : 'esph17';
    const t0 = Date.now();
    const p = waitAfterEsphome({ ...T, port: s.port, device, graceMs: 60 });
    setAvail(device, true, true);
    if (again) later(150, () => setAvail(device, true, true));
    assert.equal(await p, again ? 'sketchyard' : 'unknown');
    if (again) assert.ok(Date.now() - t0 >= 345, 'zu früh fertig');
    s.close();
  }
  const port = await silent();
  for (const again of [false, true]) {
    const device = again ? 'esph20' : 'esph19';
    const t0 = Date.now();
    const p = waitAfterEsphome({ ...T, port, device });
    setAvail(device, true, true);
    later(100, () => devEvents.emit('brokerLost'));
    later(150, () => setAvail(device, true, again));
    assert.equal(await p, again ? 'sketchyard' : 'unknown');
    if (again) assert.ok(Date.now() - t0 >= 345, 'zu früh fertig');
  }
});

test('Wartezeiten: länger als der Bootloader-Rückfall und die Offline-Meldung des Brokers', () => {
  const t = (sketchyard: object, defines?: object) => esphomeTimes({ name: 'x', board: {}, sketchyard, defines } as unknown as Parameters<typeof esphomeTimes>[0]);
  assert.deepEqual(t({}), { timeoutMs: 180_000, settleMs: 135_000 });
  assert.deepEqual(t({ lora_gateway: true }), { timeoutMs: 360_000, settleMs: 375_000 });
  assert.equal(t({}, { SY_STABLE_S: '120' }).settleMs, 195_000);
  assert.equal(t({}, { SY_STABLE_S: 1 }).settleMs, 90_000); // A2.9: mindestens 90 s
  assert.equal(t({}, { SY_STABLE_S: 240 }).timeoutMs, 300_000);
  assert.equal(t({}, { SY_MQTT_KEEPALIVE: 120 }).settleMs, 270_000);
  assert.deepEqual(t({ lora_gateway: true }, { SY_LORA_GW_VERIFY_S: 600 }), { timeoutMs: 660_000, settleMs: 675_000 });
});

test('Wartezeiten: ein Gerät, das kurz vor der Frist verstummt, ist beim Broker rechtzeitig „offline“', async () => {
  const port = await silent();
  // Zeiten 1:500 verkürzt; letztes Paket kurz vor der Frist, der Broker meldet 1,5 × Keepalive danach „offline“
  for (const [gw, limit] of [[false, 60], [true, 300]] as const) {
    const w = esphomeTimes({ name: 'x', board: {}, sketchyard: gw ? { lora_gateway: true } : {} } as unknown as Parameters<typeof esphomeTimes>[0]);
    const device = gw ? 'esph28' : 'esph27';
    const p = waitAfterEsphome({ device, host: '127.0.0.1', port, timeoutMs: 200, settleMs: w.settleMs / 500, graceMs: 10, intervalMs: 5 });
    setAvail(device, true, true);
    later((limit - 1 + 45) * 2, () => setAvail(device, false, true));
    assert.equal(await p, 'unknown', device);
  }
});

test('Häkchen „läuft noch ESPHome“: nicht bei gemeldeter Sketchyard-Firmware, aber wieder nach einem misslungenen Umstieg', () => {
  const on = { online: true, report: { version: '1.0' } };
  assert.equal(offerEsphome({ fqbn: 'esp32:esp32:esp32' }, undefined), true);
  assert.equal(offerEsphome({ fqbn: 'esp32:esp32:esp32' }, on), false);
  assert.equal(offerEsphome({ fqbn: 'esp32:esp32:esp32', lastFlash: { esphome: true } }, on), true);
  assert.equal(offerEsphome({ fqbn: 'esp8266:esp8266:d1_mini', lastFlash: { esphome: true } }, undefined), false);
});

test('Umstieg nur für ESP32 mit OTA', () => {
  const def = (fqbn: string, method?: string) => ({ name: 'x', board: { fqbn }, ota: { method } }) as unknown as Parameters<typeof esphomePossible>[0];
  assert.equal(esphomePossible(def('esp32:esp32:heltec_wifi_lora_32_V3')), true);
  assert.equal(esphomePossible(def('esp32:esp32:esp32', 'none')), false);
  assert.equal(esphomePossible(def('esp8266:esp8266:d1_mini')), false);
  assert.equal(esphomePossible(def('rp2040:rp2040:rpipicow')), false);
});
