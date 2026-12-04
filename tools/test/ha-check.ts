// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Prüft den Baustein ha eines Geräts am Broker – so, wie Home Assistant es sieht.
//   npx tsx tools/test/ha-check.ts <mqtt://host:port> <sketchyard-id> [--restart] [--quick]
//   Zugang: Umgebung MQTT_USER / MQTT_PASS (optional).
// Ablauf: Discovery einsammeln und prüfen → Zustände da? → Befehle (wie HA) → Zustand kommt zurück
// → mit --restart: Neustart-Befehl, danach Discovery neu, wiederhergestellte Werte da?
import mqtt from 'mqtt';

const [url, id] = process.argv.slice(2);
const doRestart = process.argv.includes('--restart');
if (!url || !id) {
  console.log('npx tsx tools/test/ha-check.ts <mqtt://host:port> <sketchyard-id> [--restart]');
  process.exit(2);
}
const base = `sketchyard/${id}`;
const c = mqtt.connect(url, { clientId: `sketchyard-hacheck-${process.pid}`, username: process.env.MQTT_USER, password: process.env.MQTT_PASS, reconnectPeriod: 1000 });

interface Cfg {
  topic: string;
  comp: string;
  key: string;
  p: Record<string, unknown>;
}
const configs = new Map<string, Cfg>(); // Discovery-Topic → Inhalt
const states = new Map<string, string>(); // Topic → letzter Wert
const seen: { t: string; v: string; at: number }[] = [];
let fails = 0;
const ok = (m: string) => console.log(`  ✔ ${m}`);
const bad = (m: string) => {
  fails++;
  console.log(`  ✖ ${m}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

c.on('message', (t, buf) => {
  const v = buf.toString();
  seen.push({ t, v, at: Date.now() });
  if (t.startsWith('homeassistant/') && t.endsWith('/config')) {
    if (!v) return void configs.delete(t);
    try {
      const p = JSON.parse(v) as Record<string, unknown>;
      const parts = t.split('/');
      // nur Entitäten dieses Geräts (Topics unter sketchyard/<id>/ha)
      if (typeof p['~'] === 'string' && (p['~'] as string).startsWith(`${base}/ha/`)) configs.set(t, { topic: t, comp: parts[1], key: parts[3], p });
    } catch {
      bad(`Discovery ist kein JSON: ${t}`);
    }
  } else states.set(t, v);
});

const exp = (cfg: Cfg, k: string) => {
  const v = cfg.p[k];
  return typeof v === 'string' ? v.replace(/^~/, cfg.p['~'] as string) : undefined;
};
async function waitFor(pred: () => boolean, ms: number) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (pred()) return true;
    await sleep(100);
  }
  return pred();
}
const stateOf = (cfg: Cfg, k = 'state_topic') => states.get(exp(cfg, k) ?? '');

// Pflichtfelder je Typ (Auszug aus der HA-Doku MQTT-Discovery)
const NEED: Record<string, string[]> = {
  sensor: ['state_topic'],
  binary_sensor: ['state_topic'],
  switch: ['command_topic'],
  button: ['command_topic'],
  number: ['command_topic', 'min', 'max', 'step'],
  select: ['command_topic', 'options'],
  text: ['command_topic'],
  light: ['command_topic'],
  cover: ['command_topic'],
  fan: ['command_topic'],
  climate: ['mode_command_topic', 'modes'],
  lock: ['command_topic'],
  scene: ['command_topic'],
  event: ['state_topic', 'event_types'],
  device_automation: ['automation_type', 'topic', 'type', 'subtype'],
  tag: ['topic'],
};

function checkConfig(cfg: Cfg) {
  const p = cfg.p;
  const errs: string[] = [];
  for (const k of NEED[cfg.comp] ?? ['?unbekannter Typ']) if (p[k] === undefined) errs.push(`fehlt ${k}`);
  const dev = p.device as { identifiers?: string[]; name?: string } | undefined;
  if (!dev?.identifiers?.length) errs.push('device.identifiers fehlt');
  const hasUid = !['device_automation', 'tag'].includes(cfg.comp);
  if (hasUid) {
    if (!p.unique_id) errs.push('unique_id fehlt');
    else if (!String(p.unique_id).endsWith(`_${cfg.key}`) && !process.argv.includes('--free-ids')) errs.push(`unique_id ${p.unique_id} passt nicht zum Schlüssel`);
    if (!p.name) errs.push('name fehlt');
    if (!p.availability_topic && !p.availability) errs.push('Verfügbarkeit fehlt');
  }
  for (const [k, v] of Object.entries(p)) if (k.endsWith('_topic') && typeof v === 'string' && !v.startsWith('~/') && !v.startsWith('sketchyard/')) errs.push(`${k} unerwartet: ${v}`);
  return errs;
}

async function collect(label: string) {
  configs.clear();
  states.clear();
  c.unsubscribe(['homeassistant/#', `${base}/#`]);
  await sleep(300);
  c.subscribe(['homeassistant/#', `${base}/#`]);
  await waitFor(() => configs.size > 0, 15000);
  let n = -1;
  while (n !== configs.size) {
    n = configs.size;
    await sleep(2500);
  }
  console.log(`\n${label}: ${configs.size} Entitäten`);
}

function report() {
  const byComp = new Map<string, number>();
  for (const cfg of configs.values()) {
    byComp.set(cfg.comp, (byComp.get(cfg.comp) ?? 0) + 1);
    const e = checkConfig(cfg);
    if (e.length) bad(`${cfg.comp}/${cfg.key}: ${e.join(', ')}`);
  }
  ok(`Discovery-Typen: ${[...byComp].map(([k, v]) => `${k}×${v}`).join(' ')}`);
  // Zustände (Typen ohne Zustand ausgenommen)
  const missing: string[] = [];
  for (const cfg of configs.values()) {
    if (['button', 'scene', 'event', 'device_automation', 'tag'].includes(cfg.comp)) continue;
    const k = cfg.comp === 'climate' ? 'mode_state_topic' : 'state_topic';
    if (stateOf(cfg, k) === undefined) missing.push(`${cfg.comp}/${cfg.key}`);
  }
  if (missing.length) console.log(`  · ohne Zustand (noch kein Wert gesetzt): ${missing.join(', ')}`);
  const avail = states.get(`${base}/dev/avail`);
  if (avail === 'online') ok('Gerät online (LWT)');
  else bad(`Verfügbarkeit des Geräts: ${avail}`);
}

const find = (comp: string, key?: string) => [...configs.values()].find((x) => x.comp === comp && (!key || x.key === key));

/** Befehl wie HA senden und prüfen, ob der Zustand zurückkommt. */
async function cmd(comp: string, key: string, topicKey: string, payload: string, stateKey: string | null, expect: string | ((v?: string) => boolean)) {
  const cfg = find(comp, key);
  if (!cfg) return bad(`${comp}/${key} nicht gefunden`);
  const t = exp(cfg, topicKey);
  if (!t) return bad(`${comp}/${key}: ${topicKey} fehlt`);
  const before = Date.now();
  c.publish(t, payload);
  if (!stateKey) {
    // Befehl ohne Zustand → im Log des Geräts suchen
    const got = await waitFor(() => seen.some((s) => s.at >= before && s.t === `${base}/dev/log` && (typeof expect === 'string' ? s.v.includes(expect) : expect(s.v))), 5000);
    return got ? ok(`${comp}/${key}: ${payload} → Log`) : bad(`${comp}/${key}: ${payload} → keine Reaktion im Log`);
  }
  const st = exp(cfg, stateKey)!;
  const match = (v?: string) => (typeof expect === 'string' ? v === expect : expect(v));
  // Neue Meldung oder unveränderter Zustand (das Gerät sendet nur bei Änderung)
  const got = await waitFor(() => match(states.get(st)) && Date.now() - before > 800, comp === 'cover' ? 15000 : 5000);
  got ? ok(`${comp}/${key}: ${payload} → ${states.get(st)}`) : bad(`${comp}/${key}: ${payload} → Zustand ${states.get(st)} (erwartet ${typeof expect === 'string' ? expect : 'Bedingung'})`);
}

async function commands() {
  console.log('\nBefehle wie aus HA:');
  await cmd('switch', 'relais', 'command_topic', 'ON', 'state_topic', 'ON');
  await cmd('switch', 'relais', 'command_topic', 'OFF', 'state_topic', 'OFF');
  await cmd('number', 'sollwert', 'command_topic', '22.5', 'state_topic', (v) => Number(v) === 22.5);
  await cmd('select', 'betriebsart', 'command_topic', 'Kühlen', 'state_topic', 'Kühlen');
  await cmd('text', 'notiz', 'command_topic', 'Hallo Welt', 'state_topic', 'Hallo Welt');
  await cmd('light', 'licht', 'command_topic', 'ON', 'state_topic', 'ON');
  await cmd('light', 'licht', 'brightness_command_topic', '128', 'brightness_state_topic', '128');
  await cmd('light', 'licht', 'color_temp_command_topic', '370', 'color_temp_state_topic', '370');
  await cmd('light', 'licht', 'rgb_command_topic', '255,0,64', 'rgb_state_topic', '255,0,64');
  await cmd('fan', 'luefter', 'command_topic', 'ON', 'state_topic', 'ON');
  await cmd('fan', 'luefter', 'percentage_command_topic', '2', 'percentage_state_topic', '2');
  await cmd('fan', 'luefter', 'oscillation_command_topic', 'oscillate_on', 'oscillation_state_topic', 'oscillate_on');
  await cmd('climate', 'heizung', 'temperature_command_topic', '23.5', 'temperature_state_topic', (v) => Number(v) === 23.5);
  await cmd('climate', 'heizung', 'mode_command_topic', 'auto', 'mode_state_topic', 'auto');
  await cmd('lock', 'schloss', 'command_topic', 'UNLOCK', 'state_topic', 'UNLOCKED');
  await cmd('lock', 'schloss', 'command_topic', 'LOCK', 'state_topic', 'LOCKED');
  await cmd('cover', 'rollladen', 'set_position_topic', '40', 'position_topic', '40');
  if (find('cover', 'rollladen')?.p.tilt_command_topic) await cmd('cover', 'rollladen', 'tilt_command_topic', '30', 'tilt_status_topic', '30');
  await cmd('button', 'taster', 'command_topic', 'PRESS', null, 'Taster');
  await cmd('scene', 'szene', 'command_topic', 'ON', null, 'Szene');
  // Ereignis/Auslöser kommen vom Gerät (alle 2 min) – nur Discovery geprüft
  await buttonEvents();
}

/** Standard-Tastenereignisse (HA 2026.12): Alles-Demo drückt jede Minute doppelt (s 10) und hält (s 30). */
async function buttonEvents() {
  const cfg = find('event', 'wandtaster');
  if (!cfg) return;
  const types = (cfg.p.event_types as string[]) ?? [];
  const std = ['press_start', 'press_end', 'long_press_start', 'long_press_end', 'single_press', 'multi_press'];
  cfg.p.device_class === 'button' && std.every((t) => types.includes(t))
    ? ok(`event/wandtaster: device_class button, Typen ${types.join(', ')}`)
    : bad(`event/wandtaster: device_class ${cfg.p.device_class}, Typen ${types.join(', ')}`);
  const st = exp(cfg, 'state_topic')!;
  const t0 = Date.now();
  console.log('  · warte auf Doppeldruck und Halten (bis 65 s) …');
  const evs = () => seen.filter((s) => s.at >= t0 && s.t === st).map((s) => JSON.parse(s.v) as { event_type: string; press_count?: number });
  const seq = () => evs().map((e) => e.event_type + (e.press_count ? `:${e.press_count}` : '')).join(',');
  const dbl = 'press_start,press_end,press_start,press_end,multi_press:2';
  const hold = 'press_start,long_press_start,long_press_end';
  await waitFor(() => seq().includes(dbl) && seq().includes(hold), 65000);
  seq().includes(dbl) ? ok(`Doppeldruck: ${dbl}`) : bad(`Doppeldruck nicht erkannt: ${seq()}`);
  seq().includes(hold) ? ok(`Halten: ${hold}`) : bad(`Halten nicht erkannt: ${seq()}`);
}

async function restart() {
  console.log('\nNeustart des Geräts (Befehl restart) …');
  c.publish(`${base}/dev/cmd`, 'restart');
  await waitFor(() => states.get(`${base}/dev/avail`) === 'offline' || seen.some((s) => s.t === `${base}/dev/avail` && s.v === 'offline'), 20000);
  // Gerät braucht OTA-Fenster (30 s) + Verbindung
  const t0 = Date.now();
  await waitFor(() => seen.some((s) => s.at > t0 && s.t.startsWith('homeassistant/') && s.t.endsWith('/config') && s.v.includes(`${base}/ha/`)), 120000);
  await collect('Nach dem Neustart');
  report();
  const want: [string, string, string, (v?: string) => boolean][] = [
    ['switch', 'relais', 'state_topic', (v) => v === 'OFF'],
    ['number', 'sollwert', 'state_topic', (v) => Number(v) === 22.5],
    ['select', 'betriebsart', 'state_topic', (v) => v === 'Kühlen'],
    ['text', 'notiz', 'state_topic', (v) => v === 'Hallo Welt'],
  ];
  for (const [comp, key, k, f] of want) {
    const cfg = find(comp, key);
    const v = cfg && stateOf(cfg, k);
    f(v) ? ok(`wiederhergestellt ${comp}/${key} = ${v}`) : bad(`nicht wiederhergestellt ${comp}/${key} = ${v}`);
  }
}

c.on('connect', async () => {
  if ((c as unknown as { started?: boolean }).started) return;
  (c as unknown as { started?: boolean }).started = true;
  await collect('Discovery');
  report();
  if (process.argv.includes('--birth')) {
    // HA neu gestartet: HA sendet homeassistant/status = online → Gerät meldet alles neu
    const t0 = Date.now();
    c.publish('homeassistant/status', 'online');
    await sleep(15000);
    const again = new Set(seen.filter((s) => s.at >= t0 && s.t.endsWith('/config') && s.v.includes(`${base}/ha/`)).map((s) => s.t));
    // Discovery, die das Gerät nicht mehr kennt (alte Entitäten auf dem Broker), zählt nicht
    const stale = [...configs.keys()].filter((t) => !again.has(t));
    again.size >= configs.size - stale.length && again.size > 0
      ? ok(`HA-Neustart: ${again.size} Discovery-Meldungen neu gesendet${stale.length ? ` (${stale.length} alte auf dem Broker, vom Gerät nicht mehr gemeldet: ${stale.map((t) => t.split('/')[3]).join(', ')})` : ''}`)
      : bad(`HA-Neustart: ${again.size} von ${configs.size} neu gesendet`);
  }
  if (!process.argv.includes('--quick')) await commands();
  if (doRestart) await restart();
  console.log(fails ? `\n${fails} Fehler` : '\nalles in Ordnung');
  c.end();
  process.exit(fails ? 1 : 0);
});
c.on('error', (e) => {
  console.log(`MQTT: ${e.message}`);
  process.exit(2);
});
