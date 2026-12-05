<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // M7 Core-Updates: Version pro Gerät wechseln – erst Probebau, nur bei Erfolg umstellen; Rückweg,
  // solange die alte Version installiert ist. Nie automatisch.
  import { onMount } from 'svelte';
  import { get, post, enc } from '../lib/api';
  import { onJobFinished } from '../lib/live.svelte';
  import { tryDo } from '../lib/toast.svelte';
  import { confirmBox } from '../lib/dialog.svelte';
  import { t } from '../lib/i18n.svelte';

  let {
    name,
    core,
    knownBad,
    newer,
    newerBlocked,
    prev,
    onjob,
    onchanged,
  }: { name: string; core: string; knownBad?: string; newer?: string; newerBlocked?: string; prev?: string; onjob: (id: string) => void; onchanged: () => Promise<void> | void } = $props();

  interface Choices {
    core: string;
    versions: { version: string; current?: boolean; installed?: boolean; knownBad?: string }[];
    prev?: string;
    prevKnownBad?: string;
  }
  let open = $state(false);
  let choices = $state<Choices | null>(null);
  let pick = $state('');
  let accept = $state(false);
  const cur = $derived(core.split('@')[1]);
  const sel = $derived(choices?.versions.find((v) => v.version === pick));

  async function load() {
    choices = (await tryDo(() => get<Choices>(`api/devices/${enc(name)}/core`))) ?? null;
    if (choices && (!pick || pick === cur)) pick = choices.versions.find((v) => !v.current && !v.knownBad)?.version ?? choices.versions.find((v) => !v.current)?.version ?? '';
  }
  async function toggle() {
    open = !open;
    if (open) await load();
  }
  onMount(() =>
    onJobFinished((j) => {
      if (j.device === name && j.kind === 'build') {
        void onchanged();
        if (open) void load();
      }
    }),
  );

  async function start(version: string, confirmed: boolean) {
    const r = await tryDo(() => post<{ job: string }>(`api/devices/${enc(name)}/core`, { version, confirm: confirmed }), t('Trial build started – the device is only switched if it succeeds.'));
    if (r) {
      accept = false;
      onjob(r.job);
    }
  }
  async function back() {
    if (!prev) return;
    const v = prev.split('@')[1];
    if (!choices) await load();
    const bad = choices?.prevKnownBad;
    const msg = t('Switch back to {v}? Sketchyard builds once with it first; then flash as usual.', { v }) + (bad ? ` ⚠ ${bad}` : '');
    if (await confirmBox(t('Use old version again'), msg, t('Use {v} again', { v }))) await start(v, true);
  }
</script>

<span class="muted">Core</span>
<span class="stack0">
  <span><span class="mono">{core}</span>{#if newer}{' '}<span class="badge info">{t('{v} available', { v: newer })}</span>{/if}</span>
  {#if knownBad}<span class="small warntxt">⚠ {knownBad}</span>{/if}
  {#if !newer && newerBlocked}<span class="small muted">{newerBlocked}</span>{/if}
  <span class="row small">
    {#if prev}<button class="small flat" onclick={back}>↩ {t('Use old version {v} again', { v: prev.split('@')[1] })}</button>{/if}
    <button class="small flat" onclick={toggle}>{open ? t('Close') : t('Change core version …')}</button>
  </span>
  {#if open}
    <span class="stack0 box">
      {#if !choices}<span class="muted small"><span class="spin"></span> {t('Loading …')}</span>
      {:else}
        <label class="small">{t('Version')}
          <select bind:value={pick} onchange={() => (accept = false)}>
            {#each choices.versions as v (v.version)}
              <option value={v.version} disabled={v.current}>{v.version}{v.current ? ` (${t('currently used')})` : ''}{v.installed && !v.current ? ` · ${t('loaded')}` : ''}{v.knownBad ? ' · ⚠' : ''}</option>
            {/each}
          </select>
        </label>
        {#if sel?.knownBad}
          <span class="notice small">⚠ {t('Known problem with {v}:', { v: sel.version })} {sel.knownBad}</span>
          <label class="small"><input type="checkbox" bind:checked={accept} /> {t('Use it anyway (only for testing)')}</label>
        {/if}
        <span class="muted small">{t('First a trial build with the new version; only if it succeeds does the device switch. Nothing is flashed – you flash afterwards as usual. The old version stays installed, so you can switch back.')}</span>
        <span class="row"><span class="grow"></span><button class="small" disabled={!sel || sel.current || (!!sel.knownBad && !accept)} onclick={() => start(pick, accept)}>{t('Trial build and switch')}</button></span>
      {/if}
    </span>
  {/if}
</span>

<style>
  .stack0 {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .warntxt {
    color: var(--warn-text);
  }
  .box {
    border: 1px solid var(--divider);
    border-radius: 6px;
    padding: 8px;
  }
  select {
    margin-left: 6px;
  }
</style>
