<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // Einstellungen → Module (A23): eigene Module aus dem Datenordner (modules/) und aus Git,
  // fest auf einen Commit. Abgelehnte stehen mit Grund in der Liste. Entfernen prüft der Server.
  import { onMount } from 'svelte';
  import { get, post, del, enc } from '../lib/api';
  import { tryDo, toast } from '../lib/toast.svelte';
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

  /** HA-App: Module in /config/modules = Samba-Freigabe „addon_configs“ (nicht im Datenordner) */
  let inHa = $state(false);
  async function load() {
    list = (await tryDo(() => get<OwnModule[]>('api/modules/own'))) ?? list;
    inHa = (await get<{ ha: boolean }>('api/modules/own/where').catch(() => undefined))?.ha ?? false;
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

  // ---------- Assistent „Neues Modul“ (I2C) ----------
  interface WValue { key: string; en: string; de: string; unit: string; device_class: string; decimals: number }
  const LICENSES = ['MIT', 'BSD-2-Clause', 'BSD-3-Clause'];
  const newValue = (): WValue => ({ key: '', en: '', de: '', unit: '', device_class: '', decimals: 1 });
  let wOpen = $state(false);
  let w = $state({ id: '', en: '', de: '', cls: '', addresses: '', interval: 10000, license: 'MIT', author: '' });
  let values = $state<WValue[]>([newValue()]);
  let created = $state('');
  const canCreate = $derived(!busy && /^[a-z][a-z0-9_]{1,15}$/.test(w.id) && w.en.trim() && w.de.trim() && w.addresses.trim() && w.author.trim().length >= 2 && values.every((v) => v.key && v.en.trim() && v.de.trim()));

  async function create() {
    busy = true;
    const body = {
      id: w.id.trim(),
      title: { en: w.en.trim(), de: w.de.trim() },
      class: w.cls.trim() || undefined,
      addresses: w.addresses.split(/[\s,;]+/).filter(Boolean),
      interval_ms: Number(w.interval),
      values: values.map((v) => ({ key: v.key.trim(), name: { en: v.en.trim(), de: v.de.trim() }, unit: v.unit.trim(), device_class: v.device_class.trim(), decimals: Number(v.decimals) })),
      license: w.license,
      author: w.author.trim(),
    };
    const r = await tryDo(() => post<{ dir: string; list: OwnModule[] }>('api/modules/own/new', body), t('Module created'));
    busy = false;
    if (!r) return;
    created = r.dir;
    wOpen = false;
    w = { id: '', en: '', de: '', cls: '', addresses: '', interval: 10000, license: 'MIT', author: '' };
    values = [newValue()];
    await after(r.list);
  }

  // ---------- ZIP hochladen (Rückweg für HA-App/Docker) ----------
  let zipInput = $state<HTMLInputElement>();
  async function uploadZip(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const send = (overwrite: boolean) => {
      const fd = new FormData();
      fd.append('file', f);
      return post<{ exists?: { id: string; folder: string }; list?: OwnModule[] }>(`api/modules/own/zip${overwrite ? '?overwrite=1' : ''}`, fd);
    };
    busy = true;
    let r = await tryDo(() => send(false));
    if (r?.exists) {
      busy = false;
      const ok = await confirmBox(t('Replace module'), t('The module {id} already exists (modules/{folder}). Replace it with the ZIP?', { id: r.exists.id, folder: r.exists.folder }), t('Replace'), true);
      busy = true;
      r = ok ? await tryDo(() => send(true), t('Module replaced')) : undefined;
    } else if (r) {
      toast(t('Module uploaded'));
    }
    busy = false;
    if (zipInput) zipInput.value = '';
    await after(r?.list);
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
            <td style="width:1%; white-space:nowrap">
              <a class="small" href={`api/modules/own/zip?folder=${enc(m.folder)}`} download title={t('Download as ZIP – to edit it or to give it to someone')}>ZIP</a>
              {#if m.source !== 'bundled'}<button class="small danger" disabled={busy} onclick={() => remove(m)}>{t('Remove')}</button>{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
  {#if inHa}
    <p class="muted small">{t('Local module: copy its folder into the Samba share “addon_configs”, folder “…_sketchyard/modules” (or open it in Studio Code Server), then “Read again”.')}</p>
  {:else}
    <p class="muted small">{t('Local module: copy its folder into the folder “modules” in the Sketchyard data folder, then “Read again”.')}</p>
  {/if}
  <label class="field">{t('Upload module (.zip) – e.g. the edited ZIP from the assistant')}
    <input type="file" accept=".zip" bind:this={zipInput} onchange={uploadZip} disabled={busy} />
  </label>

  <h3>{t('New module (assistant)')}</h3>
  {#if !wOpen}
    <div class="row">
      <button class="small" onclick={() => { wOpen = true; created = ''; }}>{t('New module …')}</button>
      <span class="muted small">{t('Creates the frame of an I2C sensor module; you fill in the reading part.')}</span>
    </div>
    {#if created && inHa}<p class="small">{t('Created in the Samba share “addon_configs”, folder “…_sketchyard/modules/{id}”. Fill in readValues() there (see README.md) and “Read again” – or use the ZIP.', { id: created.split('/').pop() ?? '' })}</p>
    {:else if created}<p class="small">{t('Created in {dir}. Download it as ZIP, fill in readValues() (see README.md) and upload it again – or edit it directly in the data folder and “Read again”.', { dir: created })}</p>{/if}
  {:else}
    <div class="stack">
      <div class="row">
        <label class="field">{t('id (a–z, 0–9, _)')}<input class="mono" bind:value={w.id} placeholder="bmp180" size="16" /></label>
        <label class="field grow">{t('Title (English)')}<input bind:value={w.en} maxlength="32" /></label>
        <label class="field grow">{t('Title (German)')}<input bind:value={w.de} maxlength="32" /></label>
      </div>
      <div class="row">
        <label class="field">{t('I2C addresses')}<input class="mono" bind:value={w.addresses} placeholder="0x77, 0x76" size="14" /></label>
        <label class="field">{t('Measure every ms')}<input type="number" min="100" max="3600000" bind:value={w.interval} style="width:8em" /></label>
        <label class="field">{t('C++ class (optional)')}<input class="mono" bind:value={w.cls} placeholder="SyBmp180" size="16" /></label>
      </div>
      <table>
        <thead><tr><th>{t('Value key')}</th><th>{t('Name (English)')}</th><th>{t('Name (German)')}</th><th>{t('Unit')}</th><th>device_class</th><th>{t('Decimals')}</th><th></th></tr></thead>
        <tbody>
          {#each values as v, i (i)}
            <tr>
              <td><input class="mono" bind:value={v.key} placeholder="t" size="4" maxlength="4" /></td>
              <td><input bind:value={v.en} maxlength="32" /></td>
              <td><input bind:value={v.de} maxlength="32" /></td>
              <td><input bind:value={v.unit} placeholder="°C" size="5" maxlength="16" /></td>
              <td><input class="mono" bind:value={v.device_class} placeholder="temperature" size="12" /></td>
              <td><input type="number" min="0" max="4" bind:value={v.decimals} style="width:4em" /></td>
              <td>{#if values.length > 1}<button class="small" onclick={() => values.splice(i, 1)} title={t('Remove')}>×</button>{/if}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if values.length < 4}<div><button class="small" onclick={() => values.push(newValue())}>{t('+ Value')}</button> <span class="muted small">{t('at most 4 values')}</span></div>{/if}
      <div class="row">
        <label class="field">{t('License')}<select bind:value={w.license}>{#each LICENSES as l (l)}<option>{l}</option>{/each}</select></label>
        <label class="field grow">{t('Author (for LICENSE and library.properties)')}<input bind:value={w.author} maxlength="80" required /></label>
      </div>
      <div class="row">
        <button disabled={!canCreate} onclick={create}>{t('Create module')}</button>
        <button class="small" onclick={() => (wOpen = false)}>{t('Cancel')}</button>
      </div>
    </div>
  {/if}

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
