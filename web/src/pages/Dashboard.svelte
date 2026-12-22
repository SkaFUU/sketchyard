<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, patch, enc, fmtTime, fwDate } from '../lib/api';
  import { live, onJobFinished } from '../lib/live.svelte';
  import { tryDo } from '../lib/toast.svelte';
  import { go } from '../lib/router.svelte';
  import { buildDevice, cleanHaOrphans, deleteDevice, deviceCommand, flashOta, otaAddr } from '../lib/actions';
  import { confirmBox } from '../lib/dialog.svelte';
  import { fmtAgo, type DeviceSummary } from '../lib/types';
  import MoreMenu, { type MenuItem } from '../components/MoreMenu.svelte';
  import Icon from '../components/Icon.svelte';
  import DevLog from '../components/DevLog.svelte';
  import UpdateAll from '../components/UpdateAll.svelte';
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
  let showUpdateAll = $state(false);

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
    if (await flashOta(d, undefined, load)) go(`/device/${enc(d.name)}`);
  }
  /** Warum „Flashen“ nicht geht – steht sichtbar neben dem Knopf */
  function flashBlock(d: DeviceSummary): string {
    if (d.error) return '';
    if (!otaAddr(d)) return t('OTA address missing');
    if (!d.latestFirmware) return t('build first');
    return '';
  }

  /** ⋯ → „Löschen …“ (0.24): Gerät + HA-Einträge + Projekt in einem Schritt */
  async function remove(d: DeviceSummary) {
    if (await deleteDevice(d)) await load();
  }
  const dev = (d: DeviceSummary, q = '') => go(`/device/${enc(d.name)}${q}`);
  /** ⋯ der Karte (0.24): alles Seltenere, mit Icons; Löschen rot unten */
  function menu(d: DeviceSummary, online: boolean, safe: boolean): MenuItem[] {
    const why = d.ota ? flashBlock(d) : t('Flashing via USB only');
    const ok = !d.error;
    return [
      { icon: 'open', label: t('Open'), run: () => dev(d) },
      ok ? { icon: 'check', label: t('Build only (check)'), run: () => build(d), disabled: busy(d, 'build') } : null,
      ok ? { icon: 'install', label: t('Install …'), run: () => dev(d, '?do=install') } : null,
      ok && d.ota ? { icon: 'update', label: `${d.protected ? '🔒 ' : ''}${t('Flash newest over WiFi')}`, run: () => flash(d), disabled: !!why || busy(d, 'flash'), title: why } : null,
      ok && d.blocks?.watch ? { icon: 'watch', label: t('Live values (SY_WATCH)'), run: () => dev(d, '?do=watch') } : null,
      ok ? { icon: 'chip', label: t('Firmware versions and USB …'), run: () => dev(d, '?do=fw') } : null,
      ok ? { icon: 'broom', label: t('Remove orphaned entries …'), run: () => cleanHaOrphans(d), title: t('Home Assistant entries of deleted pin rows: preview, then remove') } : null,
      ok && d.blocks?.status && !safe ? { icon: 'restart', label: t('Restart'), run: () => deviceCommand(d, 'restart'), disabled: !online, title: online ? undefined : t('Device does not report') } : null,
      null,
      { icon: 'trash', label: t('Delete …'), danger: true, run: () => remove(d) },
    ].filter((x, i, a) => x !== null || (i > 0 && a[i - 1] !== null)) as MenuItem[];
  }
  // Log als Fenster über der Übersicht (0.24)
  let logDev = $state<string | null>(null);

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
  <button class="flat ib" onclick={refresh}><Icon name="refresh" />{t('Check status')}</button>
  {#if devices?.length}<button class="flat ib" onclick={() => (showUpdateAll = !showUpdateAll)}><Icon name="all" />{t('Update all')} …</button>{/if}
  <a class="btn flat ib" href="#/projects"><Icon name="import" />{t('Import sketch')}</a>
</div>

<!-- großer Knopf „Neues Gerät“ (0.24), unten rechts schwebend -->
<a class="btn fab" href="#/new" title={t('Add device')}><Icon name="plus" size={22} /><span>{t('New device')}</span></a>

{#if showUpdateAll}<UpdateAll onclose={() => (showUpdateAll = false)} />{/if}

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
      {@const r = live.runtime[d.name] ?? d.runtime}
      {@const running = r?.report?.version ?? r?.mdnsVersion}
      {@const isOn = !!s?.online || !!r?.online}
      {@const seen = Math.max(s?.lastOnline ?? 0, r?.reportAt ?? 0)}
      {@const safe = !!r?.report?.safe_mode}
      {@const ver = running ?? d.installed?.version}
      {@const upd = !d.error && (d.updateDue || d.libOutdated)}
      {@const working = busy(d, 'build') || busy(d, 'flash')}
      <!-- Karte (0.24): Status, Name, Projekt; darunter kurz Board/Version/Zustand; unten 2–3 Hauptaktionen + ⋯ -->
      <div class="card dev" class:prot={d.protected} class:safe class:bad={!!d.error}>
        <div class="top">
          <span class="stat" class:on={isOn && !safe} class:err={!!d.error || safe} title={r?.online ? t('online (reports via MQTT)') : s?.online ? `online (${s.via})` : 'offline'}>
            {#if working}<span class="spin"></span>{:else}<Icon name="chip" size={20} />{/if}
          </span>
          <div class="ttl">
            <a class="name" href="#/device/{enc(d.name)}">{d.name}</a>
            <div class="sub small">{#if d.project}<Icon name="file" size={14} />{d.project}{:else}<span class="muted">{t('no project')}</span>{/if}</div>
          </div>
          {#if d.protected}<span class="lock" title={t('Protected: flashing only after typing the name, not from Home Assistant')}><Icon name="lock" size={16} /></span>{/if}
          <MoreMenu items={menu(d, !!r?.online, safe)} />
        </div>

        <div class="meta small">
          <span title={d.fqbn}>{d.boardName ?? d.board ?? '–'}</span>
          {#if !d.error}
            <span class="sep">·</span>
            <span title={running ? t('reported by the device') : t('Last flashed via Sketchyard – the device does not report whether it is still running (block status)')}>{ver ? `v${ver}` : d.installed ? t('no version') : t('not installed yet')}</span>
            <span class="sep">·</span>
            <span class:ok-text={isOn} class:muted={!isOn}>{isOn ? 'online' : seen ? t('last seen {ago}', { ago: fmtAgo(seen) }) : t('not seen yet')}</span>
          {/if}
        </div>

        {#if d.error}
          <div class="notice err small">{t('Definition faulty')}: {d.error}</div>
        {:else}
          {#if safe}<div class="notice err small">{t('Safe mode')}{#if r?.report} – {t('own code is not running ({why}). Flash new firmware or use “Start normally” on the device.', { why: r.report.boots ? t('{n} failed starts', { n: r.report.boots - 1 }) : t('on command') })}{/if}</div>{/if}
          {#if d.lastBuild && !d.lastBuild.ok}<div class="tag err small" title={t('Last build {time}', { time: fmtTime(d.lastBuild.at) })}>{t('Build failed')}</div>{/if}
          {#if d.lastFlash && !d.lastFlash.ok}<div class="tag err small" title={fmtTime(d.lastFlash.at)}>{t('last flash failed')}</div>{/if}
          {#if running && d.installed?.version && running !== d.installed.version && (r?.reportAt ?? 0) > d.installed.at}
            <div class="notice small">{t('Device reports v{running}, v{flashed} was flashed – the new firmware probably crashed and the device fell back to the previous one (rollback). Check the log.', { running, flashed: d.installed.version })}</div>
          {/if}
          {#if d.knownBad}<div class="tag warn small" title={d.knownBad}>⚠ {t('core problem')}</div>{/if}
          {#if upd}
            <div class="update small">
              {#if d.updateDue}<strong>{t('Update available')}</strong>{#if d.latestFirmware?.version}&nbsp;v{d.latestFirmware.version}{/if}<span class="muted">&nbsp;· {t('built')} {d.latestFirmware ? fwDate(d.latestFirmware.id) : ''}</span>
              {:else}<strong>{t('Library outdated')}</strong><span class="muted">&nbsp;· {t('install again to update it')}</span>{/if}
            </div>
          {/if}
        {/if}

        <div class="actions">
          {#if upd}<a class="cact primary" href="#/device/{enc(d.name)}?do=install" title={t('Build and put it on the device')}><Icon name="update" />{t('Update')}</a>{/if}
          {#if !d.error && !d.installed && !upd}<a class="cact primary" href="#/device/{enc(d.name)}?do=install"><Icon name="install" />{t('Install')}</a>{/if}
          <a class="cact" href="#/device/{enc(d.name)}"><Icon name="edit" />{t('Edit')}</a>
          <button class="cact" disabled={!!d.error || !d.blocks?.logs} onclick={() => (logDev = d.name)} title={d.blocks?.logs ? t('Messages from the device (block logs)') : t('Messages from the device need the block “logs”')}><Icon name="logs" />{t('Logs')}</button>
        </div>
      </div>
    {/each}
  </div>
{/if}

<svelte:window onkeydown={(e) => { if (logDev && e.key === 'Escape') logDev = null; }} />
{#if logDev}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="backdrop" onclick={() => (logDev = null)}>
    <div class="logwin card" onclick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('Live log {device}', { device: logDev })} tabindex="-1">
      <div class="logbody">{#key logDev}<DevLog device={logDev} />{/key}</div>
      <div class="row logfoot">
        <a class="btn flat" href="#/device/{enc(logDev)}?do=log">{t('Open')}</a>
        <span class="grow"></span>
        <button onclick={() => (logDev = null)}>{t('Close')}</button>
      </div>
    </div>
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
<div class="fabspace"></div>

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
  .ib {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  /* Karte (0.24): flach, Statusring links, Aktionen als Textknöpfe unten */
  .dev {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px 14px 0;
    border-left: 4px solid transparent;
  }
  .dev.prot {
    border-left-color: var(--warn);
  }
  .dev.safe,
  .dev.bad {
    border-left-color: var(--err);
  }
  .top {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .stat {
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--text2);
    background: color-mix(in srgb, var(--text2) 14%, transparent);
  }
  .stat.on {
    color: var(--ok);
    background: color-mix(in srgb, var(--ok) 16%, transparent);
  }
  .stat.err {
    color: var(--err);
    background: color-mix(in srgb, var(--err) 16%, transparent);
  }
  .ttl {
    flex: 1;
    min-width: 0;
  }
  .name {
    display: block;
    font-size: 16px;
    font-weight: 500;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--text2);
    overflow-wrap: anywhere;
  }
  .lock {
    color: var(--warn-text);
    display: inline-flex;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 6px;
    color: var(--text2);
  }
  .sep {
    color: var(--divider);
  }
  .ok-text {
    color: var(--ok);
  }
  .tag {
    align-self: flex-start;
    padding: 2px 8px;
    border-radius: 10px;
  }
  .tag.err {
    background: color-mix(in srgb, var(--err) 16%, transparent);
    color: var(--err);
  }
  .tag.warn {
    background: color-mix(in srgb, var(--warn) 20%, transparent);
    color: var(--warn-text);
  }
  .update {
    padding: 8px 12px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--primary) 14%, transparent);
    color: var(--primary);
  }
  .actions {
    margin: auto -14px 0;
    border-top: 1px solid var(--divider);
    padding: 4px 6px;
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
  }
  .cact {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 8px;
    border: 0;
    white-space: nowrap;
    border-radius: 6px;
    background: none;
    color: var(--primary);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    text-decoration: none;
    cursor: pointer;
  }
  .cact:hover:not(:disabled) {
    background: color-mix(in srgb, var(--primary) 10%, transparent);
  }
  .cact:disabled {
    color: var(--text2);
    opacity: 0.5;
    cursor: default;
  }
  .cact.primary {
    color: var(--ok);
  }
  .cact.primary:hover {
    background: color-mix(in srgb, var(--ok) 12%, transparent);
  }
  .fab {
    position: fixed;
    right: 24px;
    bottom: 24px;
    z-index: 90;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 12px 20px 12px 16px;
    border-radius: 28px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
  }
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: grid;
    place-items: center;
    z-index: 200;
    padding: 16px;
  }
  .logwin {
    width: min(960px, 100%);
    height: min(640px, 90vh);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .logbody {
    flex: 1;
    min-height: 0;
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
    /* B14: Handy = kompakte Liste – Einzelheiten nur auf der Geräteseite */
    .grid {
      gap: 8px;
    }
    .dev {
      gap: 8px;
      padding: 10px 12px 0;
    }
    .actions {
      margin: auto -12px 0;
    }
    .fab {
      right: 16px;
      bottom: 16px;
      padding: 14px;
    }
    .fab span {
      display: none;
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
  /* Platz, damit der schwebende Knopf nichts verdeckt */
  .fabspace {
    height: 72px;
  }
</style>
