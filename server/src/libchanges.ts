// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Hinweis „neue Geräte-Bibliothek“: Was hat sich an der Bibliothek zwischen der Version auf dem Gerät und
 * der mitgelieferten geändert, und betrifft es dieses Gerät? Nur dann lohnt sich ein Update.
 *
 * Jede App-Version hat hier einen Eintrag (auch einen leeren, wenn sich an der Bibliothek nur die Nummer
 * geändert hat oder nur neue Builds betroffen sind) – der Test vergleicht mit dem CHANGELOG.
 */
import { bundledVersion, eu868Band, hasBlocks, LORA_GW_OFFLINE_S, loraAirtimeMs, objectId } from './blocks.js';
import { listFirmware, type FirmwareMeta } from './build.js';
import { runtime } from './devstate.js';
import { tr } from './i18n.js';
import { getState, installedOf, listDevices, type DeviceDef, type FirmwareRef } from './store.js';
import { compareVersions } from './util.js';
import { watchSupport } from './watch.js';

interface Change {
  /** betrifft dieses Gerät? (ohne = alle) */
  only?: (d: DeviceDef) => boolean;
  text: () => string;
}

const esp32 = (d: DeviceDef) => d.board.fqbn.startsWith('esp32:');
const rp2040 = (d: DeviceDef) => d.board.fqbn.startsWith('rp2040:');
const gateway = (d: DeviceDef) => !!d.sketchyard?.lora_gateway;
const lora = (d: DeviceDef) => !!d.sketchyard?.lora || gateway(d);
const sleep = (d: DeviceDef) => !!d.sketchyard?.sleep;
const watch = (d: DeviceDef) => !watchSupport(d);
/**
 * Ist die Sendezeit bis auf die Befehls-Reserve verbraucht, fragt ein LoRa-Gerät das Gateway nur noch in diesem
 * Abstand ab (s, wie sy::reservePollMs in duty.h; Abfrage = 27 Byte). Infinity: keine Abfrage passt hinein.
 */
