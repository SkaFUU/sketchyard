<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { confirmBox } from '../lib/dialog.svelte';
  import { onMount } from 'svelte';
  import { get, post, put, del, enc, fmtBytes } from '../lib/api';
  import { onJobFinished } from '../lib/live.svelte';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { t } from '../lib/i18n.svelte';

  interface Overview {
    cores: { core: string; dir: string; size: number; devices: string[]; tools: string[]; knownBad?: string; newest?: string; fallbackFor?: string[] }[];
    tools: { tool: string; dir: string; size: number; usedBy: string[] }[];
    other: { dir: string; size: number }[];
    downloads: number;
  }
  interface Group {
    id: string;
    name: string;
    maintainer?: string;
    indexUrl: string;
    versions: { version: string; boards: number; size: number }[];
  }

  let ov = $state<Overview | null>(null);
  let groups = $state<Group[]>([]);
  let errors = $state<string[]>([]);
  let filter = $state('');
  let urls = $state('');
  let urlsSaved = $state('');

  async function load() {
    // parallel: die Größen der Toolchains zu zählen dauert beim ersten Mal ein paar Sekunden
    void get<Overview>('api/toolchain').then((r) => (ov = r));
    void get<{ cores: Group[]; errors: string[] }>('api/cores').then((c) => {
      groups = c.cores;
      errors = c.errors;
    });
    urls = urlsSaved = (await get<{ indexUrls: string[] }>('api/settings')).indexUrls.join('\n');
  }
  onMount(() => {
    void load();
    return onJobFinished((j) => (j.kind === 'index' || j.kind === 'build' || j.kind === 'core') && void load());
  });

  const total = $derived(ov ? ov.cores.reduce((s, c) => s + c.size, 0) + ov.tools.reduce((s, x) => s + x.size, 0) + ov.other.reduce((s, x) => s + x.size, 0) : 0);
  const shown = $derived(groups.filter((g) => !filter || `${g.name} ${g.id} ${g.maintainer ?? ''}`.toLowerCase().includes(filter.toLowerCase())));
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

  async function remove(core: string, fallbackFor: string[] = []) {
    const back = fallbackFor.length ? ` ${t('Then {list} can no longer switch back to this version.', { list: fallbackFor.join(', ') })}` : '';
    if (!(await confirmBox(t('Remove core'), t('Remove {core}? Tools nobody needs any more are removed too.', { core }) + back, t('Remove'), true))) return;
    if (await tryDo(() => del(`api/toolchain/${enc(core)}`), t('{core} removed', { core }))) await load();
  }
  async function cleanup() {
    const r = await tryDo(() => post<{ freed: number }>('api/toolchain/cleanup'));
    if (r) {
      toast(t('{size} freed', { size: fmtBytes(r.freed) }));
      await load();
    }
  }
  async function refresh() {
    await tryDo(() => post('api/cores/refresh'), t('Updating indexes …'));
  }
  async function saveUrls() {
    if (await tryDo(() => put('api/settings', { indexUrls: urls.split(/\s+/).filter(Boolean) }), t('Saved'))) {
      urlsSaved = urls;
      await refresh();
    }
  }
</script>

