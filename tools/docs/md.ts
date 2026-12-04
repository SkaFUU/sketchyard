// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Kleiner Markdown-Umsetzer für die Doku-Seiten (keine Abhängigkeit, kein Skript auf der Seite).
 * Kann: # Überschriften (mit Anker), Absätze, - / 1. Listen (Folgezeilen eingerückt), ```-Blöcke,
 * | Tabellen |, > Hinweis, `code`, **fett**, *kursiv*, [Text](Ziel), Zeilen mit <html> unverändert.
 * ```ino-Blöcke sind vollständige Sketche – tools/test/docs-check.ts --bauen baut sie.
 */

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[äöü]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue' })[c]!)
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

export function inline(s: string): string {
  // Code zuerst herausnehmen, damit * und _ darin bleiben
  const codes: string[] = [];
  let out = s.replace(/`([^`]+)`/g, (_m, c: string) => {
    codes.push(`<code>${esc(c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/&(?![a-z]+;|#\d+;)/g, '&amp;').replace(/<(?![a-z/!])/g, '&lt;');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t: string, u: string) => `<a href="${u}">${t}</a>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)]);
}

export interface MdBlock {
  lang: string;
  code: string;
  /** ```ino io=ds18b20,relay – Komponenten-Zeilen (aus components.ts), mit denen der Sketch gebaut wird */
  io: string[];
}

/** Markdown → HTML; codeBlocks sammelt die ```-Blöcke (für den Bau-Test). */
export function md(src: string, codeBlocks: MdBlock[] = []): string {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  const para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
    para.length = 0;
  };
  while (i < lines.length) {
    const l = lines[i];
    const fence = /^```(\w*)(?:\s+io=([\w,]+))?\s*$/.exec(l);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      const lang = fence[1] || 'text';
      codeBlocks.push({ lang, code: body.join('\n') + '\n', io: fence[2]?.split(',') ?? [] });
      out.push(`<pre><code class="lang-${lang === 'ino' ? 'cpp' : lang}">${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) {
      flush();
      const n = h[1].length;
      const text = h[2].replace(/\s*\{#([\w-]+)\}\s*$/, '');
      const id = /\{#([\w-]+)\}\s*$/.exec(h[2])?.[1] ?? slug(text);
      out.push(n === 1 ? `<h1>${inline(text)}</h1>` : `<h${n} id="${id}">${inline(text)}</h${n}>`);
      i++;
      continue;
    }
    if (/^\s*$/.test(l)) {
      flush();
      i++;
      continue;
    }
    if (/^</.test(l)) {
      flush();
      out.push(l);
      i++;
      continue;
    }
    if (/^>\s?/.test(l)) {
      flush();
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<div class="callout">${md(body.join('\n'), codeBlocks)}</div>`);
      continue;
    }
    if (/^\|/.test(l)) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && /^\|/.test(lines[i])) {
        const cells = lines[i]
          .trim()
          .replace(/^\||\|$/g, '')
          .split(/(?<!\\)\|/)
          .map((c) => c.trim().replace(/\\\|/g, '|'));
        if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      out.push(
        `<div class="tablewrap"><table><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table></div>`,
      );
      continue;
    }
    const li = /^(\s*)(-|\d+\.)\s+(.*)$/.exec(l);
    if (li && li[1] === '') {
      flush();
      const ordered = li[2] !== '-';
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^(-|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (!m || (m[1] === '-') === ordered) break;
        const body = [m[2]];
        i++;
        // Folgezeilen (eingerückt) gehören zum Punkt, auch Leerzeilen davor
        while (i < lines.length && (/^\s{2,}\S/.test(lines[i]) || (/^\s*$/.test(lines[i]) && /^\s{2,}\S/.test(lines[i + 1] ?? '')))) body.push(lines[i++].replace(/^\s{2,3}/, ''));
        const inner = md(body.join('\n'), codeBlocks);
        // einfacher Punkt ohne Absätze: <p> weglassen
        items.push(/^<p>[\s\S]*<\/p>$/.test(inner) && inner.indexOf('<p>', 1) < 0 ? inner.slice(3, -4) : inner);
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}${ordered ? ' class="steps"' : ''}>${items.map((x) => `<li>${x}</li>`).join('')}</${tag}>`);
      continue;
    }
    para.push(l.trim());
    i++;
  }
  flush();
  return out.join('\n');
}
