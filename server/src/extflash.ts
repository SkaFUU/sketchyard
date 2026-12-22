// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A34: Erweiterungsboard (sy-ext) per USB flashen – vorgebaute HEX aus firmware/sy-ext/prebuilt,
 * Prüfsumme aus manifest.json, Upload mit arduino-cli (avrdude aus dem Core arduino:avr).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { profileYaml } from './build.js';
import { cli } from './cli.js';
import { P } from './config.js';
import { EXT_BOARDS, type ExtProfile } from './extboards.js';
import { tr } from './i18n.js';
import { jobs, type Job } from './jobs.js';
import { ensureCoreDefs, prepareToolset } from './packages.js';
import type { FastifyInstance } from 'fastify';
import { listSerialPorts } from './flash.js';
import { getState, listDevices, type DeviceDef } from './store.js';
import { ensureDir, UserError } from './util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** firmware/sy-ext/prebuilt – im Repo neben server/, im App-Paket ebenso */
export const EXT_PREBUILT = path.resolve(here, '..', '..', 'firmware', 'sy-ext', 'prebuilt');
export const EXT_CORE = 'arduino:avr@1.8.6';
/**
 * Upload-Profil je Board. Nano/Uno/Pro Mini 5 V: Optiboot mit 115200 (Profil uno). Der alte Nano-Bootloader
 * (57600) wird nicht unterstützt – sy-ext nutzt den Watchdog, den der alte Bootloader nicht verträgt.
 * Pro Mini 3,3 V / 8 MHz: 57600.
 */
export const EXT_FQBN: Record<string, string> = {
  nano: 'arduino:avr:uno',
  uno: 'arduino:avr:uno',
  promini5: 'arduino:avr:uno',
  promini3: 'arduino:avr:pro:cpu=8MHzatmega328',
  mega: 'arduino:avr:mega:cpu=atmega2560',
};

export interface ExtImage { file: string; sha256: string; flash: number; flashMax: number }
export interface ExtManifest { firmware: string; images: ExtImage[] }

export function extManifest(): ExtManifest {
  return JSON.parse(fs.readFileSync(path.join(EXT_PREBUILT, 'manifest.json'), 'utf8')) as ExtManifest;
}

/** Datei und Prüfsumme je Board; wirft, wenn sie nicht zusammenpassen. */
export async function extImage(p: ExtProfile): Promise<{ path: string; image: ExtImage; version: string }> {
  const m = extManifest();
  const image = m.images.find((i) => i.file === p.hex);
  if (!image) throw new UserError(tr('No firmware for the extension board {board}', { board: p.title }));
  const file = path.join(EXT_PREBUILT, image.file);
  const sum = crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex');
  if (sum !== image.sha256) throw new Error(tr('Checksum of {file} wrong – the app package is damaged', { file: image.file }));
  return { path: file, image, version: m.firmware };
}

export function startExtFlash(board: string, port: string): Job {
  const p = Object.hasOwn(EXT_BOARDS, board) ? EXT_BOARDS[board as keyof typeof EXT_BOARDS] : undefined;
  if (!p) throw new UserError(tr('Unknown extension board {board}', { board }));
  if (!/^[\w./:\\-]+$/.test(port)) throw new UserError(tr('Invalid port'));
  return jobs.start('flash', tr('Flash extension board {board}', { board: p.title }), { lock: ['cli', 'flash:sy-ext'] }, async (ctx) => {
    const img = await extImage(p);
    const def = { name: 'sy-ext', project: 'sy-ext', board: { core: EXT_CORE, fqbn: EXT_FQBN[board] } } as DeviceDef;
    await ensureCoreDefs(def.board.core, ctx);
    await prepareToolset(def, ctx);
    const base = path.join(P.builds, '_sy-ext');
    const sketch = path.join(base, 'sy-ext');
    const input = path.join(base, 'upload');
    await fsp.rm(input, { recursive: true, force: true });
    await ensureDir(sketch);
    await ensureDir(input);
    await fsp.writeFile(path.join(sketch, 'sy-ext.ino'), '// vorgebaut – siehe firmware/sy-ext\n');
    await fsp.writeFile(path.join(sketch, 'sketch.yaml'), profileYaml(def, []));
    await fsp.copyFile(img.path, path.join(input, 'sy-ext.ino.hex'));
    ctx.log(`sy-ext ${img.version} (${img.image.file}) → ${port}`);
    const r = await cli(['upload', '--profile', 'sketchyard', '-p', port, '--input-dir', input, sketch], {
      onLine: (line) => {
        const pct = /(\d+(?:\.\d+)?) ?%/.exec(line);
        if (pct) ctx.progress(Number(pct[1]), 100, tr('Transferring'));
        ctx.log(line);
      },
    });
    if (r.code !== 0) {
      ctx.log(tr('Not in sync? Unplug the wire at D0 (RX, from the main controller) while flashing – if that is not enough, disconnect the main controller from power.'));
      ctx.log(tr('Old bootloader? sy-ext needs Optiboot (Nano: “ATmega328P”, not “Old Bootloader”).'));
      throw new Error(tr('USB flash failed (see log)'));
    }
    ctx.log(tr('Flash successful'));
    return { firmware: img.version };
  });
}

/** USB-Ports, an denen zuletzt ein geschütztes Gerät geflasht wurde (Kleinbuchstaben → Gerätename). */
export async function protectedUsbPorts(): Promise<Map<string, string>> {
  const st = await getState();
  const out = new Map<string, string>();
  for (const e of await listDevices()) {
    const port = e.def?.protected ? st[e.def.name]?.usbPort : undefined;
    if (port) out.set(port.toLowerCase(), e.def!.name);
  }
  return out;
}

export interface ExtFlashDeps {
  /** Sketchyard läuft als HA-App: der USB-Port gehört nicht dem Rechner des Anwenders */
  inHa: boolean;
  listPorts?: () => Promise<{ address: string }[]>;
  protectedPorts?: () => Promise<Map<string, string>>;
  start?: (board: string, port: string) => { id: string };
}

const forbidden = (msg: string) => Object.assign(new UserError(msg), { statusCode: 403 });

/**
 * Serverseitige Sperren vor dem Flashen (die Oberfläche zeigt den Knopf nur lokal – das allein reicht nicht):
 * nur ohne HA, nur ein Port, den der Server gerade sieht, nie der zuletzt benutzte USB-Port eines geschützten Geräts.
 */
export async function assertExtFlashAllowed(port: string, d: ExtFlashDeps): Promise<void> {
  if (d.inHa) throw forbidden(tr('Flashing the extension board from the app only works on a PC instance – in Home Assistant use the HEX download.'));
  const ports = await (d.listPorts ?? listSerialPorts)();
  if (!ports.some((p) => p.address.toLowerCase() === port.toLowerCase())) throw forbidden(tr('Port {port} is not connected to this computer.', { port }));
  const dev = (await (d.protectedPorts ?? protectedUsbPorts)()).get(port.toLowerCase());
  if (dev) throw forbidden(tr('{port} was last used for the protected device “{name}” – not flashed. Plug the extension board into another port.', { port, name: dev }));
}

export function registerExtFlash(app: FastifyInstance, d: ExtFlashDeps) {
  app.post<{ Body: { board?: string; port?: string } }>('/api/ext-flash', async (req) => {
    const port = String(req.body?.port ?? '');
    if (!port) throw new UserError(tr('Port missing'));
    await assertExtFlashAllowed(port, d);
    return { job: (d.start ?? startExtFlash)(String(req.body?.board ?? ''), port).id };
  });
}