<h1>{t('Boards and cores')}</h1>
<div class="stack">
  <div class="card">
    <div class="row"><h2 class="grow">{t('Installed')}</h2>{#if ov}<span class="muted small">{t('total {size} · download cache {cache}', { size: fmtBytes(total), cache: fmtBytes(ov.downloads) })}</span>{/if}</div>
    <p class="muted small">{t('Each core version is stored once and shared by all devices with that version. Only the tools the boards in use need for compiling are loaded.')}</p>
    {#if !ov}<p class="muted"><span class="spin"></span> {t('Counting sizes – a few seconds the first time …')}</p>{/if}
    {#if ov && !ov.cores.length}<p class="muted">{t('Nothing yet – loaded automatically with the first build of a device.')}</p>{/if}
    {#if ov?.cores.length}
      <table>
        <thead><tr><th>Core</th><th>{t('Size')}</th><th>{t('Devices')}</th><th>{t('Tools')}</th><th>{t('Note')}</th><th></th></tr></thead>
        <tbody>
          {#each ov.cores as c (c.dir)}
            <tr>
              <td class="mono">{c.core}</td>
              <td>{fmtBytes(c.size)}</td>
              <td>{#each c.devices as d, i (d)}{i ? ', ' : ''}<a href="#/device/{enc(d)}">{d}</a>{:else}<span class="muted">{t('none')}</span>{/each}</td>
              <td class="small">{c.tools.map((x) => x.split(':')[1].split('@')[0]).join(', ')}</td>
              <td class="small">
                {#if c.newest && cmp(c.newest, c.core.split('@')[1]) > 0}<span class="badge info">{t('{v} available', { v: c.newest })}</span>{/if}
                {#if c.fallbackFor?.length}<span class="badge">{t('way back for: {list}', { list: c.fallbackFor.join(', ') })}</span>{/if}
                {#if c.knownBad}<div class="warntxt">⚠ {c.knownBad}</div>{/if}
              </td>
              <td>{#if !c.devices.length}<button class="small danger" onclick={() => remove(c.core, c.fallbackFor)}>{t('Remove')}</button>{/if}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      <div class="row">
        <h3 class="grow">{t('Tools')}</h3>
        {#if ov.tools.some((x) => !x.usedBy.length)}<button class="small flat" onclick={cleanup}>{t('Remove unassigned')}</button>{/if}
      </div>
      <table>
        <tbody>
          {#each ov.tools as tl (tl.dir)}
            <tr><td class="mono">{tl.tool}</td><td>{fmtBytes(tl.size)}</td><td class="muted small">{tl.usedBy.join(', ') || t('not assigned')}</td></tr>
          {/each}
          {#each ov.other as o (o.dir)}
            <tr><td class="mono">{o.dir}</td><td>{fmtBytes(o.size)}</td><td class="muted small">{t('Library from the registry')}</td></tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>

  <div class="card stack">
    <div class="row"><h2 class="grow">{t('Available cores')}</h2><button class="flat" onclick={refresh}>{t('Update indexes')}</button></div>
    {#each errors as e (e)}<div class="notice err small">{e}</div>{/each}
    <input class="search" bind:value={filter} placeholder={t('search, e.g. esp32, rp2040, avr …')} />
    <div class="scroll">
      <table>
        <thead><tr><th>{t('Name')}</th><th>ID</th><th>{t('newest')}</th><th>{t('Versions')}</th><th>Boards</th></tr></thead>
        <tbody>
          {#each shown as g (g.id)}
            <tr>
              <td>{g.name}<div class="muted small">{g.maintainer ?? ''}</div></td>
              <td class="mono">{g.id}</td>
              <td>{g.versions[0]?.version}</td>
              <td>{g.versions.length}</td>
              <td>{g.versions[0]?.boards}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <p class="muted small">{t('The core version is chosen per device (device → Definition → Board: “Change core version …”, with trial build and way back).')}</p>
  </div>

  <div class="card stack">
    <h2>{t('Package index URLs')}</h2>
    <p class="muted small">{t('Like “Additional boards manager URLs” in the IDE, one per line.')}</p>
    <textarea rows="6" class="mono" bind:value={urls}></textarea>
    <div class="row"><span class="grow"></span><button disabled={urls === urlsSaved} onclick={saveUrls}>{t('Save and reload')}</button></div>
  </div>
</div>

<style>
  .scroll {
    max-height: 420px;
    overflow: auto;
  }
  textarea,
  .search {
    width: 100%;
  }
  .search {
    max-width: 420px;
  }
  .warntxt {
    color: var(--warn-text);
    margin-top: 2px;
  }
</style>
