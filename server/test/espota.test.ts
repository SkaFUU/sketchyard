import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import crypto from 'node:crypto';
import { espota } from '../src/espota.js';

const md5 = (s: string | Buffer) => crypto.createHash('md5').update(s).digest('hex');
const sha256 = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');

/** Simuliert ArduinoOTA (ESP8266/arduino-pico) auf localhost. */
function fakeDevice(password?: string, opts: { failMd5?: boolean; sha?: boolean } = {}) {
  const udp = dgram.createSocket('udp4');
  let received = Buffer.alloc(0);
  const result = new Promise<Buffer>((resolve, reject) => {
    let size = 0;
    let fileMd5 = '';
    let tcpPort = 0;
    let nonce = '';
    udp.on('message', (msg, rinfo) => {
      const parts = msg.toString().trim().split(' ');
      if (parts[0] === '0') {
        tcpPort = Number(parts[1]);
        size = Number(parts[2]);
        fileMd5 = parts[3];
        if (password) {
          nonce = opts.sha ? sha256(String(Math.random())) : md5(String(Math.random()));
          udp.send(`AUTH ${nonce}`, rinfo.port, rinfo.address);
          return;
        }
        udp.send('OK', rinfo.port, rinfo.address);
      } else if (parts[0] === '200') {
        // wie ArduinoOTA: ESP32 ≥ 3.3.1 PBKDF2-HMAC-SHA256, sonst MD5
        const expect = opts.sha
          ? sha256(`${crypto.pbkdf2Sync(sha256(password!), `${nonce}:${parts[1]}`, 10000, 32, 'sha256').toString('hex')}:${nonce}:${parts[1]}`)
          : md5(`${md5(password!)}:${nonce}:${parts[1]}`);
        if (parts[2] !== expect) {
          udp.send('Authentication Failed', rinfo.port, rinfo.address);
          return;
        }
        udp.send('OK', rinfo.port, rinfo.address);
      } else return;
      if (parts[0] === '0' && password) return;
      setTimeout(() => {
        const c = net.connect(tcpPort, rinfo.address);
        c.on('data', (d) => {
          received = Buffer.concat([received, d]);
          c.write(String(d.length));
          if (received.length >= size) {
            const ok = md5(received) === fileMd5 && !opts.failMd5;
            c.end(ok ? 'OK' : 'ERROR[MD5]');
            ok ? resolve(received) : reject(new Error('md5'));
          }
        });
        c.on('error', reject);
      }, 50);
    });
  });
  return new Promise<{ port: number; result: Promise<Buffer>; close: () => void }>((res) =>
    udp.bind(0, '127.0.0.1', () => res({ port: (udp.address() as net.AddressInfo).port, result, close: () => udp.close() })),
  );
}

const firmware = crypto.randomBytes(200_000);

test('Flash ohne Passwort', async () => {
  const dev = await fakeDevice();
  let last = 0;
  await espota({ host: '127.0.0.1', port: dev.port, data: firmware, onProgress: (s) => (last = s) });
  assert.deepEqual(await dev.result, firmware);
  assert.equal(last, firmware.length);
  dev.close();
});

test('Flash mit Passwort', async () => {
  const dev = await fakeDevice('geheim');
  await espota({ host: '127.0.0.1', port: dev.port, password: 'geheim', data: firmware });
  assert.deepEqual(await dev.result, firmware);
  dev.close();
});

test('Falsches Passwort wird erkannt', async () => {
  const dev = await fakeDevice('geheim');
  dev.result.catch(() => {});
  await assert.rejects(espota({ host: '127.0.0.1', port: dev.port, password: 'falsch', data: firmware }), /Passwort falsch/);
  dev.close();
});

test('Passwort fehlt', async () => {
  const dev = await fakeDevice('geheim');
  dev.result.catch(() => {});
  await assert.rejects(espota({ host: '127.0.0.1', port: dev.port, data: firmware }), /verlangt ein OTA-Passwort/);
  dev.close();
});

test('Gerät meldet Fehler', async () => {
  const dev = await fakeDevice(undefined, { failMd5: true });
  dev.result.catch(() => {});
  await assert.rejects(espota({ host: '127.0.0.1', port: dev.port, data: firmware }), /Fehler|getrennt/);
  dev.close();
});

test('Kein Gerät → verständliche Meldung', async () => {
  await assert.rejects(espota({ host: '127.0.0.1', port: 1, data: firmware, inviteTimeoutMs: 2000 }), /Keine Antwort/);
});

test('ESP32 ≥ 3.3.1: Anmeldung mit PBKDF2-SHA256', async () => {
  const dev = await fakeDevice('geheim', { sha: true });
  await espota({ host: '127.0.0.1', port: dev.port, password: 'geheim', data: firmware });
  assert.deepEqual(await dev.result, firmware);
  dev.close();
});

test('ESP32 ≥ 3.3.1: falsches Passwort wird erkannt', async () => {
  const dev = await fakeDevice('geheim', { sha: true });
  dev.result.catch(() => {});
  await assert.rejects(espota({ host: '127.0.0.1', port: dev.port, password: 'falsch', data: firmware }), /Passwort falsch/);
  dev.close();
});