// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Gerätaktionen, überall gleich: Bauen, per OTA/USB flashen – mit Schutz-Bestätigung.
import { del, enc, fwDate, get, patch, post } from './api';
import { offerEsphome } from './esphome';
import { ask, askText, confirmBox, confirmProtected } from './dialog.svelte';
import { toast, tryDo } from './toast.svelte';
import { t } from './i18n.svelte';
import { live } from './live.svelte';

/** Projektliste ⋯ → „Löschen …“ (Projekt ohne Gerät). Nutzt ein Gerät das Projekt, erklärt ein Hinweis den Weg übers Gerät.
 *  Liefert true, wenn gelöscht. 0.24: kein Namen-Eintippen mehr. */
export async function deleteProject(project: string, devices: string[]) {
  if (devices.length) {
    await ask({
      title: t('Delete project'),
      message: t('“{name}” is still used by {list}. Delete the device instead: ⋯ on the device → Delete. That also removes the project.', { name: project, list: devices.join(', ') }),
      ok: 'OK',
    });
    return false;
  }
  if (!(await confirmBox(t('Delete project'), t('Delete project “{name}” with all its files? This cannot be undone.', { name: project }), t('Delete'), true))) return false;
  return !!(await tryDo(() => del(`api/projects/${enc(project)}`), t('Project “{name}” deleted', { name: project })));
}

/** ⋯ → „Löschen …“ (0.24, wie ESPHome): Gerät + eigene HA-Einträge + Projekt in einem Schritt.
 *  Nutzt ein anderes Gerät das Projekt, bleibt es (Server: withProject, kein stilles Kaskadieren). Firmware am Controller bleibt.
 *  Liefert true, wenn gelöscht. */
export async function deleteDevice(d: { name: string; project?: string; protected?: boolean }) {
  const projs = d.project ? ((await tryDo(() => get<{ name: string; devices: string[] }[]>('api/projects'))) ?? []) : [];
  const others = (projs.find((p) => p.name === d.project)?.devices ?? []).filter((u) => u !== d.name);
  let msg = d.project && !others.length
    ? t('Delete “{name}”? Removes the device, its update entry in Home Assistant and project “{project}”. The firmware on the controller stays and keeps sending its own values to Home Assistant.', { name: d.name, project: d.project })
    : t('Delete “{name}”? Removes the device and its update entry in Home Assistant. The firmware on the controller stays and keeps sending its own values to Home Assistant.', { name: d.name });
  if (d.project && others.length) msg += '\n\n' + t('Project “{project}” stays, it is still used by {list}.', { project: d.project, list: others.join(', ') });
  if (d.protected) msg += '\n\n' + t('Caution: “{name}” is marked as protected (e.g. blinds, roof or heating). Sketchyard no longer manages it afterwards; updates and flashing only after creating it again.', { name: d.name });
  if (!(await confirmBox(t('Delete'), msg, t('Delete'), true))) return false;
  const r = await tryDo(() => del<{ projectDeleted?: string }>(`api/devices/${enc(d.name)}`, { withProject: true }));
  if (!r) return false;
  toast(r.projectDeleted ? t('“{name}” and project deleted', { name: d.name }) : t('Device deleted'));
  return true;
}

/** ⋯ → „Umbenennen …“ (1.1): nur der Anzeigename; der Gerätename bleibt. true = geändert */
export async function renameDevice(d: { name: string; friendlyName?: string }) {
  const v = await askText(t('Change display name'), t('Display name (empty = device name)'), d.friendlyName ?? d.name,
    t('Only the name shown in Sketchyard changes. The device name “{name}” stays – Home Assistant, MQTT topics and the firmware are not affected.', { name: d.name }));
  if (v === null) return false;
  return !!(await tryDo(() => patch(`api/devices/${enc(d.name)}/friendly-name`, { friendlyName: v }), t('Display name changed')));
}

/** ⋯ → „Build-Dateien leeren …“ (1.1): nur der Zwischenstand, gespeicherte Firmware bleibt */
export async function clearBuildFiles(d: { name: string }) {
  const title = t('Clear build files');
  if (!(await confirmBox(title, t('Delete the build files of “{name}”? The next build compiles everything again and takes longer. Saved firmware versions stay, going back still works.', { name: d.name }), t('Clear')))) return;
  const r = await tryDo(() => del<{ bytes: number }>(`api/devices/${enc(d.name)}/build-files`));
  if (r) toast(t('Build files cleared ({mb} MB)', { mb: Math.round(r.bytes / 1048576) }));
}

export interface DevRef {
  name: string;
  fqbn?: string;
  host?: string;
  /** ota.host leer: IP, die das Gerät gerade per MQTT meldet (Ersatz, sichtbar als „Adresse aus Status“) */
  hostState?: string;
  protected: boolean;
  lastFlash?: { esphome?: boolean };
}

