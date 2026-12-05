// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// M7 Projekt-Paket: keine Secret-Werte im Paket, Import mit Vorschau, nie still überschreiben.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-pkg-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

// Testdaten: alle Werte erfunden
const SECRETS: Record<string, string> = {
  wifi_ssid: 'MeinNetz',
  wifi_password: 'WlanGeheim1',
  mqtt_geraete: 'MqttGeheim1',
  lora_key_sender: '00112233445566778899aabbccddeeff',
  anderes_geheim: 'NichtBenutzt42',
};
// wörtlich in Gerätedateien (stehen nicht in secrets.yaml) – dürfen genauso wenig ins Paket
const LITERALS = { ota: 'OtaKlartext9', hotspot: 'HotspotKlartext7', lorakey: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' };
const ALL = [...Object.values(SECRETS), ...Object.values(LITERALS)];

fs.writeFileSync(path.join(data, 'secrets.yaml'), Object.entries(SECRETS).map(([k, v]) => `${k}: "${v}"`).join('\n') + '\n');
const w = (rel: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(data, rel)), { recursive: true });
  fs.writeFileSync(path.join(data, rel), text);
};
w('projects/Garten/Garten.ino', '#include "sketchyard_config.h"\nvoid setup() {}\nvoid loop() {}\n');
w('projects/Garten/src/hilfe.h', '// Hilfsfunktionen\n');
w('libraries/local/MeineLib@1.0.0/library.properties', 'name=MeineLib\nversion=1.0.0\n');
w('libraries/local/MeineLib@1.0.0/src/MeineLib.h', '#pragma once\n');
w(
  'devices/pumpe.yaml',
  `name: pumpe
project: Garten
board: { core: "esp32:esp32@3.3.0", fqbn: "esp32:esp32:esp32c3" }
libraries:
  - local: MeineLib@1.0.0
  - PubSubClient@2.8
defines:
  MQTT_PW: "${SECRETS.mqtt_geraete}"
ota: { method: espota, host: 10.0.0.9, port: 3232, password: "${LITERALS.ota}" }
sketchyard:
  network: { type: wifi, ssid: !secret wifi_ssid, password: !secret wifi_password, hotspot: { password: "${LITERALS.hotspot}" } }
  ha: true
`,
);
w(
  'devices/sender.yaml',
  `name: sender
project: Garten
protected: true
board: { core: "esp32:esp32@3.3.0", fqbn: "esp32:esp32:esp32s3" }
sketchyard:
  ha: true
  lora: { key: !secret lora_key_sender, frequency: 869.525 }
`,
);
w(
  'devices/tor.yaml',
  `name: tor
project: Garten
board: { core: "esp32:esp32@3.3.0", fqbn: "esp32:esp32:esp32s3" }
sketchyard:
  lora: { key: "${LITERALS.lorakey}" }
  ha: true
`,
);
w('devices/fremd.yaml', 'name: fremd\nproject: Anderes\nboard: { core: "esp32:esp32@3.3.0", fqbn: "esp32:esp32:esp32c3" }\n');
// Firmware: pumpe hat das WLAN-Passwort eingebaut, tor den Schlüssel als 16 Bytes, sender ist sauber
const fw = (dev: string, bin: Buffer) => {
  w(`firmware/${dev}/20261205-1200/firmware.bin`, bin);
  w(`firmware/${dev}/20261205-1200/meta.json`, JSON.stringify({ id: '20261205-1200', device: dev, project: 'Garten', files: ['firmware.bin'] }));
};
fw('pumpe', Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(SECRETS.wifi_password), Buffer.from([3])]));
fw('tor', Buffer.concat([Buffer.from([9, 9]), Buffer.from(LITERALS.lorakey, 'hex')]));
fw('sender', Buffer.from([7, 7, 7, 7]));

const pkg = await import('../src/package.js');
const store = await import('../src/store.js');

let zipBuf: Buffer;

