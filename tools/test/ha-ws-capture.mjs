// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// NUR LESEN: Discovery + retained Zustände eines Geräts über die HA-Websocket-API (mqtt/subscribe).
// Kein publish, keine Service-Aufrufe. Token aus Benutzer-Umgebung HA_TOKEN (wird nie ausgegeben).
// node tools/test/ha-ws-capture.mjs ws://<ha>:8123/api/websocket <geräte-kennung> <ausgabe.json> [sekunden]
// Ausgabe im Format von ha-compare capture (für compare/migrate). Ausgabe gehört nach .private/.
import fs from 'node:fs';

const [url, devId, out, secsArg] = process.argv.slice(2);
const secs = Number(secsArg ?? 10);
const token = process.env.HA_TOKEN;
if (!token) throw new Error('HA_TOKEN fehlt');

const ABBR = {
  uniq_id: 'unique_id', dev_cla: 'device_class', unit_of_meas: 'unit_of_measurement', stat_cla: 'state_class',
  ic: 'icon', ops: 'options', exp_aft: 'expire_after', frc_upd: 'force_update', ret: 'retain', opt: 'optimistic',
  stat_t: 'state_topic', cmd_t: 'command_topic', avty_t: 'availability_topic', dev: 'device', ent_cat: 'entity_category',
  en: 'enabled_by_default', obj_id: 'object_id', val_tpl: 'value_template', json_attr_t: 'json_attributes_topic',
  pl_on: 'payload_on', pl_off: 'payload_off', pl_prs: 'payload_press', sug_dsp_prc: 'suggested_display_precision',
};
const full = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [ABBR[k] ?? k, v]));

const ws = new WebSocket(url);
let id = 0;
const send = (o) => ws.send(JSON.stringify({ id: ++id, ...o }));
const ents = new Map();
const states = {};
const ALLOWED = new Set(['auth', 'mqtt/subscribe']); // Absicherung: nichts anderes wird gesendet

ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
  else if (m.type === 'auth_invalid') {
    console.log('Anmeldung abgelehnt');
    process.exit(1);
  } else if (m.type === 'auth_ok') {
    for (const topic of [`homeassistant/+/${devId}/+/config`, `aha/${devId}/#`, `ArduinoHA/${devId}/#`]) {
      if (!ALLOWED.has('mqtt/subscribe')) throw new Error('nicht erlaubt');
      send({ type: 'mqtt/subscribe', topic });
    }
    setTimeout(finish, secs * 1000);
  } else if (m.type === 'result' && !m.success) console.log('Fehler:', m.error?.message);
  else if (m.type === 'event' && m.event?.topic) {
    const { topic, payload } = m.event;
    if (!topic.endsWith('/config')) {
      states[topic] = payload;
      return;
    }
    if (!payload) return;
    let j;
    try {
      j = full(JSON.parse(payload));
    } catch {
      return;
    }
    const uid = String(j.unique_id ?? '');
    ents.set(uid || topic, { comp: topic.split('/')[1], uid, cfg: j });
  }
};
function finish() {
  ws.close();
  const res = { at: new Date().toISOString(), device: devId, source: 'HA websocket (nur lesen)', entities: [...ents.values()].sort((a, b) => a.uid.localeCompare(b.uid)), states };
  fs.writeFileSync(out, JSON.stringify(res, null, 1));
  console.log(`${ents.size} Entitäten, ${Object.keys(states).length} Zustände → ${out}`);
  process.exit(0);
}
ws.onerror = (e) => {
  console.log('Websocket-Fehler', e.message ?? '');
  process.exit(2);
};
