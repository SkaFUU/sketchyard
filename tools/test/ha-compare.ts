// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Umzug eines ArduinoHA-Geräts: Discovery mitschneiden und mit dem Sketchyard-Zwilling vergleichen.
//
//   Mitschnitt (NUR LESEN, sendet nichts):
//     npx tsx tools/test/ha-compare.ts capture <mqtt://host:port> <ha-geräte-kennung> <datei.json> [sekunden]
//   Vergleich mit Zwilling (am Testbroker):
//     npx tsx tools/test/ha-compare.ts compare <mqtt://host:port> <ha-geräte-kennung> <referenz> [--restart <sketchyard-id>]
//       referenz = Mitschnitt (.json) oder Sketch-Ordner (Schlüssel aus dem ArduinoHA-Quelltext)
//   Einstellwerte übernehmen (Umzug; ohne --apply nur anzeigen):
//     npx tsx tools/test/ha-compare.ts migrate <mqtt://host:port> <ha-geräte-kennung> <mitschnitt.json> <sketchyard-id> [--apply]
//   Zugang: Umgebung MQTT_USER / MQTT_PASS. Nichts davon wird gespeichert.
import mqtt from 'mqtt';
import fs from 'node:fs';
import path from 'node:path';

type Json = Record<string, unknown>;
interface Ent {
  comp: string;
  uid: string;
  cfg: Json;
}

// ArduinoHA kürzt Discovery-Schlüssel ab – beide Seiten auf volle Namen bringen
const ABBR: Record<string, string> = {
  uniq_id: 'unique_id', dev_cla: 'device_class', unit_of_meas: 'unit_of_measurement', stat_cla: 'state_class',
  ic: 'icon', ops: 'options', exp_aft: 'expire_after', frc_upd: 'force_update', ret: 'retain', opt: 'optimistic',
  stat_t: 'state_topic', cmd_t: 'command_topic', avty_t: 'availability_topic', dev: 'device', ent_cat: 'entity_category',
  en: 'enabled_by_default', obj_id: 'object_id', val_tpl: 'value_template', json_attr_t: 'json_attributes_topic',
  pl_on: 'payload_on', pl_off: 'payload_off', pl_prs: 'payload_press', sug_dsp_prc: 'suggested_display_precision',
};
const full = (o: Json): Json => Object.fromEntries(Object.entries(o).map(([k, v]) => [ABBR[k] ?? k, v]));
// Felder, die für HA-Nutzer zählen (Topics, Gerät, Verfügbarkeit unterscheiden sich absichtlich)
const FIELDS = ['name', 'device_class', 'unit_of_measurement', 'state_class', 'icon', 'min', 'max', 'step', 'mode', 'options', 'expire_after', 'entity_category', 'pattern', 'max', 'min'];

const [mode, url, devId, file, ...rest] = process.argv.slice(2);
if (!mode || !url || !devId || !file) {
  console.log('capture <url> <kennung> <datei.json> [s]  |  compare <url> <kennung> <referenz> [--restart <id>]');
  process.exit(2);
}

function collect(seconds: number, extra: string[] = []): Promise<{ ents: Map<string, Ent>; raw: Map<string, string> }> {
  return new Promise((resolve, reject) => {
    const c = mqtt.connect(url, { clientId: `ha-compare-${process.pid}`, username: process.env.MQTT_USER, password: process.env.MQTT_PASS, reconnectPeriod: 0, clean: true });
    const ents = new Map<string, Ent>();
    const raw = new Map<string, string>();
    c.on('error', reject);
    c.on('connect', () => {
      c.subscribe(['homeassistant/+/+/+/config', ...extra], { qos: 0 });
      setTimeout(() => c.end(true, () => resolve({ ents, raw })), seconds * 1000);
    });
    c.on('message', (t, m) => {
      const s = m.toString();
      if (!t.endsWith('/config')) {
        raw.set(t, s);
        return;
      }
      const parts = t.split('/');
      if (!s) return; // gelöscht
      let j: Json;
      try {
        j = full(JSON.parse(s));
      } catch {
        return;
      }
      const dev = full((j.device as Json) ?? {});
      const ids = ([] as unknown[]).concat(dev.identifiers ?? dev.ids ?? []);
      if (parts[2] !== devId && !ids.includes(devId)) return;
      const uid = String(j.unique_id ?? '');
      ents.set(uid || t, { comp: parts[1], uid, cfg: j });
    });
  });
}

