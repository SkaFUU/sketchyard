<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script module lang="ts">
  // „Steuern freigeben“ gilt je Gerät für diese Sitzung (bis die Seite neu geladen wird)
  const control = $state<Record<string, boolean>>({});
</script>

<script lang="ts">
  import { t, locale } from '../lib/i18n.svelte';
  import { onMount } from 'svelte';
  import { get, post, enc } from '../lib/api';
  import { confirmBox } from '../lib/dialog.svelte';
  import { tryDo } from '../lib/toast.svelte';

  // SY_WATCH: Live-Wertetabelle (wie „Variable beobachten“ in TIA). Das Gerät sendet nur, solange die
  // Tabelle offen ist (Anforderung alle 30 s, das Gerät hört nach 60 s ohne Anforderung von selbst auf).
  let { device }: { device: string } = $props();

  type Item = { n: string; t: string; rw: boolean; min?: number; max?: number; v: number | boolean | string | null };
  type View = {
    supported: boolean;
    reason?: string;
    connected: boolean;
    canWrite: boolean;
    writeReason?: string;
    items: Item[];
    complete: boolean;
    lastAt?: number;
    requestedAt?: number;
    ack?: { n: string; ok: boolean; v?: unknown; err?: string; at: number };
    now: number;
  };
  let view = $state<View | null>(null);
  let err = $state('');
  let edit = $state<Record<string, string>>({});
  let sentAt = 0;

  const url = () => `api/devices/${enc(device)}/watch`;
  async function request(on: boolean) {
    try {
      await post(url(), { on });
      sentAt = Date.now();
      err = '';
    } catch (e) {
      err = (e as Error).message;
    }
  }
  async function load() {
    try {
      view = await get<View>(url());
    } catch (e) {
      err = (e as Error).message;
    }
  }

  onMount(() => {
    void load().then(() => {
      if (view?.supported) void request(true);
    });
    const tick = setInterval(() => {
      void load();
      // noch keine vollständige Liste: alle 5 s neu anfragen (erstes watch/set direkt nach dem Verbinden kann verloren gehen), sonst alle 30 s verlängern
      if (view?.supported && view.connected && Date.now() - sentAt > (view.complete ? 30000 : 5000)) void request(true);
    }, 1000);
    // kein on:false beim Schließen: ein anderer Tab/Benutzer schaut evtl. noch zu – das Gerät hört nach 60 s von selbst auf
    return () => clearInterval(tick);
  });

  const live = $derived(!!view?.lastAt && view.now - view.lastAt < 3000 && view.complete);
  const anyRw = $derived(!!view?.items.some((i) => i.rw));
  const on = $derived(!!control[device] && !!view?.canWrite);

  async function toggleControl() {
    if (control[device]) {
      control[device] = false;
      return;
    }
    const ok = await confirmBox(
      t('Enable control'),
      t('Values are changed directly in the running device – outputs, motors or heating can react immediately. Only change values when you can see the plant and it is safe. Every change is logged on the device (who, old → new).'),
      t('Enable control'),
      true,
    );
    if (ok) control[device] = true;
  }

  const fmt = (it: Item) => {
    if (it.v === null || it.v === undefined) return '–';
    if (typeof it.v === 'boolean') return it.v ? 'TRUE' : 'FALSE';
    if (typeof it.v === 'number') return it.t === 'f32' || it.t === 'f64' ? it.v.toLocaleString(locale(), { maximumSignificantDigits: 7 }) : String(it.v);
    return `"${it.v}"`;
  };

  async function write(it: Item, v: number | boolean) {
    await tryDo(() => post(`${url()}/write`, { n: it.n, v }));
  }
  function writeText(it: Item) {
    const raw = (edit[it.n] ?? '').trim().replace(',', '.');
    const v = Number(raw);
    if (raw === '' || !Number.isFinite(v)) {
      err = t('“{n}”: please enter a number', { n: it.n });
      return;
    }
    err = '';
    void write(it, v).then(() => (edit[it.n] = ''));
  }
  const ackText = (a: NonNullable<View['ack']>) => (a.ok ? t('{n} set to {v}', { n: a.n, v: String(a.v) }) : t('{n}: refused by the device ({err})', { n: a.n, err: a.err ?? '?' }));
