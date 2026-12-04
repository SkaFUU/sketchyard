<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script module lang="ts">
  export interface PFile {
    path: string;
    size: number;
    dir?: boolean;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../lib/i18n.svelte';
  let {
    project,
    files,
    current,
    dirty = {},
    errFiles = new Set<string>(),
    onopen,
    onnewfile,
    onnewdir,
    onnewmodule,
    onrename,
    ondelete,
    palette,
    paletteLabel = '',
    paletteTitle = '',
  }: {
    project: string;
    files: PFile[];
    current: string | null;
    dirty?: Record<string, boolean>;
    errFiles?: Set<string>;
    onopen: (p: string) => void;
    onnewfile: (dir?: string) => void;
    onnewdir: () => void;
    onnewmodule: () => void;
    onrename: (p: string) => void;
    ondelete: (p: string, dir: boolean) => void;
    /** Dritter Reiter (Palette der Pin-Tabelle) */
    palette?: Snippet;
    paletteLabel?: string;
    paletteTitle?: string;
  } = $props();

  type Mode = 'modules' | 'files' | 'io';
  let stored = $state<Mode>((localStorage.getItem('sketchyard.tree') as Mode) ?? 'modules');
  // „E/A“ gibt es nur mit Gerät – sonst gilt „Module“ (gemerkte Wahl bleibt für Projekte mit Gerät)
  const mode = $derived<Mode>(stored === 'io' && !palette ? 'modules' : stored);
  $effect(() => localStorage.setItem('sketchyard.tree', stored));
  let closed = $state<Record<string, boolean>>({});

  const main = $derived(`${project}.ino`);
  const plain = $derived(files.filter((f) => !f.dir));

  // ---- Ansicht „Module“: Programm, Konfiguration, Module (.h + .cpp als Einheit), Daten, Weitere ----
  interface Unit {
    name: string;
    files: string[];
  }
  const groups = $derived.by(() => {
    const used = new Set<string>();
    const prog = plain.filter((f) => !f.path.includes('/') && /\.ino$/i.test(f.path)).map((f) => f.path);
    prog.sort((a, b) => (a === main ? -1 : b === main ? 1 : a.localeCompare(b)));
    prog.forEach((p) => used.add(p));
    const config = plain.filter((f) => /^(src\/)?config\.h$/i.test(f.path)).map((f) => f.path);
    config.forEach((p) => used.add(p));
    const units = new Map<string, Unit>();
    for (const f of plain) {
      const m = /^(src\/(?:[^/]+\/)*)?([^/]+)\.(h|hpp|cpp|c|cc)$/i.exec(f.path);
      if (!m || used.has(f.path) || (!m[1] && f.path.includes('/'))) continue;
      const key = (m[1] ?? '') + m[2];
      if (!units.has(key)) units.set(key, { name: m[2], files: [] });
      units.get(key)!.files.push(f.path);
      used.add(f.path);
    }
    for (const u of units.values()) u.files.sort((a, b) => (/\.h(pp)?$/i.test(a) ? -1 : 1) - (/\.h(pp)?$/i.test(b) ? -1 : 1));
    const data = plain.filter((f) => f.path.startsWith('data/')).map((f) => f.path);
    data.forEach((p) => used.add(p));
    const other = plain.filter((f) => !used.has(f.path)).map((f) => f.path);
    return { prog, config, units: [...units.values()].sort((a, b) => a.name.localeCompare(b.name)), data, other };
  });

  // ---- Ansicht „Dateien“: echte Ordnerstruktur ----
  interface Node {
    path: string;
    name: string;
    dir: boolean;
    depth: number;
  }
  const tree = $derived.by(() => {
    const all = new Map<string, Node>();
    for (const f of files) {
      const parts = f.path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const p = parts.slice(0, i).join('/');
        if (!all.has(p)) all.set(p, { path: p, name: parts[i - 1], dir: true, depth: i - 1 });
      }
      all.set(f.path, { path: f.path, name: parts[parts.length - 1], dir: !!f.dir, depth: parts.length - 1 });
    }
    const list = [...all.values()];
    // Ordner zuerst, dann Dateien; Hauptdatei ganz oben
    const key = (n: Node) =>
      n.path
        .split('/')
        .map((seg, i, arr) => (i === arr.length - 1 && !n.dir ? `1${seg === main ? ' ' : seg.toLowerCase()}` : `0${seg.toLowerCase()}`))
        .join('/');
    list.sort((a, b) => key(a).localeCompare(key(b)));
    // Inhalt zugeklappter Ordner ausblenden
    return list.filter((n) => {
      const parts = n.path.split('/');
      for (let i = 1; i < parts.length; i++) if (closed[parts.slice(0, i).join('/')]) return false;
      return true;
    });
  });
  const base = (p: string) => p.split('/').pop() ?? p;
  const ext = (p: string) => (/\.[^./]+$/.exec(p)?.[0] ?? '').slice(1);
