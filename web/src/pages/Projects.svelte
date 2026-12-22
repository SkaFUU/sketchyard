<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, del, enc } from '../lib/api';
  import { tryDo, toast } from '../lib/toast.svelte';
  import { t } from '../lib/i18n.svelte';
  import { go } from '../lib/router.svelte';
  import ExamplePicker from '../components/ExamplePicker.svelte';
  import ProjectPackage from '../components/ProjectPackage.svelte';
  import MoreMenu from '../components/MoreMenu.svelte';
  import { confirmProjectDelete } from '../lib/dialog.svelte';

  let projects = $state<{ name: string; devices: string[] }[]>([]);
  let newName = $state('');
  let newTpl = $state<'modules' | 'empty' | 'example'>('modules');
  let newExample = $state('');
  let path = $state('');
  let busy = $state(false);
  let result = $state<{ project: string; device?: string; notes: string[] } | null>(null);
  let platform = $state('');
  let ha = $state(false);

  async function load() {
    projects = await get('api/projects');
  }
  onMount(async () => {
    await load();
    const info = await get<{ platform: string; ha: boolean }>('api/info');
    platform = info.platform;
    ha = info.ha;
  });

  async function removeProject(p: string) {
    if (!(await confirmProjectDelete(p))) return;
    if (await tryDo(() => del(`api/projects/${enc(p)}`, { confirm: p }), t('Project “{name}” deleted', { name: p }))) await load();
  }

  async function create() {
    if (await tryDo(() => post('api/projects', newTpl === 'example' ? { name: newName, example: newExample } : { name: newName, template: newTpl }), t('Project “{name}” created', { name: newName }))) go(`/editor/${enc(newName)}`);
  }
  // ---------- Import in zwei Schritten: Vorschau, dann übernehmen ----------
  interface OtaField<T> {
    value?: T;
    sources: string[];
    ambiguous: boolean;
  }
  interface Scan {
    folder: string;
    files: { path: string; size: number; sketch: boolean }[];
    hasSketchYaml: boolean;
    ota: { host: OtaField<string>; port: OtaField<number>; password: OtaField<string>; method?: 'http'; notes: string[] };
    upload?: string;
  }
  let scan = $state<Scan | null>(null);
  let scanPath = '';
  let take = $state<Record<string, boolean>>({});
  let impName = $state('');
  let otaHost = $state('');
  let otaPort = $state('');
  let otaPw = $state('');
  let showPw = $state(false);

  function showScan(s: Scan, p = '') {
    scan = s;
    scanPath = p;
    take = Object.fromEntries(s.files.map((f) => [f.path, f.sketch]));
    impName = s.folder.replace(/[^A-Za-z0-9_-]/g, '_');
    otaHost = s.ota.host.value ?? '';
    otaPort = s.ota.port.value ? String(s.ota.port.value) : '';
    otaPw = s.ota.password.value ?? '';
    showPw = false;
    result = null;
  }
  async function previewFolder() {
    busy = true;
    const p = path.trim().replace(/^"|"$/g, '');
    const s = await tryDo(() => post<Scan>('api/projects/import/preview', { path: p }));
    busy = false;
    if (s) showScan(s, p);
  }
  async function previewZip(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    busy = true;
    const s = await tryDo(() => post<Scan>('api/projects/import-zip/preview', fd));
    busy = false;
    (e.target as HTMLInputElement).value = '';
    if (s) showScan(s);
  }
  async function doImport() {
    if (!scan) return;
    busy = true;
    const body = {
      path: scan.upload ? undefined : scanPath,
      upload: scan.upload,
      name: impName,
      exclude: scan.files.filter((f) => !take[f.path]).map((f) => f.path),
      ota: { host: otaHost.trim() || undefined, port: otaPort ? Number(otaPort) : undefined, password: otaPw || undefined, method: scan?.ota.method },
    };
    result = (await tryDo(() => post<{ project: string; device?: string; notes: string[] }>('api/projects/import', body))) ?? null;
    busy = false;
    if (result) {
      toast(t('Project “{name}” imported', { name: result.project }));
      scan = null;
      await load();
    }
  }
  const mainIno = $derived(scan ? `${scan.folder}.ino` : '');
  const srcText = (f: OtaField<unknown>) => (f.ambiguous ? t('differs in {src} – please check', { src: f.sources.join(', ') }) : f.sources.length ? t('found in {src}', { src: f.sources.join(', ') }) : t('not found'));
  const fmtSize = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);</script>