test('Export: kein Secret-Wert, keine WLAN-Daten, kein LoRa-Schlüssel in irgendeiner Datei des Pakets', async () => {
  const { buffer, filename } = await pkg.createPackage('Garten', { firmware: true });
  zipBuf = buffer;
  assert.match(filename, /^sketchyard-paket-Garten-\d{8}\.zip$/);
  const zip = new AdmZip(buffer);
  const names = zip.getEntries().map((e) => e.entryName);
  assert.ok(names.includes('project/Garten.ino') && names.includes('project/src/hilfe.h'));
  assert.ok(names.includes('devices/pumpe.yaml') && names.includes('devices/sender.yaml') && names.includes('devices/tor.yaml'));
  assert.ok(!names.includes('devices/fremd.yaml'), 'Gerät eines anderen Projekts');
  assert.ok(names.includes('libraries/local/MeineLib@1.0.0/src/MeineLib.h'), 'eigene Bibliothek dabei');
  assert.ok(!names.some((n) => /secrets|settings|state/.test(n)));
  // Durchsuchen: jeder Wert als Text, Schlüssel zusätzlich klein/groß und als Bytes
  for (const e of zip.getEntries()) {
    const d = e.getData();
    for (const v of ALL) {
      const forms = [Buffer.from(v)];
      if (/^[0-9a-f]{32}$/i.test(v)) forms.push(Buffer.from(v.toUpperCase()), Buffer.from(v, 'hex'));
      for (const f of forms) assert.ok(!d.includes(f), `${e.entryName} enthält einen Secret-Wert`);
    }
  }
  // Firmware: nur die saubere
  assert.ok(names.includes('firmware/sender/20261205-1200/firmware.bin'));
  assert.ok(!names.some((n) => n.startsWith('firmware/pumpe/') || n.startsWith('firmware/tor/')));
  const man = JSON.parse(zip.getEntry('manifest.json')!.getData().toString('utf8'));
  assert.equal(man.format, 'sketchyard-package');
  assert.deepEqual(man.firmware, ['sender/20261205-1200']);
  assert.deepEqual(man.secrets, ['lora_key_sender', 'mqtt_geraete', 'pumpe_hotspot_password', 'pumpe_ota_password', 'tor_lora_key', 'wifi_password', 'wifi_ssid']);
  // Platzhalter statt Klartext, bekannte Werte über ihren Namen
  const pumpe = store.parseDeviceYaml(zip.getEntry('devices/pumpe.yaml')!.getData().toString('utf8'));
  assert.equal((pumpe.ota?.password as InstanceType<typeof store.Secret>).name, 'pumpe_ota_password');
  assert.equal((pumpe.defines?.MQTT_PW as InstanceType<typeof store.Secret>).name, 'mqtt_geraete');
  assert.equal(pumpe.ota?.port, 3232);
  const lock = JSON.parse(zip.getEntry('lock.json')!.getData().toString('utf8'));
  assert.deepEqual(lock.devices.pumpe.libraries, ['local: MeineLib@1.0.0', 'PubSubClient@2.8']);
  assert.equal(lock.devices.sender.core, 'esp32:esp32@3.3.0');
  assert.ok(lock.devices.sender.libraries.includes('RadioLib@8.0.0'));
});

test('Export-Vorschau: Hinweis zu ausgelassener Firmware nennt nur den Namen', async () => {
  const p = await pkg.packagePreview('Garten', { firmware: true });
  assert.deepEqual(p.firmware, ['sender/20261205-1200']);
  assert.equal(p.notes.length, 2);
  for (const n of p.notes) for (const v of ALL) assert.ok(!n.includes(v));
  assert.match(p.notes.join('\n'), /pumpe.*wifi_password/);
  const only = await pkg.packagePreview('Garten', { devices: ['sender'] });
  assert.deepEqual(only.devices, ['sender']);
  await assert.rejects(pkg.packagePreview('Garten', { devices: ['fremd'] }), /gehört nicht zum Projekt/);
});

test('Export bricht ab, wenn eine Projektdatei einen Secret-Wert enthält (Meldung ohne Wert)', async () => {
  w('projects/Garten/zugang.h', `const char* PW = "${SECRETS.anderes_geheim}";\n`);
  try {
    await assert.rejects(pkg.createPackage('Garten', {}), (e: Error) => {
      assert.match(e.message, /zugang\.h.*anderes_geheim/);
      assert.ok(!e.message.includes(SECRETS.anderes_geheim));
      return true;
    });
  } finally {
    fs.rmSync(path.join(data, 'projects/Garten/zugang.h'));
  }
});

test('Import-Vorschau: Projekt/Geräte vorhanden, fehlende Secrets markiert', async () => {
  const p = await pkg.stagePackage(zipBuf);
  assert.equal(p.project.name, 'Garten');
  assert.equal(p.project.status, 'same');
  assert.deepEqual(p.devices.map((d) => [d.name, d.status, d.protected]), [['pumpe', 'exists', false], ['sender', 'exists', true], ['tor', 'exists', false]]);
  const have = Object.fromEntries(p.secrets.map((s) => [s.name, s.have]));
  assert.equal(have.wifi_password, true);
  assert.equal(have.pumpe_ota_password, false);
  assert.equal(have.tor_lora_key, false);
  assert.deepEqual(p.cores, ['esp32:esp32@3.3.0']);
  assert.deepEqual(p.libraries, [{ id: 'MeineLib@1.0.0', status: 'same' }]);
});