</script>

<div class="tree">
  <div class="head row">
    <div class="seg" role="tablist">
      <button class:on={mode === 'modules'} onclick={() => (stored = 'modules')} title={t('Modules as one unit (header + code)')}>{t('Modules')}</button>
      <button class:on={mode === 'files'} onclick={() => (stored = 'files')} title={t('Real folder structure, all files')}>{t('Files')}</button>
      {#if palette}<button class:on={mode === 'io'} onclick={() => (stored = 'io')} title={paletteTitle}>{paletteLabel}</button>{/if}
    </div>
  </div>
  {#if mode === 'io' && palette}
    {@render palette()}
  {:else}
  <div class="adds">
    <button class="icon" title={t('New module: .h + .cpp with a skeleton, added to the .ino (with preview)')} onclick={onnewmodule}>{t('+ Module')}</button>
    <button class="icon" title={t('New file')} onclick={() => onnewfile()}>{t('+ File')}</button>
    <button class="icon" title={t('New folder')} onclick={onnewdir}>{t('+ Folder')}</button>
  </div>

  {#snippet item(path: string, label: string, title = path)}
    <div class="item" class:active={current === path}>
      <button class="name" onclick={() => onopen(path)} {title}>
        <span class="lbl">{label}</span>{#if dirty[path]}<span class="dirty" title={t('unsaved')}>●</span>{/if}{#if errFiles.has(path)}<span class="badge err">!</span>{/if}
      </button>
      {#if path !== main}
        <button class="x" title={t('Rename/move')} onclick={() => onrename(path)}>✎</button>
        <button class="x" title={t('Delete')} onclick={() => ondelete(path, false)}>×</button>
      {/if}
    </div>
  {/snippet}

  {#if mode === 'modules'}
    <div class="grp">{t('Program')}</div>
    {#each groups.prog as p (p)}{@render item(p, p)}{/each}
    {#if groups.config.length}
      <div class="grp">{t('Configuration')}</div>
      {#each groups.config as p (p)}{@render item(p, base(p))}{/each}
    {/if}
    <div class="grp">{t('Modules')}</div>
    {#if !groups.units.length}<div class="muted small pad">{t('None yet – “+ Module” creates one.')}</div>{/if}
    {#each groups.units as u (u.files.join())}
      <div class="unit" class:active={u.files.includes(current ?? '')}>
        <button class="uname" onclick={() => onopen(u.files.find((f) => /\.c(pp|c)?$/i.test(f)) ?? u.files[0])} title={u.files.join(' + ')}>
          {u.name}{#if u.files.some((f) => dirty[f])}<span class="dirty">●</span>{/if}{#if u.files.some((f) => errFiles.has(f))}<span class="badge err">!</span>{/if}
        </button>
        {#each u.files as f (f)}
          <button class="chip" class:on={current === f} onclick={() => onopen(f)} title={f}>.{ext(f)}</button>
        {/each}
      </div>
    {/each}
    {#if groups.data.length}
      <div class="grp">{t('Data (file system)')}</div>
      {#each groups.data as p (p)}{@render item(p, p.slice(5))}{/each}
    {/if}
    {#if groups.other.length}
      <div class="grp">{t('Other files')}</div>
      {#each groups.other as p (p)}{@render item(p, p)}{/each}
    {/if}
  {:else}
    {#each tree as n (n.path)}
      {#if n.dir}
        <div class="item folder" style="padding-left:{n.depth * 12}px">
          <button class="name" onclick={() => (closed[n.path] = !closed[n.path])}><span class="caret">{closed[n.path] ? '▸' : '▾'}</span><span class="lbl">{n.name}/</span></button>
          <button class="x" title={t('New file here')} onclick={() => onnewfile(n.path)}>+</button>
          <button class="x" title={t('Rename/move')} onclick={() => onrename(n.path)}>✎</button>
          <button class="x" title={t('Delete folder')} onclick={() => ondelete(n.path, true)}>×</button>
        </div>
      {:else}
        <div style="padding-left:{n.depth * 12 + 12}px">{@render item(n.path, n.name)}</div>
      {/if}
    {/each}
  {/if}
  {/if}
</div>

<style>
  .tree {
    display: flex;
    flex-direction: column;
    gap: 1px;
    font-size: 13px;
  }
  .head {
    gap: 4px;
    flex-wrap: nowrap;
  }
  .seg {
    width: 100%;
  }
  .seg button {
    flex: 1;
    justify-content: center;
  }
  .adds {
    display: flex;
    gap: 2px;
    padding: 4px 0 6px;
    margin-bottom: 4px;
    border-bottom: 1px solid var(--divider);
    flex-wrap: wrap;
  }
  .seg {
    display: inline-flex;
    border: 1px solid var(--divider);
    border-radius: 7px;
    overflow: hidden;
  }
  .seg button {
    background: none;
    color: var(--text2);
    border-radius: 0;
    padding: 3px 8px;
    font-size: 12px;
    font-weight: 500;
  }
  .seg button.on {
    background: color-mix(in srgb, var(--primary) 14%, transparent);
    color: var(--primary);
  }
  .icon {
    background: none;
    color: var(--primary);
    padding: 3px 5px;
    font-size: 12px;
  }
  .icon:hover:not(:disabled) {
    background: var(--hover);
  }
  .grp {
    color: var(--text2);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin: 8px 4px 2px;
  }
  .pad {
    padding: 2px 6px;
  }
  .item,
  .unit {
    display: flex;
    align-items: center;
    border-radius: 6px;
    min-width: 0;
  }
  .item.active,
  .unit.active {
    background: color-mix(in srgb, var(--primary) 12%, transparent);
  }
  .name,
  .uname {
    flex: 1;
    min-width: 0;
    background: none;
    color: var(--text);
    text-align: left;
    padding: 4px 6px;
    font-weight: 400;
    justify-content: flex-start;
    gap: 4px;
  }
  .lbl {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .uname {
    font-weight: 500;
  }
  .name:hover:not(:disabled),
  .uname:hover:not(:disabled) {
    background: var(--hover);
  }
  .chip {
    background: none;
    color: var(--text2);
    padding: 1px 5px;
    font-size: 11px;
    font-family: 'Cascadia Mono', Consolas, monospace;
    border-radius: 4px;
  }
  .chip.on {
    color: var(--primary);
    background: color-mix(in srgb, var(--primary) 14%, transparent);
  }
  .chip:hover:not(:disabled) {
    background: var(--hover);
  }
  .x {
    background: none;
    color: var(--text2);
    padding: 2px 5px;
    visibility: hidden;
    font-weight: 400;
  }
  .item:hover .x {
    visibility: visible;
  }
  .x:hover:not(:disabled) {
    background: var(--hover);
  }
  .dirty {
    color: var(--warn);
    font-size: 10px;
  }
  .caret {
    width: 10px;
    color: var(--text2);
  }
  .folder .name {
    color: var(--text2);
  }
</style>