// Schlüssel und Typen aus ArduinoHA-Quelltext (falls noch kein Mitschnitt da ist)
function fromSource(dir: string): Map<string, Ent> {
  const map = new Map<string, Ent>();
  const T: Record<string, string> = {
    HASensor: 'sensor', HASensorNumber: 'sensor', HABinarySensor: 'binary_sensor', HASwitch: 'switch', HAButton: 'button',
    HANumber: 'number', HASelect: 'select', HALight: 'light', HACover: 'cover', HAFan: 'fan', HAHVAC: 'climate', HALock: 'lock',
  };
  for (const f of fs.readdirSync(dir).filter((f) => /\.(ino|h|cpp)$/.test(f))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/^\s*(HA\w+)\s+\w+\(\s*"([^"]+)"/gm)) if (T[m[1]]) map.set(m[2], { comp: T[m[1]], uid: m[2], cfg: {} });
    for (const m of src.matchAll(/publishTextConfig\(\s*"([^"]+)"/g)) map.set(m[1], { comp: 'text', uid: m[1], cfg: {} });
  }
  return map;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b) || (typeof a === 'number' || typeof b === 'number' ? Number(a) === Number(b) : false);

// Anlage-Werte (liest die Firmware von der Wärmepumpe zurück) und Sicherheitsschalter: nie übernehmen
const NO_RESTORE = /Freigabe|Kuehlung|HausTemp_Soll|BoilerTemp_Soll/;

