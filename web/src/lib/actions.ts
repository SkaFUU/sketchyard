// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Gerätaktionen, überall gleich: Bauen, per OTA/USB flashen – mit Schutz-Bestätigung.
import { enc, fwDate, patch, post } from './api';
import { ask, confirmBox, confirmProtected } from './dialog.svelte';
import { tryDo } from './toast.svelte';
import { t } from './i18n.svelte';

export interface DevRef {
  name: string;
  host?: string;
  /** ota.host leer: IP, die das Gerät gerade per MQTT meldet (Ersatz, sichtbar als „Adresse aus Status“) */
  hostState?: string;
  protected: boolean;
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

export async function buildDevice(name: string) {
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(name)}/build`)))?.job;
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
  // ota.host leer: die IP meldet das Gerät selbst – ausdrücklich bestätigen lassen; der Server flasht nur an genau diese
  let expectHost: string | undefined;
  if (!host && d.hostState) {
    const ip = d.hostState;
    const r = await ask({
      title,
      message: t('“{device}” has no fixed address. The device itself currently reports {ip} – this address is not entered anywhere. Flash {what} to {ip} now? The device restarts afterwards.', { device: d.name, ip, what: what(fw) }),
      ok: t('Flash to {ip}', { ip }),
      alt: t('Save address permanently and flash'),
    });
    if (r === null) return;
    // geschützt: erst den Namen bestätigen lassen – bei Abbruch wird auch nichts gespeichert
    let confirm: string | undefined;
    if (d.protected) {
      const n = await confirmProtected(d.name, title);
      if (n === null) return;
      confirm = n;
    }
    if (r === 'alt') {
      if (!(await tryDo(() => patch(`api/devices/${enc(d.name)}/ota`, { host: ip }), t('Address saved: {ip}', { ip })))) return;
      await onsaved?.();
    } else expectHost = ip;
    return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/flash`, { firmware: fw?.id, confirm, expectHost })))?.job;
  }
  const c = await confirmFlash(d, title, t('Flash {what} over the air to “{device}” ({host})? The device restarts afterwards.', { what: what(fw), device: d.name, host: host ?? '' }));
  if (!c) return;
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/flash`, { firmware: fw?.id, ...c })))?.job;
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

export async function flashUsb(d: DevRef, port: string, fw?: FwRef) {
  const c = await confirmFlash(d, t('Flash over USB'), t('Flash {what} over USB ({port}) to “{device}”?', { what: what(fw), port, device: d.name }));
  if (!c) return;
  localStorage.setItem(`sketchyard.usb.${d.name}`, port);
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/usb-flash`, { port, firmware: fw?.id, ...c })))?.job;
}
