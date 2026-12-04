<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, patch, enc, fmtTime, fwDate } from '../lib/api';
  import { live, onJobFinished } from '../lib/live.svelte';
  import { tryDo } from '../lib/toast.svelte';
  import { go } from '../lib/router.svelte';
  import { buildDevice, flashOta } from '../lib/actions';
  import { confirmBox } from '../lib/dialog.svelte';
  import { fmtUptime, resetText, type DeviceSummary } from '../lib/types';
  import { t } from '../lib/i18n.svelte';

  interface Found {
    instance: string;
    host?: string;
    ip?: string;
    port?: number;
    txt: Record<string, string>;
    device?: string;
  }
  let devices = $state<DeviceSummary[] | null>(null);
  let discovered = $state<Found[]>([]);

  async function load() {
    devices = await get<DeviceSummary[]>('api/devices');
    discovered = await get('api/discovered');
  }
  onMount(() => {
    void load();
    const off = onJobFinished(() => void load());
    const timer = setInterval(() => void load(), 30000);
    return () => {
      off();
      clearInterval(timer);
    };
  });

  const busy = (d: DeviceSummary, kind: string) => live.jobs.some((j) => j.device === d.name && j.kind === kind && (j.state === 'running' || j.state === 'queued'));
  const st = (d: DeviceSummary) => live.status[d.name] ?? d.status;

  async function build(d: DeviceSummary) {
    if (await buildDevice(d.name)) go(`/device/${enc(d.name)}`);
  }
  async function flash(d: DeviceSummary) {
    if (await flashOta(d)) go(`/device/${enc(d.name)}`);
  }
  /** Firmware ohne FW_VERSION gebaut */
  const NOVER = $derived(t('without version number – parameter FW_VERSION missing'));
  /** Warum „Flashen“ nicht geht – steht sichtbar neben dem Knopf */
  function flashBlock(d: DeviceSummary): string {
    if (d.error) return '';
    if (!d.host) return t('OTA address missing');
    if (!d.latestFirmware) return t('build first');
    return '';
  }

  async function refresh() {
    await tryDo(() => post('api/status/refresh'), t('Status updated'));
    await load();
  }

  // ---------- Im Netzwerk gefunden → übernehmen ----------
  // Ausgeblendete (z. B. fremde Produktivgeräte) – pro Browser gemerkt
  let hidden = $state<string[]>(JSON.parse(localStorage.getItem('sy-hidden-found') ?? '[]'));
  let showHidden = $state(false);
  function setHidden(f: Found, on: boolean) {
    hidden = on ? [...hidden, f.instance] : hidden.filter((h) => h !== f.instance);
    localStorage.setItem('sy-hidden-found', JSON.stringify(hidden));
  }
  const unknownAll = $derived(discovered.filter((f) => !f.device));
  const unknown = $derived(unknownAll.filter((f) => showHidden || !hidden.includes(f.instance)));
  const hiddenCount = $derived(unknownAll.filter((f) => hidden.includes(f.instance)).length);
  /** Vorschlag: vorhandenes Gerät, dessen Name/Projekt/Adresse zum gefundenen passt (z. B. „Heatpump“ ↔ heatpump_legacy_v2). */
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  /** Alle passenden Geräte; nur bei genau einem gibt es den Ein-Klick-Vorschlag. */
  function candidates(f: Found): DeviceSummary[] {
    const n = norm(label(f));
    if (!n || !devices) return [];
    const ip = f.ip ?? '';
    return devices.filter(
      (d) =>
        !d.error &&
        (norm(d.name) === n ||
          (!!d.host && (norm(d.host.replace(/\.local$/, '')) === n || d.host === ip)) ||
          (n.length >= 4 && (norm(d.name).includes(n) || norm(d.project ?? '').includes(n)))),
    );
  }
  const label = (f: Found) => f.instance.replace(/\._arduino\._tcp\.local\.?$/, '');
  /** Adresse: mDNS-Name, wenn das Gerät einen hat (ESP/Pico), sonst IP (z. B. Mega mit JAndrassy-OTA). */
  const addrOf = (f: Found) => (f.port === 65280 || !f.host ? (f.ip ?? '') : f.host.replace(/\.$/, ''));
  function adopt(f: Found) {
    const q = new URLSearchParams({ from: '1', name: label(f).replace(/[^A-Za-z0-9_-]/g, '-'), host: addrOf(f), ip: f.ip ?? '', port: String(f.port ?? ''), board: f.txt.board ?? '', auth: f.txt.auth_upload ?? '' });
    if (f.port === 65280) q.set('method', 'http');
    go(`/new?${q}`);
  }
  let assignTo = $state<Record<string, string>>({});
  async function assign(f: Found, to?: string) {
    const name = to ?? assignTo[f.instance];
    if (!name) return;
    const host = addrOf(f);
    if (!(await confirmBox(t('Assign device'), f.port ? t('Take address {host} and port {port} into the definition of “{name}”?', { host, port: f.port, name }) : t('Take address {host} into the definition of “{name}”?', { host, name }), t('Take over')))) return;
    if (await tryDo(() => patch(`api/devices/${enc(name)}/ota`, { host, port: f.port ?? null }), t('{name}: address taken over', { name }))) await load();
  }
