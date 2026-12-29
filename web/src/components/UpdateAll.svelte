<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- M7 „Alle aktualisieren“: Auswahl, Ablauf erklären, starten, abbrechen. -->
<script lang="ts">
  import { get, post } from '../lib/api';
  import { live } from '../lib/live.svelte';
  import { tryDo } from '../lib/toast.svelte';
  import { go } from '../lib/router.svelte';
  import { confirmBox } from '../lib/dialog.svelte';
  import { t } from '../lib/i18n.svelte';
  import LibNews from './LibNews.svelte';
  import type { LibUpdate } from '../lib/types';

  let { onclose }: { onclose: () => void } = $props();

  interface Cand {
    name: string;
    friendlyName?: string;
    online: boolean;
    version?: string;
    busy: boolean;
    libUpdate?: LibUpdate;
  }
  let list = $state<Cand[] | null>(null);
  let runningId = $state<string | undefined>();
  let pick = $state<Record<string, boolean>>({});
  let firstAlone = $state(true);
  let newLib = $state(true);

  async function load() {
    const r = await tryDo(() => get<{ devices: Cand[]; running?: string }>('api/update-all'));
    if (!r) return;
    list = r.devices;
    runningId = r.running;
    // vorausgewählt: online und gerade frei
    pick = Object.fromEntries(r.devices.map((d) => [d.name, pick[d.name] ?? (d.online && !d.busy)]));
  }
  void load();

  // laufendes Sammel-Update (vom Server); fertig, sobald die Aufgabe live als beendet gemeldet wird
  const running = $derived(runningId && !live.jobs.some((j) => j.id === runningId && (j.state === 'done' || j.state === 'failed')) ? runningId : undefined);
  const chosen = $derived((list ?? []).filter((d) => pick[d.name] && !d.busy).map((d) => d.name));
  /** gewählte Geräte, deren festgelegte Bibliothek älter ist (nur dann gibt es etwas zu entscheiden) */
  const libDevs = $derived((list ?? []).filter((d) => chosen.includes(d.name) && d.libUpdate?.pinned).length);
  // Erstgerät wählbar; Vorgabe: das erste der Liste (auch wenn das gewählte abgewählt wird)
  let firstSel = $state('');
  const first = $derived(chosen.includes(firstSel) ? firstSel : chosen[0]);

  async function start() {
    const n = chosen.length;
    const msg = firstAlone
      ? t('{n} devices are built first. Only if all builds succeed, {first} is flashed and must come back; then the others follow one by one.', { n, first })
      : t('{n} devices are built first. Only if all builds succeed, they are flashed one by one.', { n });
    if (!(await confirmBox(t('Update all'), msg, t('Start')))) return;
    const r = await tryDo(() => post<{ job: string }>('api/update-all', { devices: chosen, firstAlone, first: firstAlone ? first : undefined, lib: newLib && libDevs > 0 }));
    if (r) go(`/jobs/${r.job}`);
  }
  async function cancel() {
    if (await tryDo(() => post('api/update-all/cancel', {}), t('Stops after the current device'))) await load();
  }
</script>

<div class="card stack ua">
  <div class="row">
    <h2 class="grow">{t('Update all')}</h2>
    <button class="small flat" onclick={onclose}>{t('Close')}</button>
  </div>
  <p class="muted small">
    {t('All selected devices are built first – if one build fails, nothing is flashed. Then they are flashed over the network one after the other, never at the same time. Offline devices are skipped.')}
    {t('Not listed: protected devices, devices without OTA (USB only), boards with HTTP OTA (Arduino Mega & Co.) and LoRa devices and gateways.')}
  </p>
  {#if running}
    <div class="notice small row">
      <span class="grow">{t('An update of several devices is running.')} <a href="#/jobs/{running}">{t('Show progress')}</a></span>
      <button class="small danger" onclick={cancel}>{t('Cancel')}</button>
    </div>
  {:else if list === null}
    <p class="muted">{t('Loading …')}</p>
  {:else if !list.length}
    <p class="muted">{t('No device can be updated this way.')}</p>
  {:else}
    <div class="list">
      {#each list as d (d.name)}
        <label class="item" class:dim={!d.online}>
          <input type="checkbox" bind:checked={pick[d.name]} disabled={d.busy} />
          <span class="grow">{d.friendlyName ?? d.name}{#if d.friendlyName}<span class="muted small">{` (${d.name})`}</span>{/if}{#if d.version}<span class="muted small">{` · v${d.version}`}</span>{/if}</span>
          <span class="small" class:ok-text={d.online} class:muted={!d.online}>{d.busy ? t('busy') : d.online ? 'online' : t('offline – will be skipped')}</span>
        </label>
        {#if d.libUpdate}
          <div class="lib small"><span class="muted">{t('New device library')} · {d.libUpdate.from} → {d.libUpdate.to}</span><LibNews u={d.libUpdate} max={2} /></div>
        {/if}
      {/each}
    </div>
    <label class="small opt">
      <input type="checkbox" bind:checked={firstAlone} />
      <span>{t('First one device, then the rest')} <span class="muted">– {t('the first device must come back after the flash (without safe mode) before the others are flashed')}</span></span>
    </label>
    {#if libDevs}
      <label class="small opt">
        <input type="checkbox" bind:checked={newLib} />
        <span>{t('Take the new device library')} <span class="muted">– {t('for {n} of the selected devices', { n: libDevs })}</span></span>
      </label>
    {/if}
    {#if firstAlone && chosen.length > 1}
      <label class="small first">
        <span>{t('First device')}</span>
        <select bind:value={() => first, (v) => (firstSel = v)}>
          {#each chosen as n (n)}<option value={n}>{n}</option>{/each}
        </select>
      </label>
    {/if}
    <div class="row">
      <span class="grow muted small">{t('{n} selected', { n: chosen.length })}</span>
      <button disabled={!chosen.length} onclick={start}>{t('Build and update')}</button>
    </div>
  {/if}
</div>

<style>
  .ua {
    margin-bottom: 16px;
  }
  .ua h2 {
    margin: 0;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .item {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
    padding: 4px 0;
    border-bottom: 1px solid var(--divider);
  }
  /* Checkbox links, Text bricht sauber daneben um (auch bei 390 px) */
  .opt {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 8px;
    align-items: start;
  }
  .opt input {
    margin: 2px 0 0;
  }
  .first {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .first select {
    min-width: 0;
    max-width: 100%;
  }
  .lib {
    padding: 2px 0 6px 26px;
  }
  .item.dim {
    opacity: 0.6;
  }
  .ok-text {
    color: var(--ok);
  }
</style>
