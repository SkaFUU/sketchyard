// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Packs the MCP SDK (+ zod) into ONE file: server/dist/vendor/mcp.mjs (about 0.75 MB instead of
// about 15 MB of packages in node_modules). Runs with `npm run build -w server`, so the file is in
// the release archive and therefore in the HA app and the GHCR image. Never checked in (dist/).
// Versions are pinned exactly in server/package.json and listed in THIRD_PARTY.md.
// Usage: node tools/bundle-mcp.mjs [output file]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = path.join(root, 'server');
const out = path.resolve(process.argv[2] ?? path.join(server, 'dist', 'vendor', 'mcp.mjs'));
const req = createRequire(path.join(server, 'package.json'));
const esbuild = await import(pathToFileURL(req.resolve('esbuild')).href);
// Installed version: package root from the search paths (subpath package.json files are no help)
const ver = (name) => {
  for (const d of req.resolve.paths(name) ?? []) {
    const p = path.join(d, name, 'package.json');
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')).version;
  }
  throw new Error(`${name} missing - npm ci first`);
};
const sdk = ver('@modelcontextprotocol/sdk');
const zod = ver('zod');

fs.mkdirSync(path.dirname(out), { recursive: true });
const result = await esbuild.build({
  stdin: {
    contents: [
      "export { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';",
      "export { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';",
      "export { z } from 'zod';",
      `export const versions = { sdk: ${JSON.stringify(sdk)}, zod: ${JSON.stringify(zod)} };`,
    ].join('\n'),
    resolveDir: server,
    loader: 'js',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: true,
  legalComments: 'inline',
  // CommonJS parts inside the bundle may call require() for Node built-ins
  banner: { js: `// Bundled: @modelcontextprotocol/sdk ${sdk} (MIT), zod ${zod} (MIT) - see THIRD_PARTY.md\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);` },
  outfile: out,
  metafile: true,
  logLevel: 'warning',
});

// License texts of every package that ended up in the bundle: next to it as mcp.licenses.txt
const pkgs = new Set();
for (const o of Object.values(result.metafile.outputs))
  for (const f of Object.keys(o.inputs)) {
    const m = f.match(/node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/);
    if (m) pkgs.add(m[1].replace(/\\/g, '/'));
  }
const parts = [];
for (const name of [...pkgs].sort()) {
  const dir = (req.resolve.paths(name) ?? []).map((d) => path.join(d, name)).find((d) => fs.existsSync(path.join(d, 'package.json')));
  const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const lic = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  if (!lic) throw new Error(`${name}: no license file`);
  parts.push(`==== ${name} ${pj.version} (${pj.license}) ====\n\n${fs.readFileSync(path.join(dir, lic), 'utf8').trim()}\n`);
}
const licOut = out.replace(/\.mjs$/, '.licenses.txt');
fs.writeFileSync(licOut, `Third-party packages bundled in ${path.basename(out)}\n\n${parts.join('\n')}`);
console.log(`MCP bundle: ${path.relative(root, out)} (${(fs.statSync(out).size / 1024).toFixed(0)} KB, sdk ${sdk}, zod ${zod}, ${pkgs.size} packages, licenses in ${path.basename(licOut)})`);
