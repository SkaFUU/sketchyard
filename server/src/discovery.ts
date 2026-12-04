// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { EventEmitter } from 'node:events';
import net from 'node:net';
import dns from 'node:dns/promises';
import mdnsFactory from 'multicast-dns';
import { run } from './util.js';
import { listDevices } from './store.js';
import { setMdnsVersion } from './devstate.js';

/*
 * Gerätesuche: ArduinoOTA meldet sich per mDNS als _arduino._tcp. Zusätzlich Ping auf die
 * OTA-Adresse jedes Geräts. Ergebnis: online/offline, IP.
 */

export interface Found {
  instance: string;
  host?: string;
  ip?: string;
  port?: number;
  txt: Record<string, string>;
  lastSeen: number;
}
export interface DeviceStatus {
  online: boolean;
  ip?: string;
  via?: 'ping' | 'mdns';
  checkedAt: number;
  lastOnline?: number;
}

const SERVICE = '_arduino._tcp.local';
export const found = new Map<string, Found>();
export const status = new Map<string, DeviceStatus>();
export const events = new EventEmitter();

let mdns: ReturnType<typeof mdnsFactory> | null = null;

function startMdns() {
  try {
    mdns = mdnsFactory();
  } catch (e) {
    console.warn('mDNS not available:', (e as Error).message);
    return;
  }
  mdns.on('error', (e: Error) => console.warn('mDNS:', e.message));
  mdns.on('response', (res) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const all = [...(res.answers ?? []), ...(res.additionals ?? [])] as any[];
    const ptrs = all.filter((a) => a.type === 'PTR' && a.name === SERVICE).map((a) => String(a.data));
    for (const inst of ptrs) {
      const f: Found = found.get(inst) ?? { instance: inst, txt: {}, lastSeen: 0 };
      f.lastSeen = Date.now();
      for (const a of all) {
        if (a.type === 'SRV' && a.name === inst) {
          f.host = (a.data as { target: string }).target;
          f.port = (a.data as { port: number }).port;
        }
        if (a.type === 'TXT' && a.name === inst) {
          for (const b of a.data as Buffer[]) {
            const s = b.toString();
            const i = s.indexOf('=');
            if (i > 0) f.txt[s.slice(0, i)] = s.slice(i + 1);
          }
        }
      }
      for (const a of all) if (a.type === 'A' && f.host && a.name === f.host) f.ip = String(a.data);
      found.set(inst, f);
    }
  });
}

function query() {
  mdns?.query({ questions: [{ name: SERVICE, type: 'PTR' }] });
}

export async function ping(host: string): Promise<boolean> {
  const args = process.platform === 'win32' ? ['-n', '1', '-w', '1500', host] : ['-c', '1', '-W', '2', host];
  try {
    const r = await run('ping', args);
    return /ttl=/i.test(r.out); // Windows liefert auch bei „nicht erreichbar“ Code 0 → auf TTL prüfen
  } catch {
    return false;
  }
}

/** Host → IP: direkt, per mDNS-Fund (*.local) oder DNS. */
export async function resolveHost(host: string): Promise<string | undefined> {
  if (net.isIP(host)) return host;
  const h = host.replace(/\.$/, '').toLowerCase();
  for (const f of found.values()) if (f.ip && (f.host?.replace(/\.$/, '').toLowerCase() === h || f.instance.toLowerCase().startsWith(h.replace(/\.local$/, '') + '.'))) return f.ip;
  try {
    return (await dns.lookup(host, { family: 4 })).address;
  } catch {
    return undefined;
  }
}

async function checkAll() {
  const devs = (await listDevices()).map((d) => d.def).filter((d) => !!d);
  await Promise.all(
    devs.map(async (d) => {
      const host = d!.ota?.host;
      const prev = status.get(d!.name);
      if (!host) {
        status.set(d!.name, { online: false, checkedAt: Date.now() });
        return;
      }
      const ip = await resolveHost(host);
      const hit = [...found.values()].find((f) => (f.ip === ip || f.host?.replace(/\.$/, '') === host) && Date.now() - f.lastSeen < 120000);
      const viaMdns = !!hit;
      // Geräte mit Sketchyard-Bibliothek (ESP) melden ihre Version im mDNS-TXT-Eintrag
      if (hit?.txt.sy_version) setMdnsVersion(d!.name, hit.txt.sy_version);
      const ok = ip ? await ping(ip) : false;
      const online = ok || viaMdns;
      const st: DeviceStatus = { online, ip, via: ok ? 'ping' : viaMdns ? 'mdns' : undefined, checkedAt: Date.now(), lastOnline: online ? Date.now() : prev?.lastOnline };
      status.set(d!.name, st);
      if (prev?.online !== online) events.emit('status', d!.name, st);
    }),
  );
}

let timer: NodeJS.Timeout | null = null;
export function startDiscovery() {
  startMdns();
  const tick = async () => {
    query();
    await new Promise((r) => setTimeout(r, 2000));
    await checkAll().catch((e) => console.warn('Status check:', e.message));
  };
  void tick();
  timer = setInterval(tick, 30000);
}

export async function refreshNow() {
  query();
  await new Promise((r) => setTimeout(r, 1500));
  await checkAll();
}

export function stopDiscovery() {
  if (timer) clearInterval(timer);
  mdns?.destroy();
}
