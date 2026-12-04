<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // Galerie „Aus Beispiel“: Kategorien, nur passende Boards, Hardware-Hinweis, Dateivorschau.
  import { onMount } from 'svelte';
  import { get, enc } from '../lib/api';
  import { lang, t } from '../lib/i18n.svelte';

  interface Example {
    id: string;
    title: string;
    category: string;
    description: string;
    hardware: string[];
    boards: string[];
    blocks: string[];
    files: string[];
    /** nur diese Boards (FQBN-Anfang) */
    only?: string[];
    /** bringt eine Pin-Tabelle mit (Pins passend zum Board) */
    io?: unknown[];
  }

  let { selected = $bindable(''), fqbn = '' }: { selected?: string; fqbn?: string } = $props();

  let list = $state<Example[]>([]);
  let cat = $state('');
  let file = $state('');
  let content = $state('');
  let loadErr = $state('');

  const BOARD_NAMES: Record<string, string> = { esp32: 'ESP32', esp8266: 'ESP8266', rp2040: 'Pico', avr: 'AVR' };
  const family = $derived.by(() => {
    const m = /^([^:]+):([^:]+):/.exec(fqbn);
    if (!m) return '';
    return m[1] === 'esp32' || m[1] === 'esp8266' || m[1] === 'rp2040' ? m[1] : m[2] === 'avr' ? 'avr' : 'other';
  });
  const fits = (e: Example) => !family || (e.boards.includes(family) && (!e.only?.length || e.only.some((o) => fqbn === o || fqbn.startsWith(`${o}:`))));
  const ONLY_NAMES: Record<string, string> = { 'arduino:avr:mega': 'Mega 2560' };
  const cats = $derived([...new Set(list.map((e) => e.category))]);
  const shown = $derived(list.filter((e) => (!cat || e.category === cat) && fits(e)));
  const hidden = $derived(list.filter((e) => (!cat || e.category === cat) && !fits(e)).length);
  const sel = $derived(list.find((e) => e.id === selected));

  onMount(async () => {
    try {
      list = await get<Example[]>('api/examples');
    } catch (e) {
      loadErr = String((e as Error).message ?? e);
    }
  });

  // Auswahl passt nicht mehr zum Board → abwählen
  $effect(() => {
    if (sel && !fits(sel)) selected = '';
  });

  async function show(f: string) {
    if (!sel) return;
    file = f;
    content = '…';
    try {
      content = (await get<{ content: string }>(`api/examples/${enc(sel.id)}/file?path=${encodeURIComponent(f)}`)).content;
    } catch (e) {
      content = t('Error: {msg}', { msg: String((e as Error).message ?? e) });
    }
  }
  // Neue Auswahl → README zeigen (auf Deutsch README.de.md, wenn vorhanden)
  $effect(() => {
    const readme = lang() === 'de' && sel?.files.includes('README.de.md') ? 'README.de.md' : 'README.md';
    if (sel) void show(sel.files.includes(readme) ? readme : sel.files[0]);
    else {
      file = '';
      content = '';
    }
  });
</script>

<div class="gallery">
  {#if loadErr}<div class="notice small">{t('Examples could not be loaded: {err}', { err: loadErr })}</div>{/if}
  <div class="cats" role="tablist">
    <button class="chip" class:on={!cat} onclick={() => (cat = '')}>{t('All')}</button>
    {#each cats as c (c)}<button class="chip" class:on={cat === c} onclick={() => (cat = c)}>{c}</button>{/each}
  </div>
  <div class="cards">
    {#each shown as e (e.id)}
      <label class="card-ex" class:on={selected === e.id}>
        <input type="radio" bind:group={selected} value={e.id} />
        <span class="body">
          <strong>{e.title}</strong>
          <span class="muted small">{e.description}</span>
          <span class="small"><span class="muted">{t('Needs:')}</span> {e.hardware.join(' · ')}</span>
          <span class="tags">
            <span class="tag">{e.category}</span>
            {#if e.only?.length}
              {#each e.only as o (o)}<span class="tag board">{ONLY_NAMES[o] ?? o}</span>{/each}
            {:else}
              {#each e.boards as b (b)}<span class="tag board">{BOARD_NAMES[b] ?? b}</span>{/each}
            {/if}
            {#if e.io?.length}<span class="tag" title={t('The pins then appear in the pin table (device → I/O), matching the board')}>{t('Pin table')}</span>{/if}
            {#if e.blocks.includes('ha') && e.category !== 'Home Assistant'}<span class="tag ha">Home Assistant</span>{/if}
          </span>
        </span>
      </label>
    {/each}
  </div>
  {#if !shown.length && list.length}<p class="muted small">{cat ? t('No example for this board in this category.') : t('No example for this board.')}</p>{/if}
  {#if hidden}<p class="muted small">{hidden === 1 ? t('1 more example does not fit the chosen board.') : t('{n} more examples do not fit the chosen board.', { n: hidden })}</p>{/if}
  {#if !family}<p class="muted small">{t('All examples – which board fits is shown on each card.')}</p>{/if}

  {#if sel}
    <div class="preview">
      <div class="files">
        {#each sel.files as f (f)}<button class="flat small mono" class:on={file === f} onclick={() => show(f)}>{f === `${sel.id}.ino` ? `${sel.id}.ino → ${t('projectname')}.ino` : f}</button>{/each}
      </div>
      <pre class="mono">{content}</pre>
    </div>
  {/if}
</div>

<style>
  .gallery {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .cats {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    border-radius: 999px;
    padding: 3px 12px;
    background: transparent;
    color: inherit;
    border: 1px solid var(--divider);
  }
  .chip.on {
    border-color: var(--primary);
    background: color-mix(in srgb, var(--primary) 12%, transparent);
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 10px;
  }
  .card-ex {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 10px;
    cursor: pointer;
  }
  .card-ex.on {
    border-color: var(--primary);
    background: color-mix(in srgb, var(--primary) 6%, transparent);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .tag {
    font-size: 11px;
    border-radius: 4px;
    padding: 0 6px;
    border: 1px solid var(--divider);
  }
  .tag.ha {
    border-color: var(--primary);
  }
  .preview {
    border: 1px solid var(--divider);
    border-radius: 8px;
    overflow: hidden;
  }
  .files {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 4px;
    border-bottom: 1px solid var(--divider);
  }
  .files button.on {
    background: color-mix(in srgb, var(--primary) 14%, transparent);
  }
  pre {
    margin: 0;
    padding: 10px;
    max-height: 360px;
    overflow: auto;
    white-space: pre-wrap;
    font-size: 12px;
  }
</style>
