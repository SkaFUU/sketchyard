// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Baut die vorgebauten HEX-Dateien der Erweiterungsboard-Firmware (firmware/sy-ext) für den Browser-Upload (A21).
// Aufruf: node tools/build-sy-ext.mjs   (arduino-cli aus ARDUINO_CLI oder PATH; Bibliotheken Servo, OneWire, Adafruit NeoPixel)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sketch = join(root, 'firmware', 'sy-ext');
const out = join(sketch, 'prebuilt');
const cli = process.env.ARDUINO_CLI || 'arduino-cli';

// Ein HEX je Chip/Takt: Nano, Uno und Pro Mini 5 V teilen sich das 328P-16-MHz-Abbild.
const targets = [
  { file: 'sy-ext-328p-16mhz.hex', fqbn: 'arduino:avr:nano', boards: ['nano', 'uno', 'promini5v'] },
  { file: 'sy-ext-328p-8mhz.hex', fqbn: 'arduino:avr:pro:cpu=8MHzatmega328', boards: ['promini3v3'] },
  { file: 'sy-ext-mega2560.hex', fqbn: 'arduino:avr:mega', boards: ['mega'] },
];

const run = (args) => execFileSync(cli, args, { encoding: 'utf8', maxBuffer: 1 << 24 });

const wanted = ['Servo', 'OneWire', 'Adafruit NeoPixel'];
const found = {};
for (const l of JSON.parse(run(['lib', 'list', '--format', 'json'])).installed_libraries ?? []) {
  const name = l.library?.name;
  if (wanted.includes(name)) found[name] = l.library.version;
}
const libs = {};  // feste Reihenfolge (wanted), damit das manifest stabil bleibt
for (const w of wanted) {
  if (!found[w]) throw new Error(`Bibliothek fehlt: ${w}`);
  libs[w] = found[w];
}

const fw = /FW\[3\]\s*=\s*\{\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(readFileSync(join(sketch, 'sy-ext.ino'), 'utf8'));
if (!fw) throw new Error('FW-Version in sy-ext.ino nicht gefunden');

mkdirSync(out, { recursive: true });
const manifest = { firmware: `${fw[1]}.${fw[2]}.${fw[3]}`, libraries: libs, images: [] };
for (const t of targets) {
  const build = mkdtempSync(join(tmpdir(), 'sy-ext-'));
  try {
    const res = JSON.parse(run(['compile', '-b', t.fqbn, '--output-dir', build, '--format', 'json', sketch]));
    // LF wie im Repo, damit sha256 zur ausgecheckten Datei passt
    const data = Buffer.from(readFileSync(join(build, 'sy-ext.ino.hex'), 'latin1').replace(/\r\n/g, '\n'), 'latin1');
    writeFileSync(join(out, t.file), data);
    const sec = res.builder_result?.executable_sections_size ?? [];
    const size = (n) => sec.find((s) => s.name === n);
    manifest.images.push({
      file: t.file,
      fqbn: t.fqbn,
      boards: t.boards,
      flash: size('text')?.size,
      flashMax: size('text')?.max_size,
      ram: size('data')?.size,
      ramMax: size('data')?.max_size,
      sha256: createHash('sha256').update(data).digest('hex'),
    });
    console.log(`${t.file}: Flash ${size('text')?.size} B, RAM ${size('data')?.size} B`);
  } finally {
    rmSync(build, { recursive: true, force: true });
  }
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