// Umzug der Einstellwerte: Sketchyard stellt nach dem Start aus dem retained Zustand
// sketchyard/<id>/ha/<key>/s/st wieder her → aktuelle Werte aus dem Mitschnitt dorthin kopieren.
// Quelle ist der Zustand (state_topic, retained, so meldet das Gerät seinen echten Wert) – NICHT der
// retained Befehl: ArduinoHA schickt Kommazahlen als Ganzzahl × 10^Genauigkeit (23,0 → „230“), und
// nur Werte, die je aus HA geändert wurden, liegen dort.
// Ohne --apply nur anzeigen (sendet nichts).
async function migrate(capture: string, syId: string, apply: boolean) {
  const cap = JSON.parse(fs.readFileSync(capture, 'utf8')) as { entities: Ent[]; states: Record<string, string> };
  const out: [string, string, string][] = [];
  const skipped: string[] = [];
  for (const e of cap.entities) {
    if (!['number', 'select', 'switch', 'text'].includes(e.comp)) continue;
    if (NO_RESTORE.test(e.uid)) {
      skipped.push(e.uid);
      continue;
    }
    const st = String(e.cfg.state_topic ?? '').replace(/^~/, String(e.cfg['~'] ?? ''));
    const v = cap.states[st];
    if (v === undefined || v === '') {
      skipped.push(`${e.uid} (kein Zustand im Mitschnitt)`);
      continue;
    }
    out.push([e.uid, v, `sketchyard/${syId}/ha/${e.uid}/s/st`]);
  }
  if (skipped.length) console.log(`  nicht übernommen: ${skipped.join(', ')}`);
  for (const [uid, v, t] of out) console.log(`  ${uid} = ${v}  →  ${t}`);
  console.log(`${out.length} Werte ${apply ? 'werden übertragen' : '(nur angezeigt, mit --apply übertragen)'}`);
  if (!apply || !out.length) return;
  if (/^wss?:\/\//.test(url)) return publishViaHa(url, out);
  const c = await mqtt.connectAsync(url, { clientId: `ha-compare-m-${process.pid}`, username: process.env.MQTT_USER, password: process.env.MQTT_PASS });
  for (const [, v, t] of out) await c.publishAsync(t, v, { retain: true });
  await c.endAsync();
  console.log('✔ übertragen (retained)');
}

// Statt eigenem Broker-Zugang: über Home Assistant (Websocket, Dienst mqtt.publish, retained).
// url = ws://<ha>:8123/api/websocket, Token aus HA_TOKEN. Nur mit --apply; schreibt NUR die gelisteten Topics.
async function publishViaHa(wsUrl: string, out: [string, string, string][]) {
  const token = process.env.HA_TOKEN;
  if (!token) throw new Error('HA_TOKEN fehlt');
  if (out.some(([, , t]) => !/^sketchyard\/[a-z0-9_]+\/ha\/[A-Za-z0-9_]+\/s\/st$/.test(t))) throw new Error('unerwartetes Ziel-Topic');
  const ws = new WebSocket(wsUrl);
  // Hängt HA (Netz weg, falsche Adresse): nach 15 s klar abbrechen statt ewig warten
  const limit = setTimeout(() => {
    console.log('✖ Home Assistant antwortet nicht (15 s) – abgebrochen. Nochmal ausführen ist ungefährlich (schreibt dieselben Werte).');
    ws.close();
    process.exit(1);
  }, 15000);
  let id = 0;
  const pending = new Map<number, (ok: boolean, err?: string) => void>();
  const call = (msg: Json) =>
    new Promise<void>((res, rej) => {
      const n = ++id;
      pending.set(n, (ok, err) => (ok ? res() : rej(new Error(err ?? 'Fehler'))));
      ws.send(JSON.stringify({ id: n, ...msg }));
    });
  await new Promise<void>((res, rej) => {
    ws.onerror = () => rej(new Error('Websocket-Fehler'));
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
      else if (m.type === 'auth_invalid') rej(new Error('HA-Anmeldung abgelehnt'));
      else if (m.type === 'auth_ok') res();
      else if (m.type === 'result') pending.get(m.id)?.(m.success, m.error?.message);
    };
  });
  for (const [, v, t] of out) await call({ type: 'call_service', domain: 'mqtt', service: 'publish', service_data: { topic: t, payload: v, retain: true } });
  clearTimeout(limit);
  ws.close();
  console.log('✔ über Home Assistant übertragen (retained)');
}

async function main() {
  if (mode === 'migrate') return migrate(file, rest[0], rest.includes('--apply'));
  if (mode === 'capture') {
    const secs = Number(file.endsWith('.json') ? rest[0] ?? 8 : 8);
    const { ents, raw } = await collect(secs, ['ArduinoHA/' + devId + '/#', 'aha/' + devId + '/#']);
    const out = { at: new Date().toISOString(), device: devId, entities: [...ents.values()].sort((a, b) => a.uid.localeCompare(b.uid)), states: Object.fromEntries(raw) };
    fs.writeFileSync(file, JSON.stringify(out, null, 1));
    console.log(`${ents.size} Entitäten, ${raw.size} Zustände → ${file}`);
    return;
  }
  const ref = file.endsWith('.json') ? new Map<string, Ent>((JSON.parse(fs.readFileSync(file, 'utf8')).entities as Ent[]).map((e) => [e.uid, e])) : fromSource(file);
  const { ents } = await collect(6);
  console.log(`Referenz ${ref.size} Entitäten, Zwilling ${ents.size} (Gerät ${devId})`);
  let bad = 0;
  const diffs: string[] = [];
  for (const [uid, r] of ref) {
    const z = ents.get(uid);
    if (!z) {
      console.log(`  ✖ fehlt: ${r.comp} ${uid}`);
      bad++;
      continue;
    }
    if (z.comp !== r.comp) {
      console.log(`  ✖ Typ: ${uid} ${r.comp} → ${z.comp}`);
      bad++;
    }
    for (const k of new Set(FIELDS)) {
      if (!(k in r.cfg) && !(k in z.cfg)) continue;
      if (!Object.keys(r.cfg).length) continue; // Quelltext-Referenz: nur IDs
      if (!same(r.cfg[k], z.cfg[k])) diffs.push(`${uid}.${k}: ${JSON.stringify(r.cfg[k])} → ${JSON.stringify(z.cfg[k])}`);
    }
  }
  const extra = [...ents.values()].filter((e) => !ref.has(e.uid));
  for (const e of extra) console.log(`  + neu im Zwilling: ${e.comp} ${e.uid}`);
  console.log(bad ? `✖ ${bad} unique_id/Typ passen nicht` : `✔ alle ${ref.size} unique_id passen (Typ gleich)`);
  if (diffs.length) {
    console.log(`Abweichungen in Feldern (${diffs.length}):`);
    for (const d of diffs) console.log('  · ' + d);
  }

  const ri = rest.indexOf('--restart');
  if (ri >= 0) bad += await restartCheck(rest[ri + 1], ents);
  process.exit(bad ? 1 : 0);
}