export function loraReservePollS(lo: NonNullable<NonNullable<DeviceDef['sketchyard']>['lora']>): number {
  const bw = Math.round(Number(lo.bandwidth ?? 125) * 1000);
  const band = eu868Band(Math.round(Number(lo.frequency ?? 869.525) * 1e6), bw);
  const cr = Number(String(lo.coding_rate ?? '4/6').trim().replace(/^4\//, ''));
  const air = loraAirtimeMs(27, Number(lo.spreading_factor ?? 7), bw, cr);
  const half = ((band?.dutyPermille ?? 10) * 3600 * Number(lo.cmd_reserve_pct ?? 20)) / 200;
  return half > air ? (3600 * air) / (half - air) : Infinity;
}
/** Immer waches LoRa-Gerät, dessen Abfragen für das Gateway zu selten waren (ab 90 % der Frist greift 1.1.3 ein). */
const loraSlowPoll = (d: DeviceDef) => {
  if (!d.sketchyard?.lora || sleep(d)) return false;
  const s = loraReservePollS(d.sketchyard.lora);
  return Number.isFinite(s) && s >= LORA_GW_OFFLINE_S * 0.9;
};

export const LIB_CHANGES: Record<string, Change[]> = {
  '1.3.0': [
    { only: gateway, text: () => tr('LoRa gateway: commands from Home Assistant are repeated until the device confirms them, and devices may ask for them every few seconds') },
    { only: (d) => !!d.sketchyard?.lora && !sleep(d), text: () => tr('LoRa: commands from Home Assistant arrive within seconds (the gateway needs 1.3.0 too)') },
    { only: gateway, text: () => tr('LoRa gateway: entries of a device no longer go missing after the gateway was flashed') },
  ],
  '1.2.0': [{ only: gateway, text: () => tr('LoRa gateway: node.loraGateway() tells the sketch which device was heard last, e.g. for a display') }],
  '1.1.3': [
    { only: (d) => sleep(d) && !!d.sketchyard?.lora && !!d.sketchyard?.ha, text: () => tr('LoRa with deep sleep: all Home Assistant entries arrive, even if one wake-up is too short for them') },
    { only: loraSlowPoll, text: () => tr('LoRa: the device no longer shows as offline in Home Assistant while its values wait for airtime') },
  ],
  '1.1.2': [
    { only: gateway, text: () => tr('LoRa gateway: at least 30 minutes between two requests for missing entries, also after a restart') },
    { only: watch, text: () => tr('SY_WATCH: the live table starts right after a restart of the device') },
  ],
  '1.1.1': [
    { only: gateway, text: () => tr('LoRa gateway: Home Assistant entries no longer go missing after a broker outage') },
    { only: (d) => sleep(d) && !!d.sketchyard?.ha, text: () => tr('Deep sleep: sending the Home Assistant entries again continues at the next wake-up') },
  ],
  '1.1.0': [
    { only: (d) => esp32(d) && !sleep(d) && !!d.sketchyard?.network, text: () => tr('ESP32: loop() keeps running while the broker is gone') },
    { only: lora, text: () => tr('LoRa: orphaned Home Assistant entries can be removed') },
    { text: () => tr('Persist: a variable created late with a key already in use no longer overwrites the other one') },
  ],
  '1.0.1': [], // nur Fehler beim Bauen (sleep, ST7735) – laufende Geräte nicht betroffen
  '1.0.0': [{ text: () => tr('Persist: two variables with the same key no longer overwrite each other') }],
  '0.26.2': [],
  '0.26.1': [],
  '0.26.0': [],
  '0.25.1': [{ only: (d) => /^esp32:esp32:nologo_esp32c3_super_mini(:|$)/.test(d.board.fqbn), text: () => tr('C3 SuperMini: transmit power 8.5 dBm by default, for a more stable WiFi') }],
  '0.25.0': [
    { only: rp2040, text: () => tr('Pico: connecting to the broker blocks for 2.5 s at most') },
    { text: () => tr('New functions for sketches, e.g. setHoldTime() and onMqttWait()') },
  ],
  '0.24.1': [],
  '0.24.0': [],
  '0.23.2': [],
  '0.23.1': [],
  '0.23.0': [
    { only: (d) => !!d.sketchyard?.ha, text: () => tr('Orphaned Home Assistant entries can be removed') },
    { only: (d) => /^esp32:esp32:wt32-eth01(:|$)/.test(d.board.fqbn), text: () => tr('WT32-ETH01: WiFi as fallback for Ethernet') },
  ],
  '0.22.0': [{ text: () => tr('Extension board over UART') }],
  '0.21.0': [{ only: watch, text: () => tr('SY_WATCH: watch variables live') }],
  '0.20.0': [
    { only: lora, text: () => tr('LoRa: network ID keeps neighbouring networks apart') },
    { only: (d) => !!d.sketchyard?.logs, text: () => tr('Logs of a network outage are sent afterwards') },
  ],
  '0.19.0': [{ text: () => tr('New modules for the pin table') }],
  '0.18.0': [{ only: (d) => esp32(d) || rp2040(d), text: () => tr('Second core: setup1() / loop1()') }],
};
/** Ältere Versionen stehen nicht einzeln in der Liste → Hinweis immer. */
export const LISTED_SINCE = '0.18.0';

export interface LibUpdate {
  from: string;
  to: string;
  /** Version steht fest in der Definition: ein Bau allein bringt die neue nicht, sie muss mitgewählt werden */
  pinned: boolean;
  changes: string[];
}

/**
 * Bibliothek, die auf dem Gerät läuft: gemeldet (Baustein status), solange danach nichts geflasht wurde,
 * sonst die der geflashten Firmware, sonst die zuletzt gemeldete.
 */
export function runningLib(o: { reported?: string; reportAt?: number; installed?: FirmwareRef; firmwareLib?: string; lastReported?: string }): string | undefined {
  if (o.reported && (!o.installed || (o.reportAt ?? 0) >= o.installed.at)) return o.reported;
  return o.firmwareLib ?? o.lastReported ?? o.reported;
}

/** Lohnt sich ein Update der Geräte-Bibliothek? running unbekannt → die in der Definition festgelegte. */
export function libUpdateOf(def: DeviceDef, running: string | undefined, bundled: string): LibUpdate | undefined {
  if (!hasBlocks(def)) return undefined;
  const fixed = def.sketchyard!.version === undefined ? undefined : String(def.sketchyard!.version);
  const from = running ?? fixed;
  if (!from || compareVersions(from, bundled) >= 0) return undefined;
  const changes = Object.entries(LIB_CHANGES)
    .filter(([v]) => compareVersions(v, from) > 0 && compareVersions(v, bundled) <= 0)
    .sort(([a], [b]) => compareVersions(b, a))
    .flatMap(([, list]) => list.filter((c) => !c.only || c.only(def)).map((c) => c.text()));
  if (!changes.length && compareVersions(from, LISTED_SINCE) >= 0) return undefined;
  return { from, to: bundled, pinned: !!fixed && compareVersions(fixed, bundled) < 0, changes };
}

/** Geräte mit lora.network bekommen die Funkwerte vom Gateway (wie beim Bauen in blocks.ts). */
async function withGatewayRadio(def: DeviceDef): Promise<DeviceDef> {
  const lo = def.sketchyard?.lora;
  if (!lo?.network) return def;
  const id = objectId(String(lo.network));
  const g = (await listDevices()).find((e) => e.def && objectId(e.def.name) === id)?.def?.sketchyard?.lora_gateway;
  if (!g) return def;
  const { frequency, bandwidth, spreading_factor, coding_rate } = g;
  return { ...def, sketchyard: { ...def.sketchyard, lora: { ...lo, frequency, bandwidth, spreading_factor, coding_rate } } };
}

/** Hinweis für ein Gerät mit allem, was die App über seinen Stand weiß. */
export async function libUpdateFor(def: DeviceDef, firmwares?: FirmwareMeta[]): Promise<LibUpdate | undefined> {
  if (!hasBlocks(def)) return undefined;
  const st = (await getState())[def.name];
  const installed = installedOf(st);
  const rt = runtime.get(def.name);
  const fw = installed ? (firmwares ?? (await listFirmware(def.name))).find((f) => f.id === installed.id) : undefined;
  const running = runningLib({ reported: rt?.report?.lib, reportAt: rt?.reportAt, installed, firmwareLib: fw?.lib, lastReported: st?.lib });
  return libUpdateOf(await withGatewayRadio(def), running, await bundledVersion());
}
