<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A15: Einrichtungs-Checkliste oben im Gerät. Jeder Punkt sagt, was fehlt, und führt mit einem Klick hin. -->
<script module lang="ts">
  export type Fix = 'board' | 'install' | 'haOn';
</script>

<script lang="ts">
  import { put, enc, wiringUrl } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import { live } from '../lib/live.svelte';
  import { fmtAgo } from '../lib/types';
  import { t } from '../lib/i18n.svelte';
  import type { Detail, Tab } from './DevicePanel.svelte';

  let {
    dev,
    hasFw,
    onchanged,
    ontab,
    onfix,
  }: { dev: Detail; hasFw: boolean; onchanged: () => Promise<void> | void; ontab: (t: Tab) => void; onfix: (f: Fix) => void } = $props();

  const s = $derived(dev.setup);
  const rt = $derived(live.runtime[dev.name] ?? dev.runtime);
  const st = $derived(live.status[dev.name] ?? dev.status);

  type Item = { n: number; label: string; ok: boolean | null; text: string; go?: () => void; act?: string };
  const items = $derived.by<Item[]>(() => {
    if (!s) return [];
    const L: Item[] = [];
    L.push({ n: 1, label: t('Board'), ok: !!dev.board, text: dev.board ? (dev.boardName ?? dev.board) : t('no board chosen'), go: () => onfix('board') });
    const net: Record<typeof s.network, [boolean | null, string]> = {
      ok: [true, t('WiFi set')],
      ethernet: [true, t('network cable')],
      lora: [true, 'LoRa'],
      missing: [false, t('WiFi missing')],
      none: [false, t('WiFi missing')],
      off: [null, t('no network block')],
    };
    const [nOk, nText] = net[s.network];
    L.push({ n: 2, label: t('Network'), ok: nOk, text: nText, go: nOk === false ? () => (wifiOpen = !wifiOpen) : () => ontab('blocks'), act: nOk === false ? t('enter now') : undefined });
    if (!s.ha) L.push({ n: 3, label: 'Home Assistant', ok: false, text: t('off'), go: () => onfix('haOn'), act: t('switch on') });
    else if (!s.broker) L.push({ n: 3, label: 'Home Assistant', ok: false, text: t('MQTT broker missing'), go: () => (location.hash = '#/settings'), act: t('to the settings') });
    // Firmware-Broker ok, aber die App selbst ohne MQTT bzw. (noch) nicht verbunden: Warnung (gelb), kein Fehler
    else if (s.appMqtt !== 'ok') L.push({ n: 3, label: 'Home Assistant', ok: null, text: s.appMqtt === 'down' ? t('App MQTT not connected: no update/diagnostic entries in Home Assistant, no online status') : t('App without MQTT: no update/diagnostic entries in Home Assistant, no online status'), go: () => (location.hash = '#/settings'), act: t('to the settings') });
    else L.push({ n: 3, label: 'Home Assistant', ok: true, text: 'MQTT', go: () => ontab('blocks') });
    L.push({
      n: 4,
      label: t('Inputs/outputs'),
      ok: s.io > 0 ? (s.ha && !s.ioHa ? null : true) : null,
      text: s.io ? (s.ha ? t('{n} rows, {m} in HA', { n: s.io, m: s.ioHa }) : t('{n} rows', { n: s.io })) : t('none yet'),
      go: () => ontab('io'),
      act: s.io ? undefined : t('add'),
    });
    const installed = !!dev.installed || !!rt?.report?.version || !!rt?.mdnsVersion;
    L.push({ n: 5, label: t('First install via USB'), ok: installed, text: installed ? t('done') : hasFw ? t('firmware ready') : t('not yet'), go: () => onfix('install'), act: installed ? undefined : t('Install') });
    const seen = rt?.reportAt ?? st?.lastOnline;
    const online = !!rt?.online || !!st?.online;
    L.push({
      n: 6,
      label: s.ha ? t('Online / visible in HA') : t('Online'),
      ok: online ? (s.ha && !rt?.online ? null : true) : installed ? false : null,
      text: rt?.online ? (s.ha ? t('reports to HA') : t('reports via MQTT')) : st?.online ? t('online, not yet in HA') : seen ? t('offline – last seen {ago}', { ago: fmtAgo(seen) }) : t('not seen yet'),
      go: () => ontab('fw'),
    });
    return L;
  });
  const open = $derived(items.filter((i) => i.ok !== true));
  const next = $derived(items.find((i) => i.ok === false) ?? open[0]);
  let collapsed = $state(localStorage.getItem('sketchyard.checklist') === '0');
  $effect(() => localStorage.setItem('sketchyard.checklist', collapsed ? '0' : '1'));

  // WLAN direkt hier nachtragen (wird als Secret gespeichert, nie angezeigt)
  let wifiOpen = $state(false);
  let ssid = $state('');
  let pw = $state('');
  let showPw = $state(false);
  async function saveWifi() {
    if (await tryDo(() => put(`api/devices/${enc(dev.name)}/wifi`, { ssid, password: pw }), t('WiFi saved'))) {
      wifiOpen = false;
      ssid = pw = '';
      await onchanged();
    }
  }