</script>

<div class="wrap">
  <div class="head row">
    <strong>{t('Watch {device}', { device })}</strong>
    {#if view?.supported}
      <span class="dot" class:on={live}></span><span class="muted small">{live ? t('live') : view.connected ? t('waiting for the device …') : t('MQTT not connected')}</span>
    {/if}
    <span class="grow"></span>
    {#if anyRw}
      {#if view?.canWrite}
        <button class="small" class:danger={on} onclick={toggleControl}>{on ? t('Stop control') : t('Enable control')}</button>
      {:else}
        <span class="muted small" title={view?.writeReason}>{t('read only')}</span>
      {/if}
    {/if}
  </div>
  <div class="body">
    {#if view && !view.supported}
      <div class="muted">{view.reason}</div>
    {:else if !view?.items.length}
      <div class="muted">
        {view?.complete
          ? t('The sketch watches no variables. Mark them with SY_WATCH(variable, "Name") or SY_WATCH_RW(variable, "Name", min, max).')
          : t('Waiting for the list of variables. The device needs the library 0.21 and SY_WATCH in the sketch.')}
      </div>
    {:else}
      <table>
        <thead><tr><th>{t('Name')}</th><th>{t('Type')}</th><th class="v">{t('Value')}</th>{#if on}<th>{t('Change')}</th>{/if}</tr></thead>
        <tbody>
          {#each view.items as it (it.n)}
            <tr class:stale={!live}>
              <td>{it.n}{#if it.rw}<span class="rw" title={t('writable from {min} to {max}', { min: it.min ?? '', max: it.max ?? '' })}>RW</span>{/if}</td>
              <td class="muted mono">{it.t}</td>
              <td class="v mono">{fmt(it)}</td>
              {#if on}
                <td>
                  {#if it.rw && it.t === 'bool'}
                    <button class="small" onclick={() => write(it, true)}>TRUE</button>
                    <button class="small" onclick={() => write(it, false)}>FALSE</button>
                  {:else if it.rw}
                    <form class="row" onsubmit={(e) => (e.preventDefault(), writeText(it))}>
                      <input class="small mono" inputmode="decimal" bind:value={edit[it.n]} placeholder={`${it.min} … ${it.max}`} />
                      <button class="small">{t('Write')}</button>
                    </form>
                  {/if}
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
    {#if view?.ack && view.now - view.ack.at < 15000}<div class="small ack" class:bad={!view.ack.ok}>{ackText(view.ack)}</div>{/if}
    {#if err}<div class="small bad">{err}</div>{/if}
    {#if on}<div class="small muted">{t('Changes are not saved: after a restart the sketch starts with its own values again.')}</div>{/if}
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
    gap: 8px;
  }
  .body {
    flex: 1;
    overflow: auto;
    padding: 6px 10px;
  }
  table {
    border-collapse: collapse;
    width: 100%;
  }
  th,
  td {
    text-align: left;
    padding: 3px 8px;
    border-bottom: 1px solid var(--divider);
    vertical-align: middle;
  }
  th {
    font-weight: 600;
    color: var(--text2);
    font-size: 12px;
  }
  td.v {
    font-weight: 600;
  }
  tr.stale td.v {
    opacity: 0.5;
  }
  .rw {
    margin-left: 6px;
    font-size: 10px;
    padding: 0 4px;
    border-radius: 4px;
    border: 1px solid var(--warn-text);
    color: var(--warn-text);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--text2);
    opacity: 0.5;
  }
  .dot.on {
    background: var(--ok, #2e7d32);
    opacity: 1;
  }
  input {
    width: 110px;
    padding: 2px 6px;
  }
  .ack {
    margin-top: 6px;
  }
  .bad {
    color: var(--err);
  }
  button.danger {
    border-color: var(--err);
    color: var(--err);
  }
</style>
