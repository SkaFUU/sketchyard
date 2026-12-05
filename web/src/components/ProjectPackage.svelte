<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // M7 Projekt-Paket: Projekt mit Geräten weitergeben – ohne Secrets; Import mit Vorschau.
  import { get, post, enc } from '../lib/api';
  import { tryDo, toast } from '../lib/toast.svelte';
  import { t } from '../lib/i18n.svelte';

  let { projects, onimported }: { projects: { name: string; devices: string[] }[]; onimported: () => void } = $props();

  // ---------- Export ----------
  let project = $state('');
  let pick = $state<Record<string, boolean>>({});
  let firmware = $state(false);
  let busy = $state(false);
  type ExpPreview = { devices: string[]; secrets: { name: string; devices: string[] }[]; firmware: string[]; notes: string[] };
  let exp = $state<ExpPreview | null>(null);
  const devs = $derived(projects.find((p) => p.name === project)?.devices ?? []);
  const none = $derived(devs.length > 0 && !devs.some((d) => pick[d]));
  const query = $derived(`devices=${enc(devs.filter((d) => pick[d]).join(','))}${firmware ? '&firmware=1' : ''}`);

  function choose(p: string) {
    project = p;
    pick = Object.fromEntries((projects.find((x) => x.name === p)?.devices ?? []).map((d) => [d, true]));
    exp = null;
  }
  async function check() {
    busy = true;
    exp = (await tryDo(() => get<ExpPreview>(`api/projects/${enc(project)}/package/preview?${query}`))) ?? null;
    busy = false;
  }
  function download() {
    const a = document.createElement('a');
    a.href = `api/projects/${enc(project)}/package?${query}`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ---------- Import ----------
  type Act = 'import' | 'replace' | 'skip' | 'rename';
  interface ImpPreview {
    upload: string;
    project: { name: string; status: 'new' | 'same' | 'different'; files: number; local?: string; localOnly: string[]; protected: string[] };
    devices: { name: string; status: 'new' | 'exists'; local?: string; protected: boolean; core?: string; error?: string; secrets: string[] }[];
    secrets: { name: string; devices: string[]; have: boolean }[];
    libraries: { id: string; status: string }[];
    firmware: string[];
    cores: string[];
  }
  let imp = $state<ImpPreview | null>(null);
  let pAct = $state<Act>('import');
  let pName = $state('');
  let discard = $state(false);
  let dAct = $state<Record<string, { action: Act; name: string }>>({});
  let sVal = $state<Record<string, string>>({});
  let build = $state(true);
  type ImpResult = { project: string; devices: string[]; incomplete: { device: string; missing: string[] }[]; builds: { device: string; job: string }[] };
  let res = $state<ImpResult | null>(null);

  async function upload(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    busy = true;
    res = null;
    const p = await tryDo(() => post<ImpPreview>('api/package/preview', fd));
    busy = false;
    (e.target as HTMLInputElement).value = '';
    if (!p) return;
    imp = p;
    pAct = p.project.status === 'new' ? 'import' : 'skip';
    pName = p.project.name;
    discard = false;
    // gleichnamige Geräte: Standard überspringen – nie still überschreiben
    dAct = Object.fromEntries(p.devices.map((d) => [d.name, { action: (d.status === 'new' && !d.error ? 'import' : 'skip') as Act, name: d.name }]));
    sVal = Object.fromEntries(p.secrets.filter((s) => !s.have).map((s) => [s.name, '']));
  }
  const missingFor = (dev: string) => (imp?.devices.find((d) => d.name === dev)?.secrets ?? []).filter((n) => !imp!.secrets.find((s) => s.name === n)?.have && !sVal[n]);
  const nameOk = (n: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(n);
  const valid = $derived(!!imp && (pAct !== 'rename' || nameOk(pName)) && (pAct !== 'replace' || !imp.project.localOnly.length || discard) && Object.values(dAct).every((d) => d.action !== 'rename' || nameOk(d.name)));

  async function doImport() {
    if (!imp) return;
    busy = true;
    const body = {
      upload: imp.upload,
      project: { action: pAct, name: pAct === 'rename' ? pName : undefined, discardLocal: pAct === 'replace' && discard },
      devices: Object.fromEntries(Object.entries(dAct).map(([k, v]) => [k, { action: v.action, name: v.action === 'rename' ? v.name : undefined }])),
      secrets: Object.fromEntries(Object.entries(sVal).filter(([, v]) => v)),
      build,
    };
    const r = await tryDo(() => post<ImpResult>('api/package/import', body));
    busy = false;
    if (!r) return;
    res = r;
    imp = null;
    toast(t('Project package imported'));
    onimported();
  }
  const pStatus = $derived<Record<string, string>>({ new: t('new'), same: t('same as here'), different: t('different from here') });
</script>

<div class="card stack">
  <h2>{t('Project package')}</h2>
  <p class="muted small">{t('Pass a project with its devices to another Sketchyard. Never included: secret values, WiFi data, LoRa keys – the receiver enters them at import.')}</p>

  <h3>{t('Export')}</h3>
  <div class="row">
    <select class="grow" value={project} onchange={(e) => choose((e.target as HTMLSelectElement).value)}>
      <option value="" disabled>{t('Choose project …')}</option>
      {#each projects as p (p.name)}<option value={p.name}>{p.name}</option>{/each}
    </select>
  </div>
  {#if project}
    {#if devs.length}
      <div class="row wrap">
        {#each devs as d (d)}<label class="chk"><input type="checkbox" bind:checked={pick[d]} onchange={() => (exp = null)} /> {d}</label>{/each}
      </div>
    {:else}<p class="muted small">{t('no device')}</p>{/if}
    {#if none}<p class="muted small">{t('No device selected – choose at least one.')}</p>{/if}
    <label class="chk"><input type="checkbox" bind:checked={firmware} onchange={() => (exp = null)} /> {t('include finished firmware (only if it contains no access data)')}</label>
    {#if exp}
      <div class="notice info small">
        {#if exp.secrets.length}<div>{t('The receiver must enter these secrets:')} {exp.secrets.map((s) => s.name).join(', ')}</div>{/if}
        {#if firmware}<div>{t('Firmware included:')} {exp.firmware.length ? exp.firmware.join(', ') : t('none')}</div>{/if}
        {#each exp.notes as n, i (i)}<div>• {n}</div>{/each}
      </div>
    {/if}
    <div class="row">
      <span class="grow"></span>
      {#if !exp}
        <button disabled={busy || none} onclick={check}>{#if busy}<span class="spin"></span>{/if}{t('Check')}</button>
      {:else}
        <button onclick={download}>{t('Download package')}</button>
      {/if}
    </div>
  {/if}

  <h3>{t('Import')}</h3>
  {#if !imp}
    <label class="field">{t('Package file (.zip)')}
      <input type="file" accept=".zip" onchange={upload} disabled={busy} />
    </label>
  {:else}
    <div class="stack">
      <div>
        <strong>{t('Project')} {imp.project.name}</strong> <span class="muted small">({pStatus[imp.project.status]}{#if imp.project.local}{` · ${t('here: {name}', { name: imp.project.local })}`}{/if}, {t('{n} files', { n: imp.project.files })})</span>
        <div class="row">
          <select bind:value={pAct}>
            {#if imp.project.status === 'new'}<option value="import">{t('import')}</option>{:else}<option value="skip">{t('keep the one here')}</option>{#if !imp.project.protected.length}<option value="replace">{t('replace')}</option>{/if}{/if}
            <option value="rename">{t('import under another name')}</option>
          </select>
          {#if pAct === 'rename'}<input class="grow" bind:value={pName} />{/if}
        </div>
        {#if imp.project.protected.length}<div class="muted small">{t('Not replaceable: protected devices here ({list})', { list: imp.project.protected.join(', ') })}</div>{/if}
        {#if pAct === 'replace' && imp.project.localOnly.length}
          <div class="notice small">
            <div>{t('These files exist only here and will be deleted:')} {imp.project.localOnly.slice(0, 10).join(', ')}{imp.project.localOnly.length > 10 ? ', …' : ''}</div>
            <label class="chk"><input type="checkbox" bind:checked={discard} /> {t('delete them')}</label>
          </div>
        {/if}
      </div>
      <table>
        <tbody>
          {#each imp.devices as d (d.name)}
            <tr>
              <td><strong>{d.name}</strong><div class="muted small">{d.core ?? ''}{#if d.status === 'exists'}{` · ${d.local ? t('exists here as {name}', { name: d.local }) : t('exists here')}`}{/if}{#if d.protected}{` · ${t('protected')}`}{/if}</div>
                {#if d.error}<div class="small err">{d.error}</div>{/if}</td>
              <td>
                <select bind:value={dAct[d.name].action} disabled={!!d.error}>
                  {#if d.status === 'new'}<option value="import">{t('import')}</option>{/if}
                  <option value="skip">{t('skip')}</option>
                  {#if d.status === 'exists' && !d.protected}<option value="replace">{t('replace')}</option>{/if}
                  <option value="rename">{t('import under another name')}</option>
                </select>
                {#if dAct[d.name].action === 'rename'}<input bind:value={dAct[d.name].name} />{/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if imp.secrets.length}
        <div class="stack">
          <h3>Secrets</h3>
          {#each imp.secrets as s (s.name)}
            <label class="field"><span><code>{s.name}</code> <span class="muted small">({s.devices.join(', ')})</span></span>
              {#if s.have}<span class="muted small">{t('already present here – will be used')}</span>
              {:else}<input type="password" autocomplete="off" bind:value={sVal[s.name]} placeholder={t('missing – enter value')} />{/if}
            </label>
          {/each}
          <p class="muted small">{@html t('Values go into <code>secrets.yaml</code>. Devices with a missing secret are imported, but not built.')}</p>
        </div>
      {/if}
      {#if imp.libraries.length || imp.firmware.length || imp.cores.length}
        <div class="muted small">
          {#if imp.cores.length}<div>{t('Cores:')} {imp.cores.join(', ')}</div>{/if}
          {#if imp.libraries.length}<div>{t('Own libraries:')} {imp.libraries.map((l) => `${l.id} (${pStatus[l.status] ?? l.status})`).join(', ')}</div>{/if}
          {#if imp.firmware.length}<div>{t('Firmware included:')} {imp.firmware.join(', ')}</div>{/if}
        </div>
      {/if}
      <label class="chk"><input type="checkbox" bind:checked={build} /> {t('trial build afterwards (installs core and libraries)')}</label>
      {#each Object.entries(dAct).filter(([, v]) => v.action !== 'skip') as [k] (k)}
        {#if missingFor(k).length}<div class="muted small">• {t('{dev} is not built – missing: {list}', { dev: k, list: missingFor(k).join(', ') })}</div>{/if}
      {/each}
      <div class="row">
        <button class="flat" onclick={() => (imp = null)}>{t('Cancel')}</button><span class="grow"></span>
        <button disabled={busy || !valid} onclick={doImport}>{#if busy}<span class="spin"></span>{/if}{t('Import')}</button>
      </div>
    </div>
  {/if}
  {#if res}
    <div class="notice info small">
      {t('Project')} <a href="#/editor/{enc(res.project)}">{res.project}</a>{#if res.devices.length} · {t('Devices:')} {#each res.devices as d, i (d)}{i ? ', ' : ''}<a href="#/device/{enc(d)}">{d}</a>{/each}{/if}
      {#if res.builds.length}<div>{t('Trial builds started: {list} (see Jobs)', { list: res.builds.map((b) => b.device).join(', ') })}</div>{/if}
      {#each res.incomplete as x (x.device)}<div>• {t('{dev} is not built – missing: {list}', { dev: x.device, list: x.missing.join(', ') })}</div>{/each}
    </div>
  {/if}
</div>

<style>
  .chk {
    display: inline-flex;
    gap: 6px;
    align-items: center;
  }
  .wrap {
    flex-wrap: wrap;
    gap: 4px 14px;
  }
  .err {
    color: var(--danger, #c33);
  }
</style>
