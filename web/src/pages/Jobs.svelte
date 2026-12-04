<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { live } from '../lib/live.svelte';
  import { fmtTime } from '../lib/api';
  import JobLog from '../components/JobLog.svelte';
  import { t } from '../lib/i18n.svelte';

  let { id }: { id?: string } = $props();
  const label: Record<string, string> = { queued: 'waiting', running: 'running', done: 'done', failed: 'failed' };
</script>

<h1>{t('Jobs')}</h1>
<p class="muted small">{t('Downloads, builds and flashing run on the server – even when the browser is closed.')}</p>
<div class="cols">
  <div class="card list">
    {#if !live.jobs.length}<p class="muted">{t('None.')}</p>{/if}
    {#each live.jobs as j (j.id)}
      <a class="job" class:active={j.id === id} href="#/jobs/{j.id}">
        <span class="badge {j.state === 'done' ? 'ok' : j.state === 'failed' ? 'err' : 'info'}">{t(label[j.state])}</span>
        <span class="t">{j.title}</span>
        <span class="muted small">{fmtTime(j.createdAt)}</span>
      </a>
    {/each}
  </div>
  <div>
    {#if id}
      {#key id}<JobLog jobId={id} height="calc(100vh - 200px)" />{/key}
    {:else}
      <p class="muted">{t('Pick a job on the left.')}</p>
    {/if}
  </div>
</div>

<style>
  .cols {
    display: grid;
    grid-template-columns: 340px 1fr;
    gap: 16px;
    align-items: start;
  }
  .list {
    padding: 6px;
    max-height: calc(100vh - 160px);
    overflow: auto;
  }
  .job {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 8px;
    align-items: center;
    padding: 7px 8px;
    border-radius: 6px;
    color: var(--text);
  }
  .job:hover {
    background: var(--hover);
    text-decoration: none;
  }
  .job.active {
    background: color-mix(in srgb, var(--primary) 12%, transparent);
  }
  @media (max-width: 700px) {
    .cols {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