<h1>{t('Projects')}</h1>
<div class="cols">
  <div class="card">
    <h2>{t('Existing projects')}</h2>
    {#if !projects.length}<p class="muted">{t('None yet.')}</p>{/if}
    <table>
      <tbody>
        {#each projects as p (p.name)}
          <tr>
            <td><a href="#/editor/{enc(p.name)}"><strong>{p.name}</strong></a></td>
            <td class="muted small">
              {#if p.devices.length}{t('Devices:')} {#each p.devices as d, i (d)}{i ? ', ' : ''}<a href="#/device/{enc(d)}">{d}</a>{/each}{:else}{t('no device')}{/if}
            </td>
            <td class="act">{#if !p.devices.length}<MoreMenu items={[{ label: t('Delete project …'), danger: true, run: () => removeProject(p.name) }]} />{/if}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="stack">
    <div class="card stack">
      <h2>{t('Import an existing sketch')}</h2>
      <p class="muted small">{@html t('A <strong>copy</strong> is made, the original stays unchanged. If a <code>sketch.yaml</code> (arduino-cli profile) is included, the device with core version and libraries is created from it right away.')}</p>
      {#if !scan}
        {#if (platform === 'win32' || platform === 'linux') && !ha}
          <label class="field">{t('Folder on this computer (where Sketchyard runs)')}
            <input bind:value={path} placeholder={t('C:\\Users\\…\\Documents\\Arduino\\MySketch')} />
          </label>
          <div class="row"><span class="grow"></span><button disabled={!path || busy} onclick={previewFolder}>{#if busy}<span class="spin"></span>{/if}{t('Check folder')}</button></div>
        {/if}
        <label class="field">{t('or upload a ZIP file (sketch folder zipped)')}
          <input type="file" accept=".zip" onchange={previewZip} disabled={busy} />
        </label>
      {:else}
        <label class="field">{t('Project name')} <input bind:value={impName} /></label>
        <div>
          <h3>{t('Files')}</h3>
          <p class="muted small">{t('Sketch files are selected. Take scripts, notes etc. only if needed.')}</p>
          <div class="files">
            {#each scan.files as f (f.path)}
              <label class="file" class:off={!take[f.path]}>
                <input type="checkbox" bind:checked={take[f.path]} disabled={f.path === mainIno || f.path === 'sketch.yaml'} />
                <span class="mono grow">{f.path}</span><span class="muted small">{f.path === 'sketch.yaml' ? t('becomes the device definition') : fmtSize(f.size)}</span>
              </label>
            {/each}
          </div>
        </div>
        {#if scan.hasSketchYaml}
          <div class="stack">
            <h3>{t('OTA for the device')}</h3>
            <label class="field">{t('Address (IP or name.local)')} <span class="muted small">{srcText(scan.ota.host)}</span>
              <input bind:value={otaHost} placeholder={t('e.g. 192.168.1.50 or device.local')} />
            </label>
            <label class="field">Port <span class="muted small">{srcText(scan.ota.port)}</span>
              <input bind:value={otaPort} placeholder={t('empty = board default')} inputmode="numeric" />
            </label>
            <label class="field">{t('Password')} <span class="muted small">{srcText(scan.ota.password)}</span>
              <div class="row">
                {#if showPw}<input class="grow" bind:value={otaPw} />{:else}<input class="grow" type="password" bind:value={otaPw} />{/if}
                <button class="flat small" onclick={() => (showPw = !showPw)}>{showPw ? t('hide') : t('show')}</button>
              </div>
            </label>
            <p class="muted small">{@html t('The password goes into <code>secrets.yaml</code>, the device definition only refers to it with <code>!secret</code>.')}</p>
            {#each scan.ota.notes as n, i (i)}<div class="muted small">• {n}</div>{/each}
          </div>
        {:else}
          <p class="muted small">{@html t('No <code>sketch.yaml</code> – you add the device (board, OTA) after the import.')}</p>
        {/if}
        <div class="row">
          <button class="flat" onclick={() => (scan = null)}>{t('Cancel')}</button><span class="grow"></span>
          <button disabled={busy || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(impName)} onclick={doImport}>{#if busy}<span class="spin"></span>{/if}{t('Import')}</button>
        </div>
      {/if}
      {#if result}
        <div class="notice info small">
          {t('Project')} <a href="#/editor/{enc(result.project)}">{result.project}</a> {t('imported.')}{#if result.device} {t('Device')} <a href="#/device/{enc(result.device)}">{result.device}</a> {t('created.')}{/if}
          {#each result.notes as n, i (i)}<div>• {n}</div>{/each}
        </div>
      {/if}
    </div>
    <div class="card stack">
      <h2>{t('New project')}</h2>
      <div class="row">
        <input class="grow" bind:value={newName} placeholder={t('Name (letters, digits, - and _)')} />
        <select bind:value={newTpl} title={t('Structure of the new project')}>
          <option value="modules">{t('with template (modules, network + OTA)')}</option>
          <option value="empty">{t('empty (only .ino)')}</option>
          <option value="example">{t('from example …')}</option>
        </select>
        <button disabled={!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(newName) || (newTpl === 'example' && !newExample)} onclick={create}>{t('Create')}</button>
      </div>
      {#if newTpl === 'example'}
        <p class="muted small">{@html t('Tip: better pick the example when <a href="#/new">adding a device</a> – then the board filter and the needed blocks (e.g. Home Assistant) come along.')}</p>
        <ExamplePicker bind:selected={newExample} />
      {/if}
    </div>
    <ProjectPackage {projects} onimported={load} />
  </div>
</div>

<style>
  .cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
    align-items: start;
  }
  .files {
    max-height: 260px;
    overflow: auto;
    border: 1px solid var(--divider, #8884);
    border-radius: 6px;
    padding: 4px 8px;
  }
  .file {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 2px 0;
  }
  .act {
    width: 1%;
    text-align: right;
  }
  .file.off .mono {
    opacity: 0.55;
  }
  @media (max-width: 1000px) {
    .cols {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
