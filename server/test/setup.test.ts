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
const { hotspotFallback, setupState, wifiSecrets } = await import('../src/setup.js');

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
  // gleiches WLAN, anderes Passwort → eigene Secrets, Standard-Passwort bleibt (0.25.1)
  const d = await wifiSecrets('drei', { ssid: 'Heim', password: 'anders123' });
  assert.equal(d.ssid.name, 'drei_wifi_ssid');
  assert.equal((await store.loadSecrets()).wifi_password, 'geheim123');
});

test('hotspotFallback: nur mit ap_password 8–63 Zeichen', async () => {
  assert.equal(await hotspotFallback(), null);
  await store.setSecret('ap_password', 'kurz', 'Hotspot');
  assert.equal(await hotspotFallback(), null);
  await store.setSecret('ap_password', 'SetupGeheim1', 'Hotspot');
  const h = await hotspotFallback();
  assert.equal(h?.after_min, 3);
  assert.equal(h?.password.name, 'ap_password');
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

test('setupState.appMqtt: none ohne MQTT, down solange nicht verbunden, ok erst nach dem Verbinden', async () => {
  const d = base({ sketchyard: { ha: true } });
  await store.saveSettings({ ...(await store.getSettings()), mqtt: { url: '  ' } });
  assert.equal((await setupState(d)).appMqtt, 'none');
  // HA-App: Mosquitto-Dienst des Supervisors, ohne mqtt.url
  assert.equal((await setupState(d, { configured: true })).appMqtt, 'down');
  assert.equal((await setupState(d, { configured: true, connected: true })).appMqtt, 'ok');
  // unerreichbarer Broker: eingetragen, aber nie verbunden → nicht grün
  await store.saveSettings({ ...(await store.getSettings()), mqtt: { url: 'mqtt://192.0.2.1:1883' } });
  assert.equal((await setupState(d)).appMqtt, 'down');
  assert.equal((await setupState(d, { configured: true, connected: true })).appMqtt, 'ok');
});

test('otaTarget: ota.host hat Vorrang; Ersatz-IP nur mit bestätigter expectHost, online, frischer Bericht', async () => {
  const { otaTarget, stateHost } = await import('../src/flash.js');
  const { setAvail, setReport, runtime } = await import('../src/devstate.js');
  const n = 'ipersatz';
  const ip = '192.0.2.44';
  assert.equal(otaTarget(base(), n, ip), undefined);
  setReport(n, { ip });
  assert.equal(stateHost(base(), n), ip);
  assert.deepEqual(otaTarget(base(), n, ip), { host: ip, from: 'state' });
  assert.deepEqual(otaTarget(base(), n, ` ${ip} `), { host: ip, from: 'state' });
  // B1: ohne Bestätigung (HA, KI, Sammel-Update) nie Ersatz
  assert.equal(otaTarget(base(), n), undefined);
  // B1: bestätigte IP weicht ab → kein Ziel
  assert.equal(otaTarget(base(), n, '192.0.2.45'), undefined);
  assert.deepEqual(otaTarget(base({ ota: { host: ' dev.local ' } }), n), { host: 'dev.local', from: 'def' });
  assert.deepEqual(otaTarget(base({ ota: { host: 'dev.local' } }), n, ip), { host: 'dev.local', from: 'def' });
  assert.equal(stateHost(base({ ota: { host: 'dev.local' } }), n), undefined);
  setAvail(n, false);
  assert.equal(otaTarget(base(), n, ip), undefined, 'offline: kein Ersatz (gehaltener alter Status)');
  // N2: wieder online, aber noch kein neuer Bericht → alter Bericht zählt nicht
  runtime.get(n)!.reportAt = Date.now() - 5000;
  setAvail(n, true);
  assert.equal(stateHost(base(), n), undefined, 'Bericht vor dem Wechsel auf online');
  setReport(n, { ip });
  assert.equal(stateHost(base(), n), ip);
  // N1: Schlafgerät (Konfiguration oder Bericht mit wake) → nie Ersatz
  assert.equal(stateHost(base({ sketchyard: { sleep: true } }), n), undefined);
  assert.equal(otaTarget(base({ sketchyard: { sleep: true } }), n, ip), undefined);
  setReport(n, { ip, wake: 'timer' });
  assert.equal(stateHost(base(), n), undefined, 'meldet wake');
  for (const bad of ['evil.example', '192.0.2.300', '0.0.0.0', '127.0.0.1', '192.0.2.1;x', '']) {
    setReport(n, { ip: bad });
    assert.equal(otaTarget(base(), n, bad), undefined, bad);
  }
  setReport(n, { ip: 5 as never });
  assert.equal(stateHost(base(), n), undefined);
});

test('startFlash: bestätigte Adresse weicht ab → Abbruch, nichts geflasht', async () => {
  const { noTargetError } = await import('../src/flash.js');
  const { setReport } = await import('../src/devstate.js');
  const n = 'ipwechsel';
  setReport(n, { ip: '192.0.2.50' });
  assert.match(noTargetError(base(), n, { source: 'ui', expectHost: '192.0.2.49' }).message, /meldet jetzt 192\.0\.2\.50 statt der bestätigten 192\.0\.2\.49/);
  assert.match(noTargetError(base(), 'nie-gemeldet', { source: 'ui', expectHost: '192.0.2.49' }).message, /nicht mehr/);
  assert.match(noTargetError(base(), n, { source: 'mqtt' }).message, /Adresse fehlt/);
  assert.match(noTargetError(base(), n, { source: 'mcp' }).message, /Adresse fehlt/);
  assert.match(noTargetError(base(), n, { source: 'ui', bulk: true }).message, /Adresse fehlt/);
  // n1: UI ohne (gültige) Bestätigung, aber gemeldete IP → „nicht bestätigt“, nicht „meldet keine IP“
  assert.match(noTargetError(base(), n, { source: 'ui' }).message, /Adresse nicht bestätigt/);
  // n3: Schlafgerät, Wiederverbinden ohne neuen Status, nie gemeldet
  assert.match(noTargetError(base({ sketchyard: { sleep: true } }), n, { source: 'ui' }).message, /Baustein sleep brauchen eine feste Adresse/);
  const { setAvail, runtime } = await import('../src/devstate.js');
  setAvail(n, false);
  runtime.get(n)!.reportAt = Date.now() - 5000;
  setAvail(n, true);
  assert.match(noTargetError(base(), n, { source: 'ui' }).message, /keine aktuelle Adresse/);
  assert.match(noTargetError(base(), 'nie-gemeldet', { source: 'ui' }).message, /meldet auch keine IP/);
});

test('defaults: Passwörter nur als gesetzt/nicht gesetzt, leeres Feld überschreibt nichts, wifiModeOf', async () => {
  const { getDefaults, setDefaults, wifiModeOf, DEVICE_MQTT_SECRET } = await import('../src/defaults.js');
  let d = await getDefaults();
  assert.equal(d.wifi.ssid, 'Heim');
  assert.equal(d.wifi.passwordSet, true);
  assert.ok(!JSON.stringify(d).includes('geheim123'));
  d = await setDefaults({ wifi: { ssid: '', password: '' }, mqtt: { host: '192.0.2.9', port: 1883, username: 'dev', password: 'mq-pw-1' } });
  assert.equal((await store.loadSecrets()).wifi_password, 'geheim123');
  assert.equal(d.mqtt.passwordSet, true);
  assert.deepEqual(d.missing, []);
  const pwKey = (await store.getSettings()).deviceMqtt?.passwordSecret;
  assert.equal(pwKey, DEVICE_MQTT_SECRET);
  await setDefaults({ mqtt: { host: '192.0.2.9', port: 1883, username: 'dev', password: '' } });
  assert.equal((await store.loadSecrets())[DEVICE_MQTT_SECRET], 'mq-pw-1');
  await assert.rejects(setDefaults({ mqtt: { host: 'x y', port: 1883 } }));
  const net = (ssid: string, pw?: string) => base({ sketchyard: { network: { type: 'wifi', ssid: new store.Secret(ssid), ...(pw ? { password: new store.Secret(pw) } : {}) } } });
  assert.equal(wifiModeOf(net('wifi_ssid', 'wifi_password')), 'default');
  assert.equal(wifiModeOf(net('wifi_ssid')), 'default');
  assert.equal(wifiModeOf(net('stall_wifi_ssid', 'stall_wifi_password')), 'own');
  assert.equal(wifiModeOf(net('wifi_ssid', 'mein_pw')), 'own');
  assert.equal(wifiModeOf(base()), undefined);
});