/** Adresse fürs OTA: ota.host (getrimmt wie auf dem Server), sonst die gemeldete IP. */
export const otaAddr = (d: { host?: string; hostState?: string }) => d.host?.trim() || d.hostState || '';
/** Anzeige der Ersatzadresse */
export const stateAddrText = (ip: string) => t('Address from status: {ip}', { ip });
export interface FwRef {
  id: string;
  version?: string;
}

const what = (fw?: FwRef) => (fw ? t('firmware from {date}', { date: fwDate(fw.id) }) + (fw.version ? ` (v${fw.version})` : '') : t('the latest firmware'));

/** lib: mit der mitgelieferten Geräte-Bibliothek bauen und sie bei Erfolg für das Gerät festlegen */
export async function buildDevice(name: string, lib = false) {
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(name)}/build`, lib ? { lib } : undefined)))?.job;
}

/** Bestätigung holen: geschützt → Namen eintippen, sonst einfache Rückfrage. undefined = abgebrochen. */
async function confirmFlash(d: DevRef, title: string, text: string): Promise<{ confirm?: string } | undefined> {
  if (d.protected) {
    const n = await confirmProtected(d.name, title);
    return n === null ? undefined : { confirm: n };
  }
  return (await confirmBox(title, text, t('Flash'))) ? {} : undefined;
}

/** onsaved: nach „Adresse fest übernehmen“ (ota.host gespeichert) – Aufrufer frischt seine Gerätedaten auf. */
export async function flashOta(d: DevRef, fw?: FwRef, onsaved?: () => unknown) {
  const host = d.host?.trim();
  const title = t('Flash over the air');
  // 0.26.1: freiwillig das bisherige OTA-Passwort (falls auf dem Gerät noch ein anderes gilt); leer = ignoriert
  let oldPassword: string | undefined;
  const secret = { label: t('Previous OTA password (only if changed)'), set: (v: string) => (oldPassword = v) };
  // 1.2: Umstieg von ESPHome – nur anbieten, wenn dort noch ESPHome laufen kann
  let esphome: boolean | undefined;
  const check = !offerEsphome(d, live.runtime[d.name]) ? undefined : {
    label: t('ESPHome is still running on the device'),
    hint: t('Sketchyard replaces ESPHome. WiFi and MQTT must be correct in this device definition. The old Home Assistant entries of ESPHome are not taken over.'),
    secretLabel: t('OTA password of ESPHome (empty if none)'),
    set: (on: boolean) => (esphome = on || undefined),
  };
  // ota.host leer: die IP meldet das Gerät selbst – ausdrücklich bestätigen lassen; der Server flasht nur an genau diese
  let expectHost: string | undefined;
  if (!host && d.hostState) {
    const ip = d.hostState;
    const r = await ask({
      title,
      message: t('“{device}” has no fixed address. The device itself currently reports {ip} – this address is not entered anywhere. Flash {what} to {ip} now? The device restarts afterwards.', { device: d.name, ip, what: what(fw) }),
      ok: t('Flash to {ip}', { ip }),
      alt: t('Save address permanently and flash'),
      secret: d.protected ? undefined : secret,
      check: d.protected ? undefined : check,
    });
    if (r === null) return;
    // geschützt: erst den Namen bestätigen lassen – bei Abbruch wird auch nichts gespeichert
    let confirm: string | undefined;
    if (d.protected) {
      const n = await confirmProtected(d.name, title, secret, check);
      if (n === null) return;
      confirm = n;
    }
    if (r === 'alt') {
      if (!(await tryDo(() => patch(`api/devices/${enc(d.name)}/ota`, { host: ip }), t('Address saved: {ip}', { ip })))) return;
      await onsaved?.();
    } else expectHost = ip;
    return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/flash`, { firmware: fw?.id, confirm, expectHost, oldPassword, esphome })))?.job;
  }
  const text = t('Flash {what} over the air to “{device}” ({host})? The device restarts afterwards.', { what: what(fw), device: d.name, host: host ?? '' });
  let c: { confirm?: string } | undefined;
  if (d.protected) {
    const n = await confirmProtected(d.name, title, secret, check);
    if (n === null) return;
    c = { confirm: n };
  } else {
    if ((await ask({ title, message: text, ok: t('Flash'), secret, check })) === null) return;
    c = {};
  }
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/flash`, { firmware: fw?.id, ...c, oldPassword, esphome })))?.job;
}

const CMD_TEXT = {
  restart: ['Restart', 'Restart “{device}”? Outputs are set again during the restart.'],
  normal: ['Start normally', '“{device}” leaves safe mode and restarts with your own code?'],
  safe: ['Safe mode', 'Restart “{device}” in safe mode (only network, status, OTA – your own code does not run)?'],
  wifi_forget: ['Forget stored WiFi', '“{device}” forgets the WiFi entered on the device and connects to the one from the definition again (restarts for that)? If that one is wrong, the fallback hotspot comes up.'],
} as const;

/** Befehl an ein Gerät mit Baustein status. Geschützt: Namen eintippen. */
export async function deviceCommand(d: DevRef, cmd: keyof typeof CMD_TEXT) {
  const title = t(CMD_TEXT[cmd][0]);
  const text = t(CMD_TEXT[cmd][1], { device: d.name });
  let confirm: string | undefined;
  if (d.protected) {
    const n = await confirmProtected(d.name, title);
    if (n === null) return false;
    confirm = n;
  } else if (!(await confirmBox(title, text, title))) return false;
  return !!(await tryDo(() => post(`api/devices/${enc(d.name)}/command`, { cmd, confirm }), t('{title}: sent to {device}', { title, device: d.name })));
}

/** 0.23: verwaiste HA-Einträge (gelöschte Pin-Zeilen): Vorschau, dann entfernen. */
export async function cleanHaOrphans(d: DevRef) {
  const r = await tryDo(() => get<{ known: boolean; orphans: string[] }>(`api/devices/${enc(d.name)}/ha-orphans`));
  if (!r) return;
  const title = t('Remove orphaned entries');
  if (!r.known) return void (await confirmBox(title, t('“{device}” has not reported its entity list yet – it needs firmware with library 0.23 or newer and a connection to MQTT.', { device: d.name })));
  if (!r.orphans.length) return void (await confirmBox(title, t('No orphaned Home Assistant entries for “{device}”.', { device: d.name })));
  const list = r.orphans.map((x) => '• ' + x.split('/').slice(1, 4).join('/')).join('\n');
  const msg = t('These {n} entries in Home Assistant belong to “{device}”, but the device no longer has them (e.g. deleted pin rows). Remove them?', { n: r.orphans.length, device: d.name });
  if (!(await confirmBox(title, `${msg}\n\n${list}`, t('Remove'), true))) return;
  let confirm: string | undefined;
  if (d.protected) {
    const n = await confirmProtected(d.name, title);
    if (n === null) return;
    confirm = n;
  }
  const done = await tryDo(() => post<{ removed: string[] }>(`api/devices/${enc(d.name)}/ha-orphans`, { topics: r.orphans, confirm }));
  if (done) toast(t('{n} entries removed', { n: done.removed.length }));
}

/** 0.25: alte gehaltene Topics nach der Migration (z. B. ArduinoHA): Präfix eingeben, Vorschau, entfernen. */
export async function cleanLegacyTopics(d: DevRef) {
  const title = t('Remove old topics');
  const key = `sketchyard.legacy.${d.name}`;
  const base = await askText(title, t('Old topic prefix'), localStorage.getItem(key) ?? 'aha/', t('Retained messages of the old firmware, e.g. ArduinoHA “aha/<device>”. Remove them only when the new firmware runs well – until then the old firmware can still go back.'));
  if (!base) return;
  localStorage.setItem(key, base.trim());
  const r = await tryDo(() => get<{ topics: string[] }>(`api/devices/${enc(d.name)}/legacy-topics?base=${enc(base.trim())}`));
  if (!r) return;
  if (!r.topics.length) return void (await confirmBox(title, t('No retained messages under “{base}”.', { base: base.trim() })));
  const more = r.topics.length > 30 ? `\n… +${r.topics.length - 30}` : '';
  const list = r.topics.slice(0, 30).map((x) => '• ' + x).join('\n') + more;
  const msg = t('Remove these {n} retained messages from the broker? Home Assistant entities of “{device}” are not affected.', { n: r.topics.length, device: d.name });
  if (!(await confirmBox(title, `${msg}\n\n${list}`, t('Remove'), true))) return;
  let confirm: string | undefined;
  if (d.protected) {
    const n = await confirmProtected(d.name, title);
    if (n === null) return;
    confirm = n;
  }
  const done = await tryDo(() => post<{ removed: string[] }>(`api/devices/${enc(d.name)}/legacy-topics`, { base: base.trim(), topics: r.topics, confirm }));
  if (done) toast(t('{n} entries removed', { n: done.removed.length }));
}

export async function flashUsb(d: DevRef, port: string, fw?: FwRef) {
  const c = await confirmFlash(d, t('Flash over USB'), t('Flash {what} over USB ({port}) to “{device}”?', { what: what(fw), port, device: d.name }));
  if (!c) return;
  localStorage.setItem(`sketchyard.usb.${d.name}`, port);
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/usb-flash`, { port, firmware: fw?.id, ...c })))?.job;
}