test('Import: gleichnamige Geräte nie still überschreiben, geschützte nie ersetzen', async () => {
  const before = fs.readFileSync(path.join(data, 'devices/pumpe.yaml'), 'utf8');
  // Standard: vorhandenes Projekt + Geräte werden übersprungen
  const up = (await pkg.stagePackage(zipBuf)).upload;
  const r = await pkg.applyPackage(up, { build: false });
  assert.deepEqual(r.devices, []);
  assert.equal(fs.readFileSync(path.join(data, 'devices/pumpe.yaml'), 'utf8'), before);
  // „übernehmen“ auf einen vorhandenen Namen → Fehler, nichts geschrieben
  const up2 = (await pkg.stagePackage(zipBuf)).upload;
  await assert.rejects(pkg.applyPackage(up2, { devices: { pumpe: { action: 'import' } }, build: false }), /nie still überschrieben/);
  await assert.rejects(pkg.applyPackage(up2, { devices: { sender: { action: 'replace' } }, build: false }), /geschützt/);
  assert.equal(fs.readFileSync(path.join(data, 'devices/pumpe.yaml'), 'utf8'), before);
});

test('Import unter neuem Namen: Projekt umbenannt, fehlende Secrets abgefragt, Firmware umgehängt', async () => {
  const up = (await pkg.stagePackage(zipBuf)).upload;
  const r = await pkg.applyPackage(up, {
    project: { action: 'rename', name: 'Garten2' },
    devices: { pumpe: { action: 'rename', name: 'pumpe2' }, sender: { action: 'rename', name: 'sender2' }, tor: { action: 'skip' } },
    secrets: { pumpe_ota_password: 'NeuesOta1', pumpe_hotspot_password: '' },
    build: false,
  });
  assert.deepEqual(r.devices, ['pumpe2', 'sender2']);
  assert.deepEqual(r.incomplete, [{ device: 'pumpe2', missing: ['pumpe_hotspot_password'] }]);
  assert.ok(fs.existsSync(path.join(data, 'projects/Garten2/Garten2.ino')));
  assert.ok(!fs.existsSync(path.join(data, 'projects/Garten2/Garten.ino')));
  const p2 = await store.loadDevice('pumpe2');
  assert.equal(p2.project, 'Garten2');
  assert.equal((await store.loadSecrets()).pumpe_ota_password, 'NeuesOta1');
  const meta = JSON.parse(fs.readFileSync(path.join(data, 'firmware/sender2/20261205-1200/meta.json'), 'utf8'));
  assert.equal(meta.device, 'sender2');
  assert.equal(meta.project, 'Garten2');
  assert.ok(!fs.existsSync(path.join(data, 'devices/tor2.yaml')));
  // Upload ist danach verbraucht
  await assert.rejects(pkg.applyPackage(up, { build: false }), /nicht mehr verfügbar/);
});

// ---------- M7.3 Abnahme-Funde ----------

/** Paket umschreiben: Einträge umbenennen/weglassen, Manifest ändern. */
function remap(buf: Buffer, f: (n: string) => string | null, man?: (m: Record<string, unknown>) => Record<string, unknown>) {
  const out = new AdmZip();
  for (const e of new AdmZip(buf).getEntries()) {
    if (e.isDirectory) continue;
    const n = f(e.entryName);
    if (n === null) continue;
    let d = e.getData();
    if (e.entryName === 'manifest.json' && man) d = Buffer.from(JSON.stringify(man(JSON.parse(d.toString('utf8')))));
    out.addFile(n, d);
  }
  return out.toBuffer();
}

test('M2: leere Geräteauswahl → keine Geräte im Paket (nicht alle)', async () => {
  const p = await pkg.packagePreview('Garten', { devices: [] });
  assert.deepEqual(p.devices, []);
  const zip = new AdmZip((await pkg.createPackage('Garten', { devices: [] })).buffer);
  assert.ok(!zip.getEntries().some((e) => e.entryName.startsWith('devices/')));
  assert.ok(zip.getEntry('project/Garten.ino'));
});

