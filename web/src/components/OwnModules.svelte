<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // Einstellungen → Module (A23): eigene Module aus dem Datenordner (modules/) und aus Git,
  // fest auf einen Commit. Abgelehnte stehen mit Grund in der Liste. Entfernen prüft der Server.
  import { onMount } from 'svelte';
  import { get, post, del, enc } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import { confirmBox } from '../lib/dialog.svelte';
  import { reloadModules, txt, type Txt } from '../lib/modules.svelte';
  import { t } from '../lib/i18n.svelte';

  interface OwnModule {
    id: string;
    folder: string;
    /** bundled = mit Sketchyard geliefert (gleiches Format, nicht entfernbar) */
    source: 'local' | 'git' | 'bundled';
    url?: string;
    commit?: string;
    version?: string;
    license?: string;
    title?: Txt;
    status: 'ok' | 'rejected';
    reason?: string;
  }

  let list = $state<OwnModule[]>([]);
  let url = $state('');
  let commit = $state('');
  let trust = $state(false);
  let busy = $state(false);

  const HASH = /^[0-9a-f]{40}$/;
  const canAdd = $derived(!busy && trust && /^https:\/\//.test(url.trim()) && HASH.test(commit.trim()));

  async function load() {
    list = (await tryDo(() => get<OwnModule[]>('api/modules/own'))) ?? list;
  }
  onMount(load);

  async function after(r: OwnModule[] | undefined) {
    if (!r) return;
    list = r;
    await reloadModules();
  }
  async function rescan() {
    busy = true;
    await after(await tryDo(() => post<OwnModule[]>('api/modules/own/rescan'), t('Modules read again')));
    busy = false;
  }
  async function addGit() {
    busy = true;
    const r = await tryDo(() => post<OwnModule[]>('api/modules/own/git', { url: url.trim(), commit: commit.trim(), trust }), t('Module fetched'));
    busy = false;
    if (r) {
      url = '';
      commit = '';
      trust = false;
    }
    await after(r);
  }
  async function remove(m: OwnModule) {
    if (!(await confirmBox(t('Remove module'), t('Remove {id}?', { id: m.id }), t('Remove'), true))) return;
    await after(await tryDo(() => del<OwnModule[]>(`api/modules/own?folder=${enc(m.folder)}`), t('Removed')));
  }
</script>

<div class="card stack">
  <div class="row">
    <h2 class="grow">{t('Own modules')} <span class="muted small">{t('(own sensor/hardware types for the pin table)')}</span></h2>
    <button class="small" disabled={busy} onclick={rescan}>{t('Read again')}</button>
  </div>
  {#if !list.some((m) => m.source !== 'bundled')}<p class="muted">{t('None yet.')}</p>{/if}
  {#if list.length}
    <table>
      <tbody>
        {#each list as m (m.folder)}
          <tr>
            <td><span class="badge">{m.source === 'bundled' ? t('bundled') : m.source}</span></td>
            <td>
              <span class="mono">{m.id}</span>
              {#if m.title}<span class="small"> – {txt(m.title)}</span>{/if}
              <div class="muted small">
                {#if m.version || m.license}{[m.version, m.license].filter(Boolean).join(' · ')} · {/if}{#if m.source === 'bundled'}{t('comes with Sketchyard')}{:else}<span class="mono">{m.source === 'git' ? `${m.url} @ ${m.commit?.slice(0, 12)}` : `modules/${m.folder}`}</span>{/if}
              </div>
              {#if m.status === 'rejected'}<div class="small warn-text">{t('Not available:')} {m.reason}</div>{/if}
            </td>
            <td style="width:1%">
              {#if m.source !== 'bundled'}<button class="small danger" disabled={busy} onclick={() => remove(m)}>{t('Remove')}</button>{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
  <p class="muted small">{t('Local module: copy its folder into the folder “modules” in the Sketchyard data folder, then “Read again”.')}</p>

  <h3>{t('Fetch module from Git')}</h3>
  <div class="row">
    <input class="grow" bind:value={url} placeholder={t('Git URL https://github.com/…/module.git')} />
    <input class="mono" bind:value={commit} size="42" placeholder={t('Commit (full hash, 40 characters)')} />
  </div>
  <label class="check"><input type="checkbox" bind:checked={trust} /> {t('I trust this module: its code is built into my devices and runs there.')}</label>
  <div class="row">
    <button disabled={!canAdd} onclick={addGit}>{t('Fetch module')}</button>
    {#if commit.trim() && !HASH.test(commit.trim())}<span class="small warn-text">{t('Commit: the full hash (40 characters 0-9 a-f) – no branch, no tag')}</span>{/if}
  </div>
</div>