// Parameter (number/select/switch/text mit Befehl) auf Testwerte setzen, Neustart, Werte wieder da?
async function restartCheck(syId: string, ents: Map<string, Ent>): Promise<number> {
  const params = [...ents.values()].filter((e) => ['number', 'select', 'switch', 'text'].includes(e.comp) && e.cfg.command_topic);
  const c = await mqtt.connectAsync(url, { clientId: `ha-compare-r-${process.pid}`, username: process.env.MQTT_USER, password: process.env.MQTT_PASS });
  const topic = (e: Ent, k: 'state_topic' | 'command_topic') => String(e.cfg[k]).replace(/^~/, String(e.cfg['~'] ?? ''));
  const want = new Map<string, string>();
  for (const e of params) {
    if (NO_RESTORE.test(e.uid)) continue; // Anlage-Werte / Sicherheitsschalter: kein Wiederherstellen
    let v: string;
    if (e.comp === 'number') {
      const mn = Number(e.cfg.min), st = Number(e.cfg.step) || 1;
      v = String(Math.round((mn + st) * 10) / 10);
    } else if (e.comp === 'select') v = String((e.cfg.options as string[])[2] ?? (e.cfg.options as string[])[0]);
    else if (e.comp === 'switch') v = 'OFF';
    else v = e.uid.includes('Adresse') ? '2006' : '42';
    want.set(e.uid, v);
    await c.publishAsync(topic(e, 'command_topic'), v);
  }
  await new Promise((r) => setTimeout(r, 2000));
  console.log(`Neustart von ${syId} (${want.size} Parameter auf Testwerte gesetzt) …`);
  await c.publishAsync(`sketchyard/${syId}/dev/cmd`, 'restart');
  await c.endAsync();
  await new Promise((r) => setTimeout(r, 75_000)); // OTA-Fenster 30 s + Start + Wiederherstellen
  const states = new Map<string, string>();
  const c2 = await mqtt.connectAsync(url, { clientId: `ha-compare-s-${process.pid}`, username: process.env.MQTT_USER, password: process.env.MQTT_PASS });
  c2.on('message', (t, m) => states.set(t, m.toString()));
  await c2.subscribeAsync(`sketchyard/${syId}/#`);
  await new Promise((r) => setTimeout(r, 3000));
  await c2.endAsync();
  let bad = 0;
  for (const e of params) {
    if (!want.has(e.uid) && !/Freigabe/.test(e.uid)) continue; // Anlage-Werte kommen erst über die Optolink
    const s = states.get(topic(e, 'state_topic'));
    const w = want.get(e.uid);
    if (s === undefined || s === '') {
      console.log(`  ✖ leer nach Neustart: ${e.uid}`);
      bad++;
    } else if (w !== undefined && !same(s, w) && Number(s) !== Number(w)) {
      console.log(`  ✖ ${e.uid}: ${s} statt ${w}`);
      bad++;
    }
  }
  console.log(bad ? `✖ ${bad} Parameter nach Neustart falsch/leer` : `✔ ${params.length} Parameter nach Neustart da (${want.size} mit Testwert wiederhergestellt)`);
  return bad;
}

main().catch((e) => {
  console.error('Fehler:', e.message);
  process.exit(1);
});
