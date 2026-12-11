<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A24: Werte aus Home Assistant aufs Gerät – Liste Name ↔ Entität (+ Attribut), Auswahl per Suche -->
<script module lang="ts">
  export interface HaValueRow {
    name: string;
    entity: string;
    attribute: string;
  }
  export const HA_VALUES_MAX = 16;
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import { t } from '../lib/i18n.svelte';
  import { HA_VALUES_MIN_LIB } from '../lib/minlib';

  let { values = $bindable(), device, libVersion }: { values: HaValueRow[]; device: string; libVersion: string } = $props();

  interface Status {
    configured: boolean;
    connected: boolean;
    error?: string;
    ha: boolean;
    values: { device: string; name: string; value?: string; tooLong?: boolean }[];
  }
  interface Ent {
    id: string;
    name?: string;
    state: string;
    unit?: string;
    attributes: string[];
  }
  let st = $state<Status | null>(null);
  let ents = $state<Ent[] | null>(null);
  let loadingEnts = $state(false);
  let q = $state('');

  onMount(async () => {
    st = await get<Status>('api/havalues').catch(() => null);
  });
  async function loadEnts() {
    if (ents || loadingEnts || !st?.connected) return;
    loadingEnts = true;
    ents = (await tryDo(() => get<Ent[]>('api/havalues/entities'))) ?? null;
    loadingEnts = false;
  }

  const off = $derived(!!st && !st.configured);
  const tooOld = $derived(cmp(libVersion, HA_VALUES_MIN_LIB) < 0);
  function cmp(a: string, b: string) {
    const x = a.split('.').map((n) => parseInt(n, 10) || 0);
    const y = b.split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    return 0;
  }
  const hits = $derived.by(() => {
    if (!ents) return [];
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return ents.filter((e) => e.id.includes(s) || (e.name ?? '').toLowerCase().includes(s)).slice(0, 30);
  });
  const entOf = (id: string) => ents?.find((e) => e.id === id);
  const current = (name: string) => st?.values.find((v) => v.device === device && v.name === name);

  /** Vorschlag für den Namen: aus der Entity-ID, passend zu [a-z][a-z0-9_]{0,23}, eindeutig */
  function suggest(id: string) {
    let base = id.split('.')[1]?.replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '') || 'wert';
    base = base.slice(0, 21);
    let n = base;
    for (let i = 2; values.some((v) => v.name === n); i++) n = `${base}_${i}`.slice(0, 24);
    return n;
  }
  function add(e: Ent) {
    values.push({ name: suggest(e.id), entity: e.id, attribute: '' });
    q = '';
  }
  const validName = (n: string) => /^[a-z][a-z0-9_]{0,23}$/.test(n);
</script>

