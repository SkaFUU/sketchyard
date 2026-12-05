<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // M7.4 Verlauf: Stände des Projekts (lokales Git), Unterschiede je Datei, „Stand merken“, „Auf diesen Stand zurück“.
  import { onDestroy } from 'svelte';
  import { get, post, enc } from '../lib/api';
  import { tryDo, toast } from '../lib/toast.svelte';
  import { askText, confirmBox } from '../lib/dialog.svelte';
  import { monaco, themeName, baseOptions, langFor } from '../lib/monaco';
  import { t } from '../lib/i18n.svelte';

  let { project, beforeChange, onrestored, onclose }: { project: string; beforeChange: () => Promise<boolean>; onrestored: () => void; onclose: () => void } = $props();

  type Entry = { oid: string; message: string; at: number; devices: string[] };
  type Info = { mode: 'own' | 'foreign' | 'none'; entries: Entry[]; dirty?: boolean; skipped: string[]; error?: string; notice?: string };
  type Change = { path: string; status: 'added' | 'modified' | 'deleted' };
  let info = $state<Info | null>(null);
  let sel = $state<string | null>(null);
  let changes = $state<Change[]>([]);
  let file = $state<string | null>(null);
  let binary = $state(false);
  let busy = $state(false);
  let diffEl = $state<HTMLDivElement>();
  let diffEd: monaco.editor.IStandaloneDiffEditor | undefined;
  const sideBySide = innerWidth > 1000;

  // Der Server legt Einträge mit festen englischen Texten ab; angezeigt wird in der Sprache der Oberfläche
  function msgOf(m: string) {
    if (m === 'State saved' || m === 'Before going back') return t(m);
    let x = /^Flashed to (.+?)(?: \((.+)\))?$/.exec(m);
    if (x) return x[2] ? t('Flashed to {device} ({v})', { device: x[1], v: x[2] }) : t('Flashed to {device}', { device: x[1] });
    x = /^Back to the state of (.+)$/.exec(m);
    if (x) return t('Back to the state of {date}', { date: x[1] });
    return m;
  }

  const base = $derived(`api/projects/${enc(project)}/history`);
  const own = $derived(info?.mode === 'own' || info?.mode === 'none');
  const fmt = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  async function load() {
    info = (await tryDo(() => get<Info>(base))) ?? null;
    if (info && (!sel || !info.entries.some((e) => e.oid === sel))) await pick(info.entries[0]?.oid ?? null);
  }
  async function pick(oid: string | null) {
    sel = oid;
    changes = [];
    file = null;
    showDiff('', '', '');
    if (!oid) return;
    const r = await tryDo(() => get<{ files: Change[] }>(`${base}/${oid}`));
    if (sel !== oid || !r) return;
    changes = r.files;
    if (changes[0]) await openFile(changes[0].path);
  }
  async function openFile(p: string) {
    if (!sel) return;
    file = p;
    const r = await tryDo(() => get<{ before: string; after: string; binary: boolean }>(`${base}/${sel}/file?path=${enc(p)}`));
    if (!r || file !== p) return;
    binary = r.binary;
    showDiff(r.before, r.after, p);
  }
  function showDiff(before: string, after: string, p: string) {
    if (!diffEl) return;
    // Monaco nicht selbst umschalten lassen, sonst passt die Beschriftung (links/rechts) nicht mehr
    if (!diffEd) diffEd = monaco.editor.createDiffEditor(diffEl, { ...baseOptions, readOnly: true, renderSideBySide: sideBySide, useInlineViewWhenSpaceIsLimited: false, theme: themeName() });
    const old = diffEd.getModel();
    const lang = p ? langFor(p) : 'plaintext';
    diffEd.setModel({ original: monaco.editor.createModel(before, lang), modified: monaco.editor.createModel(after, lang) });
    old?.original.dispose();
    old?.modified.dispose();
  }
  $effect(() => {
    if (diffEl) void load();
  });
  onDestroy(() => {
    const m = diffEd?.getModel();
    diffEd?.dispose();
    m?.original.dispose();
    m?.modified.dispose();
  });

  async function remember() {
    if (!(await beforeChange())) return;
    const note = await askText(t('Remember state'), t('Note (optional)'), '', t('For example “pump runs, before the new sensor”. Never write passwords here.'));
    if (note === null || note === undefined) return;
    busy = true;
    const r = await tryDo(() => post<{ oid: string; created: boolean; skipped: string[] }>(base, { note }));
    busy = false;
    if (!r) return;
    toast(r.created ? t('State saved') : t('Nothing changed since the last state'));
    sel = r.oid;
    await load();
    await pick(r.oid);
  }
  async function restore(e: Entry) {
    if (!(await beforeChange())) return;
    if (!(await confirmBox(t('Back to this state'), t('Set the project files back to the state of {date}? The current state is saved in the history first, so you can come back to it.', { date: fmt(e.at) }), t('Back to this state')))) return;
    busy = true;
    const r = await tryDo(() => post<{ changed: number }>(`${base}/${e.oid}/restore`, {}));
    busy = false;
    if (!r) return;
    toast(r.changed ? t('{n} files set back', { n: r.changed }) : t('The files already have this state'));
    sel = null;
    await load();
    onrestored();
  }
  const stTxt = $derived<Record<string, string>>({ added: t('new'), modified: t('changed'), deleted: t('deleted') });