</script>

<div class="row head">
  <h1 class="grow">{t('Devices')}</h1>
  <button class="flat" onclick={refresh}>{t('Check status')}</button>
  <a class="btn flat" href="#/projects">{t('Import sketch')}</a>
  <a class="btn" href="#/new">+ {t('Device')}</a>
</div>

{#if devices === null}
  <p class="muted">{t('Loading …')}</p>
{:else if devices.length === 0}
  <div class="card empty stack">
    <h2>{t('No devices yet')}</h2>
    <p class="muted">{t('A device is a board with a fixed core, libraries and OTA address that uses a project (sketch). Devices on the network with ArduinoOTA show up below and can be taken over.')}</p>
    <div class="row"><a class="btn" href="#/projects">{t('Import sketch')}</a><a class="btn flat" href="#/new">{t('Add device')}</a></div>
  </div>
{:else}
  <div class="grid">
    {#each devices as d (d.name)}
      {@const s = st(d)}
      <div class="card dev" class:prot={d.protected}>
        <div class="top">
          <span class="dot" class:on={s?.online || live.runtime[d.name]?.online} title={live.runtime[d.name]?.online ? t('online (reports via MQTT)') : s?.online ? `online (${s.via})` : 'offline'}></span>
          <a class="name" href="#/device/{enc(d.name)}">{d.name}</a>
          <span class="muted small">{s?.online || live.runtime[d.name]?.online ? 'online' : 'offline'}</span>
          {#if d.protected}<span class="badge lock" title={t('Protected: flashing only after typing the name, not from Home Assistant')}>🔒 {t('protected')}</span>{/if}
          <span class="grow"></span>
          {#if d.error}<span class="badge err">{t('Definition faulty')}</span>
          {:else if d.lastBuild && !d.lastBuild.ok}<span class="badge err" title={t('Last build {time}', { time: fmtTime(d.lastBuild.at) })}>{t('Build failed')}</span>
          {:else if d.updateDue}<span class="badge info" title={t('Newer firmware built than last flashed')}>{t('Update ready')}</span>{/if}
        </div>

        {#if d.error}
          <div class="notice err small">{d.error}</div>
        {:else}
          {@const r = live.runtime[d.name] ?? d.runtime}
          {@const running = r?.report?.version ?? r?.mdnsVersion}
          {#if running && d.installed?.version && running !== d.installed.version && (r?.reportAt ?? 0) > d.installed.at}
            <div class="notice small">{t('Device reports v{running}, v{flashed} was flashed – the new firmware probably crashed and the device fell back to the previous one (rollback). Check the log.', { running, flashed: d.installed.version })}</div>
          {/if}
          {#if r?.report?.safe_mode}
            <div class="notice err small"><strong>{t('Safe mode')}</strong> – {t('own code is not running ({why}). Flash new firmware or use “Start normally” on the device.', { why: r.report.boots ? t('{n} failed starts', { n: r.report.boots - 1 }) : t('on command') })}</div>
          {/if}
          <div class="ver">
            <div>
              <!-- „läuft“ nur, wenn das Gerät es selbst meldet; sonst weiß die App nur, was sie geflasht hat -->
              {#if running}
                <div class="k" title={r?.report ? t('reported by the device (block status)') : t('reported by the device (mDNS)')}>{t('running')}</div>
                <div class="v">v{running}</div>
                <div class="muted small">{r?.report?.uptime !== undefined ? t('for {time}', { time: fmtUptime(r.report.uptime) }) : t('per device')}</div>
              {:else}
                <div class="k" title={t('Last flashed via Sketchyard – the device does not report whether it is still running (block status)')}>{t('flashed')}</div>
                <div class="v">{#if d.installed}{#if d.installed.version}v{d.installed.version}{:else}<span class="muted small" title={NOVER}>{t('no version')}</span>{/if}{:else}<span class="muted">{t('unknown')}</span>{/if}</div>
                <div class="muted small">{d.installed ? fwDate(d.installed.id) : t('never via Sketchyard')}</div>
              {/if}
            </div>
            <div>
              <div class="k">{t('built')}</div>
              <div class="v">{#if d.latestFirmware}{#if d.latestFirmware.version}v{d.latestFirmware.version}{:else}<span class="muted small" title={NOVER}>{t('no version')}</span>{/if}{:else}<span class="muted">–</span>{/if}</div>
              <div class="muted small">{d.latestFirmware ? fwDate(d.latestFirmware.id) : t('never')}</div>
            </div>
          </div>
          {#if d.lastFlash && !d.lastFlash.ok}<div class="small"><span class="badge err">{t('last flash failed')}</span> <span class="muted">{fmtTime(d.lastFlash.at)}</span></div>{/if}
          <dl>
            {#if r?.report?.reset}
              <dt title={t('Reason of the last start, reported by the device')}>{t('Start')}</dt>
              <dd class:warn-text={/watchdog|absturz|unterspannung|crash|brownout/i.test(r.report.reset)}>{resetText(r.report.reset)}{#if r.report.at}&nbsp;<span class="muted small">({t('last at: {at}', { at: r.report.at })})</span>{/if}</dd>
            {/if}
            <dt>{t('Address')}</dt>
            <dd>{#if d.host}{d.host}{#if s?.ip && s.ip !== d.host}&nbsp;<span class="muted">({s.ip})</span>{/if}{:else}<span class="muted">{t('not set')}</span>{/if}</dd>
            <dt>Board</dt>
            <dd title={d.fqbn}>{d.board} <span class="muted small">· {d.core}</span>{#if d.knownBad} <span class="badge warn" title={d.knownBad}>⚠ {t('core problem')}</span>{/if}</dd>
          </dl>
        {/if}
        <div class="row actions">
          <button onclick={() => build(d)} disabled={!!d.error || busy(d, 'build')}>{#if busy(d, 'build')}<span class="spin"></span>{/if}{t('Build')}</button>
          {#if d.ota || d.error}
            {@const why = flashBlock(d)}
            <button class="flat" onclick={() => flash(d)} disabled={!!d.error || !!why || busy(d, 'flash')} title={why}>{#if busy(d, 'flash')}<span class="spin"></span>{/if}{d.protected ? '🔒 ' : ''}{t('Flash')}</button>
          {/if}
          <span class="grow"></span>
          <a class="btn flat" href="#/device/{enc(d.name)}">{t('Open')}</a>
        </div>
        {#if d.ota || d.error}
          {@const why = flashBlock(d)}
          {#if why}<div class="muted small why">{t('Flash:')} {why}</div>{/if}
        {:else}
          <div class="muted small why" title={t('This board cannot do OTA. Flash via USB in the workspace (tab Firmware).')}>{t('Flashing via USB only')}</div>
        {/if}
      </div>
    {/each}
  </div>
{/if}

{#if unknownAll.length}
  <h2 class="sect">{t('Found on the network')} <span class="muted small">{t('ArduinoOTA via mDNS, not yet assigned to a device – first check whether it already exists as a device')}</span></h2>
  <div class="card found">
    {#if unknown.length}
      <table>
        <thead><tr><th>{t('Name')}</th><th>{t('Address')}</th><th>Board</th><th>{t('Password')}</th><th class="act">{t('What to do?')}</th></tr></thead>
        <tbody>
          {#each unknown as f (f.instance)}
            {@const cands = candidates(f)}
            {@const sug = cands.length === 1 ? cands[0] : undefined}
            {@const isHidden = hidden.includes(f.instance)}
            <tr class:dim={isHidden}>
              <td><strong>{label(f)}</strong></td>
              <td>
                <div>{addrOf(f) || '–'}</div>
                <div class="muted small">{[f.ip && f.ip !== addrOf(f) ? f.ip : '', f.port ? `Port ${f.port}` : ''].filter(Boolean).join(' · ')}</div>
              </td>
              <td class="mono small" data-k="Board">{f.txt.board ?? '–'}</td>
              <td data-k={t('Password')}>{f.txt.auth_upload === 'yes' ? t('yes') : t('no')}</td>
              <td class="act">
                <div class="stack-act">
                  {#if sug}
                    <div class="row">
                      <span class="small">{t('Belongs to')} <a href="#/device/{enc(sug.name)}">{sug.name}</a>?</span>
                      <button class="small flat" onclick={() => assign(f, sug.name)}>{t('Yes, take the address')}</button>
                    </div>
                  {:else if cands.length > 1}
                    <div class="small">{t('Fits several devices:')} {#each cands as c, i (c.name)}{i ? ', ' : ''}<a href="#/device/{enc(c.name)}">{c.name}</a>{/each} – {t('choose the right one below.')}</div>
                  {/if}
                  <div class="row">
                    {#if devices?.length}
                      <!-- Auswahl = zuordnen (mit Rückfrage) – kein eigener Knopf -->
                      <select
                        bind:value={assignTo[f.instance]}
                        title={t('Take the address into an existing device')}
                        onchange={async () => {
                          await assign(f);
                          assignTo[f.instance] = '';
                        }}
                      >
                        <option value="">{sug ? t('assign to another device …') : t('assign to existing device …')}</option>
                        {#each devices.filter((d) => !d.error) as d (d.name)}<option value={d.name}>{d.name}</option>{/each}
                      </select>
                    {/if}
                    <span class="links small">
                      <button class="link" onclick={() => adopt(f)} title={t('Only if there is no device for it yet')}>{t('add new')}</button>
                      ·
                      <button class="link" onclick={() => setHidden(f, !isHidden)} title={t('Foreign device (not managed with Sketchyard) – only in this browser')}>{isHidden ? t('show') : t('hide')}</button>
                    </span>
                  </div>
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
    {#if hiddenCount}<button class="small flat" onclick={() => (showHidden = !showHidden)}>{showHidden ? t('Hide hidden ones') : t('Show {n} hidden', { n: hiddenCount })}</button>{/if}
  </div>
{/if}

<style>
  .head {
    margin-bottom: 12px;
  }
  .head h1 {
    margin: 0;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
    gap: 16px;
  }
  .dev {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .dev.prot {
    border-top: 3px solid var(--warn);
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .name {
    font-size: 16px;
    font-weight: 500;
    color: var(--text);
    word-break: break-all;
  }
  .ver {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    padding: 10px 12px;
    background: var(--hover);
    border-radius: 8px;
  }
  .k {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text2);
  }
  .v {
    font-size: 18px;
    font-weight: 500;
  }
  dl {
    display: grid;
    grid-template-columns: 64px 1fr;
    gap: 4px 10px;
    margin: 0;
  }
  dt {
    color: var(--text2);
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .actions {
    margin-top: auto;
    border-top: 1px solid var(--divider);
    padding-top: 10px;
    flex-wrap: nowrap;
  }
  .why {
    margin-top: -6px;
  }
  .empty {
    max-width: 640px;
  }
  .sect {
    margin: 28px 0 10px;
    display: flex;
    gap: 10px;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .found {
    padding: 4px 8px;
    overflow-x: auto;
  }
  .found td {
    vertical-align: middle;
  }
  .act {
    text-align: right;
  }
  /* Handy: jede Fundstelle als Block statt 5 Spalten */
  @media (max-width: 700px) {
    .name {
      display: inline-block;
      padding: 6px 0;
    }
    .found thead {
      display: none;
    }
    .found tr {
      display: block;
      padding: 8px 0;
      border-bottom: 1px solid var(--divider);
    }
    .found td {
      display: block;
      border: 0;
      padding: 2px 4px;
      text-align: left;
    }
    .found td[data-k]::before {
      content: attr(data-k) ': ';
      color: var(--text2);
      font-family: inherit;
    }
    .found .act .row {
      justify-content: flex-start;
    }
  }
  .act .row {
    justify-content: flex-end;
    flex-wrap: wrap;
  }
  .stack-act {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  tr.dim td {
    opacity: 0.55;
  }
  .badge.lock {
    background: color-mix(in srgb, var(--warn) 22%, transparent);
    color: var(--warn-text);
  }
</style>
