// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Kleiner Git-Server für Tests (nur 127.0.0.1, kein Internet): Smart-HTTP upload-pack, Protokoll v1.
 * Liefert immer alle Objekte des Test-Repos (keine Verhandlung) – reicht für clone ohne depth.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import git from 'isomorphic-git';

const pkt = (s: string | Buffer) => {
  const b = typeof s === 'string' ? Buffer.from(s) : s;
  return Buffer.concat([Buffer.from((b.length + 4).toString(16).padStart(4, '0')), b]);
};

async function allOids(dir: string): Promise<string[]> {
  const base = path.join(dir, '.git', 'objects');
  const out: string[] = [];
  for (const d of await fs.promises.readdir(base)) {
    if (!/^[0-9a-f]{2}$/.test(d)) continue;
    for (const f of await fs.promises.readdir(path.join(base, d))) out.push(d + f);
  }
  return out;
}

/** Repos: Name in der URL → Ordner (mit .git). */
export async function gitServer(repos: Record<string, string>): Promise<{ base: string; close: () => Promise<void>; hits: string[] }> {
  const hits: string[] = [];
  const srv = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url ?? '/', 'http://x');
      hits.push(`${req.method} ${u.pathname}`);
      const m = /^\/([^/]+?)(?:\.git)?\/(info\/refs|git-upload-pack)$/.exec(u.pathname);
      const dir = m && repos[m[1]];
      if (!m || !dir) {
        res.writeHead(404).end();
        return;
      }
      if (m[2] === 'info/refs') {
        const branches = await git.listBranches({ fs, dir });
        const head = await git.resolveRef({ fs, dir, ref: 'HEAD' });
        const lines = [pkt('# service=git-upload-pack\n'), Buffer.from('0000'), pkt(`${head} HEAD\0side-band-64k ofs-delta agent=sy-test symref=HEAD:refs/heads/main\n`)];
        for (const b of branches) lines.push(pkt(`${await git.resolveRef({ fs, dir, ref: b })} refs/heads/${b}\n`));
        lines.push(Buffer.from('0000'));
        res.writeHead(200, { 'Content-Type': 'application/x-git-upload-pack-advertisement', 'Cache-Control': 'no-cache' }).end(Buffer.concat(lines));
        return;
      }
      for await (const _ of req) void _;
      const { packfile } = await git.packObjects({ fs, dir, oids: await allOids(dir) });
      const parts = [pkt('NAK\n')];
      const pack = Buffer.from(packfile!);
      for (let i = 0; i < pack.length; i += 65000) parts.push(pkt(Buffer.concat([Buffer.from([1]), pack.subarray(i, i + 65000)])));
      parts.push(Buffer.from('0000'));
      res.writeHead(200, { 'Content-Type': 'application/x-git-upload-pack-result', 'Cache-Control': 'no-cache' }).end(Buffer.concat(parts));
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}`, hits, close: () => new Promise((r) => srv.close(() => r())) };
}

/** Commit aus Dateien bauen, ohne Arbeitsordner (erlaubt auch Links: mode 120000). */
export async function commitFiles(dir: string, files: Record<string, string | Buffer | { link: string }>, parent?: string, branch = 'main'): Promise<string> {
  type Node = { [k: string]: Node | string | Buffer | { link: string } };
  const root: Node = {};
  for (const [p, v] of Object.entries(files)) {
    const parts = p.split('/');
    let n = root;
    for (const d of parts.slice(0, -1)) n = (n[d] ??= {}) as Node;
    n[parts.at(-1)!] = v;
  }
  const write = async (n: Node): Promise<string> => {
    const tree = [];
    for (const [name, v] of Object.entries(n)) {
      if (typeof v === 'string' || Buffer.isBuffer(v)) tree.push({ mode: '100644', path: name, type: 'blob' as const, oid: await git.writeBlob({ fs, dir, blob: Buffer.from(v) }) });
      else if ('link' in v && typeof v.link === 'string') tree.push({ mode: '120000', path: name, type: 'blob' as const, oid: await git.writeBlob({ fs, dir, blob: Buffer.from(v.link) }) });
      else tree.push({ mode: '040000', path: name, type: 'tree' as const, oid: await write(v as Node) });
    }
    return git.writeTree({ fs, dir, tree });
  };
  const tree = await write(root);
  const who = { name: 'Test', email: 'test@example.invalid', timestamp: 1700000000, timezoneOffset: 0 };
  const oid = await git.writeCommit({ fs, dir, commit: { message: 'test\n', tree, parent: parent ? [parent] : [], author: who, committer: who } });
  await git.writeRef({ fs, dir, ref: `refs/heads/${branch}`, value: oid, force: true });
  return oid;
}

export async function initRepo(dir: string) {
  await git.init({ fs, dir, defaultBranch: 'main' });
}
