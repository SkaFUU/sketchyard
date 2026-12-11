// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-setup-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const store = await import('../src/store.js');
const { setupState, wifiSecrets } = await import('../src/setup.js');

const base = (extra: Partial<import('../src/store.js').DeviceDef> = {}): import('../src/store.js').DeviceDef => ({
  name: 'neu',
  project: 'p',
  board: { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32', options: {} },
  ota: { host: '' },
  ...extra,
});

test('wifiSecrets: erstes WLAN → wifi_ssid/wifi_password', async () => {
  const r = await wifiSecrets('Küche 1', { ssid: ' Heim ', password: 'geheim123' });
  assert.equal(r.ssid.name, 'wifi_ssid');
  assert.equal(r.password?.name, 'wifi_password');
  const s = await store.loadSecrets();
  assert.equal(s.wifi_ssid, 'Heim');
  assert.equal(s.wifi_password, 'geheim123');
});

test('wifiSecrets: gleiches WLAN ohne Passwort → vorhandenes bleibt', async () => {
  const r = await wifiSecrets('zwei', { ssid: 'Heim' });
  assert.equal(r.password?.name, 'wifi_password');
  assert.equal((await store.loadSecrets()).wifi_password, 'geheim123');
});

test('wifiSecrets: anderes WLAN → eigene Secrets je Gerät, gemeinsame unverändert', async () => {
  const r = await wifiSecrets('Stall-2', { ssid: 'Stall', password: 'pw-stall' });
  assert.equal(r.ssid.name, 'stall_2_wifi_ssid');
  assert.equal(r.password?.name, 'stall_2_wifi_password');
  const s = await store.loadSecrets();
  assert.equal(s.wifi_ssid, 'Heim');
  assert.equal(s.stall_2_wifi_ssid, 'Stall');
  // offenes WLAN: kein Passwort-Secret
  const o = await wifiSecrets('offen', { ssid: 'Gast' });
  assert.equal(o.password, undefined);
});

test('setupState: WLAN ok / fehlt / aus, HA, Pins, OTA-Passwort', async () => {
  const net = { type: 'wifi' as const, ssid: new store.Secret('wifi_ssid'), password: new store.Secret('wifi_password') };
  let st = await setupState(base({ sketchyard: { network: net, ota: true, ha: true }, io: [{ name: 'r', type: 'relay', pin: 4, ha: true } as never, { name: 't', type: 'ds18b20', pin: 5 } as never] }));
  assert.equal(st.blocks, true);
  assert.equal(st.network, 'ok');
  assert.equal(st.ha, true);
  assert.equal(st.broker, false);
  assert.equal(st.io, 2);
  assert.equal(st.ioHa, 1);
  assert.equal(st.otaPassword, 'none');

  st = await setupState(base({ sketchyard: { network: { type: 'wifi', ssid: new store.Secret('fehlt_ssid') } }, ota: { host: '', password: new store.Secret('fehlt_ota') } }));
  assert.equal(st.network, 'missing');
  assert.equal(st.otaPassword, 'missing');

  st = await setupState(base({ sketchyard: { network: { type: 'wifi' } } }));
  assert.equal(st.network, 'none');

  st = await setupState(base({ sketchyard: { ota: true } }));
  assert.equal(st.network, 'off');
  assert.equal(st.blocks, true);

  st = await setupState(base());
  assert.equal(st.blocks, false);

  await store.saveSettings({ ...(await store.getSettings()), deviceMqtt: { host: '192.0.2.1' } as never });
  st = await setupState(base({ sketchyard: { network: net } }));
  assert.equal(st.broker, true);
});

test('setupState.appMqtt: leere mqtt.url → false (Warnung), gesetzt oder verbunden → true', async () => {
  const d = base({ sketchyard: { ha: true } });
  await store.saveSettings({ ...(await store.getSettings()), mqtt: { url: '  ' } });
  assert.equal((await setupState(d)).appMqtt, false);
  // HA-App: Mosquitto-Dienst des Supervisors, ohne mqtt.url
  assert.equal((await setupState(d, true)).appMqtt, true);
  await store.saveSettings({ ...(await store.getSettings()), mqtt: { url: 'mqtt://192.0.2.1:1883' } });
  assert.equal((await setupState(d)).appMqtt, true);
});

test('otaTarget: ota.host hat Vorrang, sonst gemeldete IP nur gültig und online', async () => {
  const { otaTarget } = await import('../src/flash.js');
  const { setAvail, setReport } = await import('../src/devstate.js');
  const n = 'ipersatz';
  assert.equal(otaTarget(base(), n), undefined);
  setReport(n, { ip: '192.0.2.44' });
  assert.deepEqual(otaTarget(base(), n), { host: '192.0.2.44', from: 'state' });
  assert.deepEqual(otaTarget(base({ ota: { host: ' dev.local ' } }), n), { host: 'dev.local', from: 'def' });
  setAvail(n, false);
  assert.equal(otaTarget(base(), n), undefined, 'offline: kein Ersatz (gehaltener alter Status)');
  setAvail(n, true);
  for (const bad of ['evil.example', '192.0.2.300', '0.0.0.0', '127.0.0.1', '192.0.2.1;x', '']) {
    setReport(n, { ip: bad });
    assert.equal(otaTarget(base(), n), undefined, bad);
  }
  setReport(n, { ip: 5 as never });
  assert.equal(otaTarget(base(), n), undefined);
});