test('M3: Secrets auch kodiert erkannt (0x-Liste, C-Array, :-hex, base64, Basic-Auth, hex, \\x)', async () => {
  const key = Buffer.from(SECRETS.lora_key_sender, 'hex');
  const pw = Buffer.from(SECRETS.wifi_password);
  const hx = (b: number) => b.toString(16).padStart(2, '0');
  const forms: [string, string][] = [
    ['lora_key_sender', `{ ${[...key].map((b) => '0x' + hx(b).toUpperCase()).join(', ')} }`],
    ['lora_key_sender', [...key].map((b) => '0x' + hx(b)).join(',')],
    ['lora_key_sender', [...key].map((b) => hx(b).toUpperCase()).join(':')],
    ['lora_key_sender', key.toString('base64')],
    ['lora_key_sender', 'xy' + key.toString('base64url')],
    ['wifi_password', pw.toString('base64')],
    ['wifi_password', 'Authorization: Basic ' + Buffer.from('admin:' + SECRETS.wifi_password).toString('base64')],
    ['wifi_password', 'Basic ' + Buffer.from('ab:' + SECRETS.wifi_password).toString('base64')],
    ['wifi_password', pw.toString('hex')],
    ['wifi_password', pw.toString('hex').toUpperCase()],
    ['wifi_password', `"${[...pw].map((b) => '\\x' + hx(b)).join('')}"`],
  ];
  try {
    for (const [name, text] of forms) {
      w('projects/Garten/zugang.h', `const char* X = ${JSON.stringify(text)};\n`);
      await assert.rejects(pkg.createPackage('Garten', {}), (e: Error) => {
        assert.ok(e.message.includes(name), `${text} nicht erkannt: ${e.message}`);
        assert.ok(!e.message.includes(text));
        return true;
      }, `nicht erkannt: ${name} ${text}`);
    }
  } finally {
    fs.rmSync(path.join(data, 'projects/Garten/zugang.h'));
  }
  // base64-Kerne: drei Ausrichtungen, je mind. 6 Zeichen
  assert.equal(pkg.base64Cores(Buffer.from('abcd')).length, 0);
  assert.ok(pkg.base64Cores(Buffer.from('abcdefgh')).length >= 3);
});

test('M1: Groß/Klein – vorhandene/geschützte Geräte und Projekte werden erkannt, nie überschrieben', async () => {
  const senderBefore = fs.readFileSync(path.join(data, 'devices/sender.yaml'), 'utf8');
  const pumpeBefore = fs.readFileSync(path.join(data, 'devices/pumpe.yaml'), 'utf8');
  const buf = remap(zipBuf, (n) => (n === 'devices/sender.yaml' ? 'devices/Sender.yaml' : n));
  const s = await pkg.stagePackage(buf);
  const d = s.devices.find((x) => x.name === 'Sender')!;
  assert.equal(d.status, 'exists');
  assert.equal(d.local, 'sender');
  assert.equal(d.protected, true);
  const r = await pkg.applyPackage((await pkg.stagePackage(buf)).upload, { build: false });
  assert.deepEqual(r.devices, []);
  await assert.rejects(pkg.applyPackage(s.upload, { devices: { Sender: { action: 'import' } }, build: false }), /nie still überschrieben/);
  await assert.rejects(pkg.applyPackage(s.upload, { devices: { Sender: { action: 'replace' } }, build: false }), /geschützt/);
  await assert.rejects(pkg.applyPackage(s.upload, { devices: { pumpe: { action: 'rename', name: 'PUMPE' } }, build: false }), /nie still überschrieben/);
  await assert.rejects(pkg.applyPackage(s.upload, { devices: { tor: { action: 'rename', name: 'SENDER' } }, build: false }), /nie still überschrieben/);
  await assert.rejects(pkg.applyPackage(s.upload, { devices: { pumpe: { action: 'rename', name: 'neu1' }, tor: { action: 'rename', name: 'NEU1' } }, build: false }), /doppelt/);
  assert.equal(fs.readFileSync(path.join(data, 'devices/sender.yaml'), 'utf8'), senderBefore);
  assert.equal(fs.readFileSync(path.join(data, 'devices/pumpe.yaml'), 'utf8'), pumpeBefore);
  assert.ok(!fs.readdirSync(path.join(data, 'devices')).some((f) => /^neu1\.yaml$/i.test(f)));
  // Projektname in anderer Schreibweise = dasselbe Projekt
  const pbuf = remap(zipBuf, (n) => n, (m) => ({ ...m, project: 'garten' }));
  const ps = await pkg.stagePackage(pbuf);
  assert.notEqual(ps.project.status, 'new');
  assert.equal(ps.project.local, 'Garten');
  await assert.rejects(pkg.applyPackage(ps.upload, { project: { action: 'import' }, devices: {}, build: false }), /Garten/);
  await assert.rejects(pkg.applyPackage(ps.upload, { project: { action: 'rename', name: 'GARTEN' }, build: false }), /Garten/);
  assert.deepEqual(fs.readdirSync(path.join(data, 'projects')).filter((p) => /^garten$/i.test(p)), ['Garten']);
});

