<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Flash-Anfragen der KI-Schnittstelle (MCP): flashen erst nach Klick auf „Erlauben“ (A25) -->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { post, enc } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import { live } from '../lib/live.svelte';
  import { t, locale } from '../lib/i18n.svelte';

  let now = $state(Date.now());
  const tick = setInterval(() => (now = Date.now()), 1000);
  onDestroy(() => clearInterval(tick));
  const open = $derived((live.mcp?.requests ?? []).filter((r) => r.state === 'pending' && r.expiresAt > now));
  const left = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
  let busy = $state('');
  async function decide(id: string, allow: boolean) {
    busy = id;
    await tryDo(() => post(`api/mcp/requests/${enc(id)}/${allow ? 'allow' : 'reject'}`), allow ? t('Flashing started') : t('Rejected'));
    busy = '';
  }
</script>

{#if open.length}
  <div class="mcpreq" role="alert">
    {#each open as r (r.id)}
      <div class="req">
        <div class="grow">
          <strong>{t('The AI interface wants to flash “{device}”', { device: r.device })}</strong>
          <div class="small muted">
            {t('Firmware')}: {r.firmwareVersion ?? r.firmware}{#if r.builtAt} · {t('built')} {new Date(r.builtAt).toLocaleString(locale())}{/if}
            · {t('expires in {t}', { t: left(r.expiresAt - now) })}
          </div>
        </div>
        <a class="small" href="#/device/{enc(r.device)}">{t('Show device')}</a>
        <button class="flat" disabled={busy === r.id} onclick={() => decide(r.id, false)}>{t('Reject')}</button>
        <button disabled={busy === r.id} onclick={() => decide(r.id, true)}>{t('Allow')}</button>
      </div>
    {/each}
  </div>
{/if}

<style>
  /* Im Seitenfluss oben im Inhalt (verdeckt keine Knöpfe), bleibt beim Scrollen sichtbar */
  .mcpreq {
    position: sticky;
    top: 0;
    z-index: 60;
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 12px;
  }
  .req {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 10px;
    background: var(--card, #fff);
    border: 1px solid var(--warn, #c80);
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.25);
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
</style>
