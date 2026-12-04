<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { t, locale } from '../lib/i18n.svelte';
  import { onMount } from 'svelte';
  import { get, del, enc } from '../lib/api';
  import { onDevLog } from '../lib/live.svelte';
  import { tryDo } from '../lib/toast.svelte';
  import { fmtUptime, type LogLine } from '../lib/types';

  // Live-Log eines Geräts (Baustein logs): letzte Zeilen vom Server, neue per SSE
  let { device }: { device: string } = $props();
  let lines = $state<LogLine[]>([]);
  let follow = $state(true);
  let filter = $state<'D' | 'I' | 'W' | 'E'>('D');
  let box = $state<HTMLDivElement>();
  const order = { D: 0, I: 1, W: 2, E: 3 };

  onMount(() => {
    void get<LogLine[]>(`api/devices/${enc(device)}/logs?n=400`).then((l) => (lines = l));
    return onDevLog((name, line) => {
      if (name !== device) return;
      lines.push(line);
      if (lines.length > 1000) lines.splice(0, lines.length - 1000);
    });
  });
  const shown = $derived(lines.filter((l) => order[l.lvl] >= order[filter]));
  $effect(() => {
    void shown.length;
    if (follow && box) queueMicrotask(() => box && (box.scrollTop = box.scrollHeight));
  });
  const time = (t: number) => new Date(t).toLocaleTimeString(locale());
  async function clear() {
    if (await tryDo(() => del(`api/devices/${enc(device)}/logs`))) lines = [];
  }
</script>

<div class="wrap">
  <div class="head row">
    <strong>{t('Live log {device}', { device })}</strong>
    <span class="muted small">{t('from the device (block logs)')}</span>
    <span class="grow"></span>
    <select bind:value={filter} class="small">
      <option value="D">{t('all')}</option>
      <option value="I">{t('info and up')}</option>
      <option value="W">{t('warnings and up')}</option>
      <option value="E">{t('errors only')}</option>
    </select>
    <button class="flat small" onclick={clear}>{t('Clear')}</button>
    <label class="small muted"><input type="checkbox" bind:checked={follow} /> {t('follow')}</label>
  </div>
  <div class="log mono" bind:this={box}>
    {#if !shown.length}<div class="muted">{t('No messages yet. The device sends once it is connected to the broker.')}</div>{/if}
    {#each shown as l, i (i)}
      <div class="l {l.lvl}"><span class="t">{time(l.t)}</span>{#if l.up !== undefined}<span class="up">+{fmtUptime(l.up)}</span>{/if}<span class="lv">{l.lvl}</span>{l.msg}</div>
    {/each}
  </div>
</div>

<style>
  .wrap {
    border: 1px solid var(--divider);
    border-radius: 8px;
    overflow: hidden;
    background: var(--card);
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  .head {
    padding: 6px 10px;
    border-bottom: 1px solid var(--divider);
  }
  .head select {
    padding: 2px 6px;
    font-size: 12px;
  }
  .log {
    flex: 1;
    overflow: auto;
    padding: 6px 10px;
    background: var(--code-bg);
    white-space: pre-wrap;
    word-break: break-word;
    line-height: 1.45;
  }
  .t,
  .up {
    color: var(--text2);
    margin-right: 8px;
  }
  .lv {
    display: inline-block;
    width: 14px;
    margin-right: 6px;
    font-weight: 600;
    color: var(--text2);
  }
  .W {
    color: var(--warn-text);
  }
  .E {
    color: var(--err);
  }
  .D {
    opacity: 0.7;
  }
</style>