<div class="hv" class:off>
  {#if off}
    <div class="notice small">
      {#if st?.ha}{t('Home Assistant is not reachable right now – the values cannot be chosen or sent.')}
      {:else}{@html t('Without a Home Assistant connection this block does not work: enter the address of Home Assistant and a long-lived token in the <a href="#/settings">Settings</a>.')}{/if}
    </div>
  {:else if st && !st.connected}
    <div class="notice small">{t('Home Assistant not connected')}{st.error ? ` – ${st.error}` : ''}</div>
  {/if}
  {#if tooOld}<p class="small warn">{t('Needs the device library {v} or newer – update it above.', { v: HA_VALUES_MIN_LIB })}</p>{/if}

  {#each values as v, i (i)}
    {@const e = entOf(v.entity)}
    {@const cur = current(v.name)}
    <div class="hvrow">
      <label class="field hn">{t('Name in the sketch')}<input bind:value={v.name} class:bad={!validName(v.name)} disabled={off} placeholder="aussen" /></label>
      <label class="field he">{t('Entity')}<input bind:value={v.entity} disabled={off} placeholder="sensor.aussentemperatur" onfocus={loadEnts} /></label>
      <label class="field ha">{t('Attribute')}
        {#if e?.attributes.length}
          <select bind:value={v.attribute} disabled={off}><option value="">{t('state')}</option>{#each e.attributes as a (a)}<option value={a}>{a}</option>{/each}{#if v.attribute && !e.attributes.includes(v.attribute)}<option value={v.attribute}>{v.attribute}</option>{/if}</select>
        {:else}
          <input bind:value={v.attribute} disabled={off} placeholder={t('state')} />
        {/if}
      </label>
      <button type="button" class="flat small hr" disabled={off} onclick={() => values.splice(i, 1)}>{t('Remove')}</button>
      <span class="muted small hval mono">
        <code>HaValue {validName(v.name) ? v.name : 'x'}("{v.name}");</code>
        {#if cur?.tooLong}<span class="warn">{t('value longer than 255 bytes – device gets “unknown”')}</span>
        {:else if cur?.value !== undefined}· {t('now: {v}', { v: cur.value })}{/if}
      </span>
    </div>
  {/each}

  {#if values.length < HA_VALUES_MAX}
    <label class="field">{t('Add value from Home Assistant')}
      <input bind:value={q} disabled={off || !st?.connected} onfocus={loadEnts} placeholder={st?.connected ? t('search entity (name or ID)') : t('Home Assistant not connected')} />
    </label>
    {#if loadingEnts}<p class="muted small"><span class="spin"></span> {t('loading entities …')}</p>{/if}
    {#if hits.length}
      <div class="hits">
        {#each hits as h (h.id)}
          <button type="button" class="flat hit" onclick={() => add(h)}>
            <span class="grow"><strong>{h.name ?? h.id}</strong> <span class="muted mono">{h.id}</span></span>
            <span class="mono">{h.state}{h.unit ? ` ${h.unit}` : ''}</span>
          </button>
        {/each}
      </div>
    {:else if q.trim() && ents}<p class="muted small">{t('Nothing found.')}</p>{/if}
  {:else}
    <p class="muted small">{t('At most {n} values per device.', { n: HA_VALUES_MAX })}</p>
  {/if}

  <p class="muted small">{@html t('In the sketch: <code>HaValue outside("outside");</code> → <code>outside.valid()</code>, <code>toFloat()</code>, <code>isOn()</code>, <code>age()</code>, <code>onChange(…)</code>. Fast sensors are sent at most every 5 s (always the latest value). Without a connection to Home Assistant for more than a minute the device gets “unavailable”.')}</p>
  <p class="small warn">{t('The values are stored on the MQTT broker (retained) and every broker user can read them – do not choose sensitive entities (alarm system, locks, presence).')}</p>
</div>

<style>
  .hv {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .hv.off .hvrow,
  .hv.off .field {
    opacity: 0.55;
  }
  .hvrow {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) minmax(0, 1fr) auto;
    grid-template-areas: 'n e a r' 'v v v v';
    gap: 4px 8px;
    align-items: end;
    padding: 6px 0 8px;
    border-bottom: 1px solid var(--divider);
  }
  @media (max-width: 700px) {
    .hvrow {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: 'n r' 'e e' 'a a' 'v v';
    }
  }
  .hn {
    grid-area: n;
  }
  .he {
    grid-area: e;
  }
  .ha {
    grid-area: a;
  }
  .hr {
    grid-area: r;
  }
  .hval {
    grid-area: v;
    overflow-wrap: anywhere;
  }
  .hvrow input,
  .hvrow select {
    min-width: 0;
    width: 100%;
  }
  input.bad {
    border-color: var(--err);
  }
  .hits {
    display: flex;
    flex-direction: column;
    max-height: 260px;
    overflow-y: auto;
    border: 1px solid var(--divider);
    border-radius: 6px;
  }
  .hit {
    display: flex;
    gap: 8px;
    text-align: left;
    padding: 4px 8px;
    border-radius: 0;
    font-size: 12.5px;
  }
  .hit .grow {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .warn {
    color: var(--warn-text);
  }
</style>
