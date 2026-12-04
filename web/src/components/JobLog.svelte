<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { t } from '../lib/i18n.svelte';
  import { onDestroy } from 'svelte';
  import type { JobSummary } from '../lib/live.svelte';
  import { fmtTime } from '../lib/api';

  let { jobId, project, height = '320px' }: { jobId: string; project?: string; height?: string } = $props();

  let lines = $state<string[]>([]);
  let job = $state<JobSummary | null>(null);
  let box: HTMLDivElement | undefined = $state();
  let follow = $state(true);
  let es: EventSource | null = null;

  $effect(() => {
    const id = jobId;
    es?.close();
    lines = [];
    job = null;
    es = new EventSource(`api/jobs/${id}/stream`);
    es.addEventListener('backlog', (e) => (lines = JSON.parse((e as MessageEvent).data)));
    es.addEventListener('log', (e) => lines.push(JSON.parse((e as MessageEvent).data)));
    es.addEventListener('job', (e) => {
      job = JSON.parse((e as MessageEvent).data);
      if (job && (job.state === 'done' || job.state === 'failed')) setTimeout(() => es?.close(), 500);
    });
    return () => es?.close();
  });
  onDestroy(() => es?.close());

  $effect(() => {
    void lines.length;
    if (follow && box) queueMicrotask(() => box && (box.scrollTop = box.scrollHeight));
  });

  const DIAG = /^(.+?):(\d+)(?::(\d+))?: (fatal error|error|warning|note): /;
  function cls(l: string) {
    // Server schreibt je nach Sprache Deutsch oder Englisch
    if (/^(FEHLER|ERROR)|: (fatal error|error): |Error/.test(l)) return 'e';
    if (/WARNUNG|HINWEIS|WARNING|NOTE|: warning: /.test(l)) return 'w';
    if (/^(Fertig|Done|Firmware|Flash erfolgreich|Flash successful|Gerät hat|Device has)/.test(l)) return 'o'; // i18n-ok
    return '';
  }
  function link(l: string) {
    const m = DIAG.exec(l);
    if (!m || !project || /[\\/]/.test(m[1]) && !/^[\w./-]+$/.test(m[1])) return null;
    return `#/editor/${encodeURIComponent(project)}?file=${encodeURIComponent(m[1])}&line=${m[2]}`;
  }
  const pct = $derived(job?.progress && job.progress.total ? Math.min(100, (100 * job.progress.done) / job.progress.total) : null);
</script>

<div class="wrap">
  <div class="head row">
    {#if job}
      {#if job.state === 'running' || job.state === 'queued'}<span class="spin"></span>{/if}
      <strong>{job.title}</strong>
      <span class="badge {job.state === 'done' ? 'ok' : job.state === 'failed' ? 'err' : 'info'}"
        >{t(({ queued: 'waiting', running: 'running', done: 'done', failed: 'failed' } as Record<string, string>)[job.state])}</span
      >
      <span class="muted small">{fmtTime(job.startedAt ?? job.createdAt)}{job.endedAt && job.startedAt ? ` · ${((job.endedAt - job.startedAt) / 1000).toFixed(1)} s` : ''}</span>
    {/if}
    <span class="grow"></span>
    <label class="small muted"><input type="checkbox" bind:checked={follow} /> {t('follow')}</label>
  </div>
  {#if pct !== null}
    <div class="row small muted prog"><span>{job?.progress?.text ?? ''}</span><span class="grow bar"><div style="width:{pct}%"></div></span><span>{pct.toFixed(0)} %</span></div>
  {/if}
  <div class="log mono" bind:this={box} style="height:{height}">
    {#each lines as l, i (i)}
      {@const href = link(l)}
      <div class={cls(l)}>{#if href}<a {href}>{l}</a>{:else}{l}{/if}</div>
    {/each}
  </div>
</div>

<style>
  .wrap {
    border: 1px solid var(--divider);
    border-radius: 8px;
    overflow: hidden;
    background: var(--card);
  }
  .head {
    padding: 6px 10px;
    border-bottom: 1px solid var(--divider);
  }
  .prog {
    padding: 4px 10px;
  }
  .log {
    overflow: auto;
    padding: 6px 10px;
    background: var(--code-bg);
    white-space: pre-wrap;
    word-break: break-word;
    line-height: 1.45;
  }
  .e,
  .e a {
    color: var(--err);
  }
  .w {
    color: #c78300;
  }
  .o {
    color: var(--ok);
  }
</style>