</script>

{#if s}
  <div class="check" class:done={!open.length}>
    <div class="head">
      <button class="flat small tog" onclick={() => (collapsed = !collapsed)} aria-expanded={!collapsed} title={t('Setup checklist')}>
        {collapsed ? '▸' : '▾'}
        {#if !open.length}<span class="okc">✓</span> {t('Set up')}{:else}{t('Setup: {n} of {m} done', { n: items.length - open.length, m: items.length })}{/if}
      </button>
      {#if collapsed && next}
        <button class="flat small nextb" onclick={next.go}>{next.n} {next.label}: {next.text}{next.act ? ` → ${next.act}` : ''}</button>
      {/if}
    </div>
    {#if !collapsed}
      <ol>
        {#each items as i (i.n)}
          <li>
            <button class="item" class:ok={i.ok === true} class:bad={i.ok === false} class:next={next?.n === i.n} onclick={i.go}>
              <span class="num">{i.ok === true ? '✓' : i.ok === false ? '✗' : i.n}</span>
              <span class="lbl">{i.label}</span>
              <span class="txt">{i.text}</span>
              {#if i.act}<span class="act">{i.act} →</span>{/if}
            </button>
            {#if i.n === 4 && s.io > 0}
              <a class="wl small" href={wiringUrl(dev.name)} target="_blank" rel="noopener" title={t('Wiring plan for these rows, to print or to plug in step by step')}>{t('View wiring')} ↗</a>
            {/if}
            {#if i.n === 2 && wifiOpen}
              <form class="wifi" onsubmit={(e) => (e.preventDefault(), saveWifi())}>
                <label class="field">{t('WiFi name')}<input bind:value={ssid} autocomplete="off" /></label>
                <label class="field">{t('WiFi password')}
                  <span class="pwrow"><input type={showPw ? 'text' : 'password'} bind:value={pw} autocomplete="new-password" /><button type="button" class="flat small" onclick={() => (showPw = !showPw)}>{showPw ? t('hide') : t('show')}</button></span>
                </label>
                <p class="muted small">{t('Stored as secret in secrets.yaml, never in the project code.')}</p>
                <div class="row"><span class="grow"></span><button type="button" class="flat small" onclick={() => (wifiOpen = false)}>{t('Cancel')}</button><button class="small" disabled={!ssid.trim()}>{t('Save')}</button></div>
              </form>
            {/if}
          </li>
        {/each}
      </ol>
    {/if}
  </div>
{/if}

<style>
  .check {
    border-bottom: 1px solid var(--divider);
    padding: 4px 8px 6px;
    background: color-mix(in srgb, var(--primary) 4%, var(--card));
  }
  .check.done {
    background: var(--card);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .tog {
    font-weight: 500;
    flex: none;
  }
  .okc {
    color: var(--ok);
  }
  .nextb {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--primary);
  }
  ol {
    list-style: none;
    margin: 2px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .item {
    display: grid;
    grid-template-columns: 22px auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 30px;
    padding: 3px 6px;
    background: none;
    color: var(--text);
    border-radius: 6px;
    text-align: left;
    font-size: 12.5px;
  }
  .item:hover {
    background: var(--hover);
  }
  .num {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 11px;
    background: var(--hover);
    color: var(--text2);
  }
  .ok .num {
    background: color-mix(in srgb, var(--ok) 22%, transparent);
    color: var(--ok);
  }
  .bad .num {
    background: color-mix(in srgb, var(--warn) 22%, transparent);
    color: var(--warn-text);
  }
  .next {
    background: color-mix(in srgb, var(--primary) 9%, transparent);
  }
  .lbl {
    font-weight: 500;
    white-space: nowrap;
  }
  .txt {
    color: var(--text2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* offen ist kein Fehler – nur das Symbol markiert, Text neutral */
  .bad .txt {
    color: var(--text2);
  }
  .act {
    color: var(--primary);
    white-space: nowrap;
  }
  .wl {
    display: inline-block;
    padding: 0 6px 4px 36px;
    color: var(--primary);
  }
  .wifi {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px 6px 8px 36px;
  }
  .wifi input {
    min-width: 0;
    width: 100%;
  }
  .pwrow {
    display: flex;
    gap: 6px;
  }
</style>