</script>

<div class="backdrop">
  <div class="card modal">
    <div class="row">
      <h2 class="grow">{t('History of “{name}”', { name: project })}</h2>
      {#if own}<button disabled={busy} onclick={remember} title={t('Save the current files as an entry in the history')}>{t('Remember state')}</button>{/if}
      <button class="flat" onclick={onclose}>{t('Close')}</button>
    </div>
    {#if info?.mode === 'foreign'}
      <div class="notice small">{t('This project has its own Git repository – Sketchyard only reads its history')}</div>
    {/if}
    {#if info?.error}<div class="notice err small">{info.error}</div>{/if}
    {#if info?.notice}<div class="notice small">{info.notice}</div>{/if}
    {#if own && info?.dirty && info.entries.length}<div class="muted small">{t('The files have changed since the last entry.')}</div>{/if}
    {#if info?.skipped.length}<div class="muted small">{t('Too large for the history (over 10 MB), not included: {list}', { list: info.skipped.join(', ') })}</div>{/if}
    <div class="body">
      <div class="list">
        {#if info && !info.entries.length}
          <p class="muted small">{own ? t('No entry yet. An entry is made with “Remember state” and automatically after each successful flash.') : t('No entry.')}</p>
        {/if}
        {#each info?.entries ?? [] as e (e.oid)}
          <div class="entry" class:on={sel === e.oid} role="button" tabindex="0" onclick={() => pick(e.oid)} onkeydown={(k) => k.key === 'Enter' && pick(e.oid)}>
            <div class="msg">{msgOf(e.message)}</div>
            <div class="muted small">{fmt(e.at)} · <span class="mono">{e.oid.slice(0, 7)}</span></div>
            {#if e.devices.length}<div>{#each e.devices as d (d)}<span class="badge info" title={t('This state is installed on {device}', { device: d })}>▶ {d}</span> {/each}</div>{/if}
            {#if own && sel === e.oid && e.oid !== info?.entries[0]?.oid}
              <button class="flat small" disabled={busy} onclick={(ev) => { ev.stopPropagation(); void restore(e); }}>{t('Back to this state')}</button>
            {/if}
          </div>
        {/each}
      </div>
      <div class="detail">
        {#if changes.length}
          <div class="files">
            {#each changes as c (c.path)}
              <button class="flat small" class:on={file === c.path} onclick={() => openFile(c.path)}><span class="st {c.status}">{stTxt[c.status]}</span> <span class="mono">{c.path}</span></button>
            {/each}
          </div>
        {:else if sel}<div class="muted small">{t('No files changed in this entry.')}</div>{/if}
        {#if binary}<div class="muted small">{t('Binary file or too large – no comparison.')}</div>{/if}
        <div class="diff" bind:this={diffEl}></div>
        {#if file}<div class="muted small">{sideBySide ? t('Left: before this entry · right: this entry') : t('Red lines: before this entry · green lines: this entry')}</div>{/if}
      </div>
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: grid;
    place-items: center;
    z-index: 150;
    padding: 16px;
  }
  .modal {
    width: min(1200px, 100%);
    height: min(86vh, 800px);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .modal h2 {
    margin: 0;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(220px, 300px) minmax(0, 1fr);
    gap: 10px;
  }
  @media (max-width: 760px) {
    .body {
      grid-template-columns: 1fr;
      grid-template-rows: 40% 60%;
    }
  }
  .list {
    overflow: auto;
    border: 1px solid var(--divider);
    border-radius: 8px;
  }
  .entry {
    padding: 6px 8px;
    border-bottom: 1px solid var(--divider);
    cursor: pointer;
  }
  .entry.on {
    background: color-mix(in srgb, var(--primary) 12%, transparent);
  }
  .msg {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .detail {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .files {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 6px;
    max-height: 30%;
    overflow: auto;
  }
  .files button.on {
    background: color-mix(in srgb, var(--primary) 16%, transparent);
  }
  .st {
    font-size: 11px;
    padding: 0 4px;
    border-radius: 4px;
    background: var(--hover);
  }
  .st.added {
    color: var(--ok);
  }
  .st.deleted {
    color: var(--danger, #c33);
  }
  .diff {
    flex: 1;
    min-height: 120px;
    border: 1px solid var(--divider);
    border-radius: 8px;
    overflow: hidden;
  }
</style>