test('Import: ungültige Windows-Namen, Doppel nach Groß/Klein und zu viele Einträge werden vorher abgelehnt', async () => {
  for (const bad of ['project/mal.ino:stream', 'project/con.h', 'project/src/NUL', 'project/lpt1.txt', 'project/a.', 'project/b ', 'project/x?.h', 'project/aux/y.h']) {
    const z = new AdmZip(zipBuf);
    z.addFile(bad, Buffer.from('x'));
    await assert.rejects(pkg.stagePackage(z.toBuffer()), (e: Error) => e.message.includes(bad), bad);
  }
  const z = new AdmZip(zipBuf);
  z.addFile('project/src/HILFE.h', Buffer.from('x'));
  await assert.rejects(pkg.stagePackage(z.toBuffer()), /doppelt/);
  const big = new AdmZip(zipBuf);
  for (let i = 0; i <= pkg.MAX_ENTRIES; i++) big.addFile(`project/viele/${i}.h`, Buffer.alloc(0));
  await assert.rejects(pkg.stagePackage(big.toBuffer()), /zu groß/);
});

test('Import: Fehlerhinweis ohne YAML-Ausschnitt/Wert; vorhandene Secrets nie überschreibbar', async () => {
  const z = new AdmZip(zipBuf);
  z.addFile('devices/kaputt.yaml', Buffer.from(`name: kaputt\nproject: Garten\nboard: [\n  passwort: "${SECRETS.wifi_password}"\n`));
  const s = await pkg.stagePackage(z.toBuffer());
  const k = s.devices.find((d) => d.name === 'kaputt')!;
  assert.ok(k.error);
  assert.ok(!k.error!.includes('\n') && !k.error!.includes(SECRETS.wifi_password), k.error);
  await assert.rejects(pkg.applyPackage(s.upload, { secrets: { wifi_password: 'Anders123' }, build: false }), /gibt es hier schon/);
  assert.equal((await store.loadSecrets()).wifi_password, SECRETS.wifi_password);
});

test('Projekt ersetzen: Nur-hier-Dateien nur nach Bestätigung, .git bleibt; geschützte Geräte sperren', async () => {
  w('projects/Hof/Hof.ino', 'void setup() {}\nvoid loop() {}\n');
  w('devices/licht.yaml', 'name: licht\nproject: Hof\nboard: { core: "esp32:esp32@3.3.0", fqbn: "esp32:esp32:esp32c3" }\n');
  const buf = (await pkg.createPackage('Hof', {})).buffer;
  w('projects/Hof/lokal/nur-hier.h', '// lokal\n');
  w('projects/Hof/.git/HEAD', 'ref: refs/heads/main\n');
  const s = await pkg.stagePackage(buf);
  assert.deepEqual(s.project.localOnly, ['lokal/nur-hier.h']);
  assert.deepEqual(s.project.protected, []);
  await assert.rejects(pkg.applyPackage(s.upload, { project: { action: 'replace' }, build: false }), /nur-hier\.h/);
  assert.ok(fs.existsSync(path.join(data, 'projects/Hof/lokal/nur-hier.h')));
  await pkg.applyPackage(s.upload, { project: { action: 'replace', discardLocal: true }, build: false });
  assert.ok(!fs.existsSync(path.join(data, 'projects/Hof/lokal')));
  assert.ok(fs.existsSync(path.join(data, 'projects/Hof/.git/HEAD')));
  assert.ok(fs.existsSync(path.join(data, 'projects/Hof/Hof.ino')));
  const g = await pkg.stagePackage(zipBuf);
  assert.deepEqual(g.project.protected, ['sender']);
  await assert.rejects(pkg.applyPackage(g.upload, { project: { action: 'replace', discardLocal: true }, build: false }), /geschützte Geräte/);
  assert.ok(fs.existsSync(path.join(data, 'projects/Garten/src/hilfe.h')));
});