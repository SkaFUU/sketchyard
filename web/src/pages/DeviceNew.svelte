<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, enc } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import { t } from '../lib/i18n.svelte';
  import { go, route } from '../lib/router.svelte';
  import BoardPicker from '../components/BoardPicker.svelte';
  import ExamplePicker from '../components/ExamplePicker.svelte';
  import type { BoardValue } from '../lib/types';

  // Vorbelegung aus „Im Netzwerk gefunden“: ?from=1&name=…&host=…&port=…&board=…&auth=yes&method=http
  const q = route.query;
  const fromScan = q.from === '1';
  const groupFor = (port: string, board: string) =>
    port === '3232' || /^esp32/.test(board) ? 'esp32:esp32' : port === '8266' ? 'esp8266:esp8266' : port === '2040' ? 'rp2040:rp2040' : port === '65280' ? 'arduino:avr' : '';
  const g = groupFor(q.port ?? '', q.board ?? '');
  const boardId = q.board && q.board !== 'arduino' ? q.board : '';

  let name = $state(q.name ?? '');
  let projects = $state<{ name: string; devices: string[] }[]>([]);
  let project = $state(q.project ?? (fromScan ? '' : '__new'));
  let template = $state<'modules' | 'empty' | 'example'>(q.example ? 'example' : 'modules');
  let example = $state(q.example ?? '');
  let host = $state(q.host ?? '');
  let port = $state(q.port && !['3232', '8266', '2040', '65280'].includes(q.port) ? q.port : '');
  let method = $state(q.method ?? '');
  let pw = $state('');
  let showPw = $state(false);
  let prot = $state(false);
  let board = $state<BoardValue>({ core: g ? `${g}@` : '', fqbn: g && boardId ? `${g}:${boardId}` : '', options: {} });
  let saving = $state(false);

  // Hardware-Profil: Board + fest verbaute Hardware (Funk, Display, GPS, Akku, LED, Taster) – füllt nur vor
  interface Profile {
    id: string;
    title: string;
    fqbn: string;
    hardware: string[];
    io: { name: string; pin: number; type: string; label?: string }[];
    fixed: Record<string, string>;
    levels: 'config' | 'docs';
  }
  let profiles = $state<Profile[]>([]);
  let kind = $state<'board' | 'profile'>('board');
  let profileId = $state('');
  const profile = $derived(kind === 'profile' ? profiles.find((p) => p.id === profileId) : undefined);
  /** Board im Auswahlfeld nachträglich geändert → Profil passt nicht mehr */
  const profileOff = $derived(!!profile && !!board.fqbn && board.fqbn !== profile.fqbn);
  function pickProfile(id: string) {
    profileId = id;
    const p = profiles.find((x) => x.id === id);
    if (p) board = { core: `${p.fqbn.split(':').slice(0, 2).join(':')}@`, fqbn: p.fqbn, options: {} };
  }

  onMount(async () => {
    projects = await get('api/projects');
    profiles = await get<Profile[]>('api/profiles').catch(() => []);
  });

  const nameOk = $derived(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(name));
  /** Was zum Anlegen noch fehlt – steht sichtbar neben „Anlegen“ */
  const missing = $derived(
    [
      !nameOk ? t('Name') : '',
      !project ? t('Project') : '',
      kind === 'profile' && !profile ? t('Hardware profile') : !board.core ? t('Board package') : !board.fqbn ? 'Board' : '',
      project === '__new' && template === 'example' && !example ? t('Example') : '',
    ].filter(Boolean),
  );
  const ready = $derived(nameOk && !!board.fqbn && !!board.core && !!project && (project !== '__new' || template !== 'example' || !!example) && (kind === 'board' || !!profile));

  async function create() {
    saving = true;
    const newProject = project === '__new';
    const r = await tryDo(
      () =>
        post('api/devices', {
          name,
          project: newProject ? name : project,
          newProject,
          template: template === 'example' ? 'modules' : template,
          example: template === 'example' ? example : undefined,
          core: board.core,
          fqbn: board.fqbn,
          options: board.options,
          protected: prot,
          profile: profile && !profileOff ? profile.id : undefined,
          ota: { host, port: port ? Number(port) : null, method, password: pw || undefined },
        }),
      t('Device “{name}” created', { name }),
    );
    saving = false;
    if (r) go(`/device/${enc(name)}`);
  }
</script>

<h1>{t('New device')}</h1>
{#if fromScan}
  <div class="notice info small form">
    {t('Taken from the device search:')} <strong>{q.name}</strong> ({q.host || q.ip}{q.port ? `:${q.port}` : ''}{q.board ? `, Board ${q.board}` : ''}). {t('Only the definition is created – nothing is flashed. Still choose project, core version and board options.')}
  </div>
{/if}
<div class="card stack form">
  <div class="grid">
    <label class="field">{t('Name (letters, digits, - and _)')}
      <input bind:value={name} placeholder={t('e.g. heating-basement')} />
    </label>
    <label class="field">{t('Project (code)')}
      <select bind:value={project}>
        {#if fromScan}<option value="" disabled>{t('– choose –')}</option>{/if}
        <option value="__new">{name ? t('New project “{name}”', { name }) : t('New project (named like the device)')}</option>
        {#each projects as p (p.name)}<option value={p.name}>{p.name}{p.devices.length ? ` (${t('used by {list}', { list: p.devices.join(', ') })})` : ''}</option>{/each}
      </select>
    </label>
  </div>
  {#if name && !nameOk}<div class="notice small">{t('Name: only letters, digits, - and _')}</div>{/if}
  {#if project === '__new'}
    <div class="tpl">
      <label class:on={template === 'modules'}>
        <input type="radio" bind:group={template} value="modules" />
        <span><strong>{t('With template (recommended)')}</strong><br /><span class="muted small">{t('Slim .ino, modules under src/ (network + OTA, example blinker), config.h – structured like embedded practice.')}</span></span>
      </label>
      <label class:on={template === 'empty'}>
        <input type="radio" bind:group={template} value="empty" />
        <span><strong>{t('Empty')}</strong><br /><span class="muted small">{t('Just one .ino with setup() and loop().')}</span></span>
      </label>
      <label class:on={template === 'example'}>
        <input type="radio" bind:group={template} value="example" />
        <span><strong>{t('From example')}</strong><br /><span class="muted small">{t('Ready-to-run project: relay, button, shutter, S0 meter, step sequence … – freely changeable afterwards.')}</span></span>
      </label>
    </div>
    {#if template === 'empty'}<div class="notice small">{t('Without OTA in the code, the device can only be updated via USB after the first flash.')}</div>{/if}
    {#if template === 'example'}<p class="muted small">{t('You pick the example below, after the board – then you only see fitting ones.')}</p>{/if}
  {/if}
  {#if fromScan && project === ''}<p class="muted small">{@html t('Device code not in Sketchyard yet? First import it under <a href="#/projects">Projects</a>, then choose it here.')}</p>{/if}

  <h2>Board</h2>
  {#if profiles.length}
    <div class="tpl">
      <label class:on={kind === 'board'}>
        <input type="radio" bind:group={kind} value="board" />
        <span><strong>Board</strong><br /><span class="muted small">{t('Any board – you fill the pin table yourself.')}</span></span>
      </label>
      <label class:on={kind === 'profile'}>
        <input type="radio" bind:group={kind} value="profile" />
        <span><strong>{t('Hardware profile')}</strong><br /><span class="muted small">{t('Board with built-in hardware (radio, display, GPS, battery …): the pin table is prefilled, the pins of the built-in hardware are locked – everything stays changeable.')}</span></span>
      </label>
    </div>
    {#if kind === 'profile'}
      <div class="tpl">
        {#each profiles as p (p.id)}
          <label class:on={profileId === p.id}>
            <input type="radio" name="profile" checked={profileId === p.id} onchange={() => pickProfile(p.id)} />
            <span><strong>{p.title}</strong><br /><span class="muted small">{p.hardware.join(' · ')}</span></span>
          </label>
        {/each}
      </div>
      {#if profile}
        <p class="muted small">
          {t('Prefilled in the pin table:')} {profile.io.map((r) => `${r.name} (GPIO${r.pin})`).join(', ')}{project === '__new' && template === 'empty' ? ` – ${t('only with template or example (device library)')}` : ''}.
          {t('Locked (built in):')} {Object.entries(profile.fixed).map(([g, why]) => `GPIO${g} ${why}`).join(', ')}.
          {profile.levels === 'config' ? t('Switching levels (Vext …) confirmed from a running configuration on real boards; board picture from the manufacturer documents.') : t('Switching levels and board picture from the manufacturer documents, not checked on a real board.')}
        </p>
      {/if}
      {#if profileOff}<div class="notice small">{t('The board no longer matches the profile – the device is created without the profile.')}</div>{/if}
    {/if}
  {/if}
  {#if kind === 'board' || profile}
    {#key profileId + kind}<BoardPicker bind:value={board} />{/key}
  {/if}

  {#if project === '__new' && template === 'example'}
    <h2>{t('Example')}</h2>
    {#if board.fqbn}<ExamplePicker bind:selected={example} fqbn={board.fqbn} />{:else}<p class="muted small">{t('Choose the board above first – then the fitting examples appear.')}</p>{/if}
  {/if}

  <h2>OTA <span class="muted small">{t('(flashing over the network – can also be entered later)')}</span></h2>
  <div class="grid">
    <label class="field">{t('Address (IP or name.local)')}
      <input bind:value={host} placeholder={t('e.g. 192.168.1.50 or device.local')} />
    </label>
    <label class="field">{t('Port (empty = board default)')}
      <input bind:value={port} inputmode="numeric" />
    </label>
    <label class="field">{t('Password')} {#if q.auth === 'yes'}<span class="warn-text">{t('– the device requires one')}</span>{/if}
      <span class="row">
        {#if showPw}<input class="grow" bind:value={pw} autocomplete="off" />{:else}<input class="grow" type="password" bind:value={pw} autocomplete="new-password" />{/if}
        <button class="flat small" onclick={() => (showPw = !showPw)}>{showPw ? t('hide') : t('show')}</button>
      </span>
    </label>
  </div>
  <p class="muted small">{@html t('The password goes into <code>secrets.yaml</code>, the device definition only refers to it with <code>!secret</code>.')}{method === 'http' ? ' ' + t('OTA method: ArduinoOTA by JAndrassy (HTTP).') : ''}</p>
  <label class="switch">
    <input type="checkbox" bind:checked={prot} />
    <span><strong>{t('Protected')}</strong> – {t('device moves or heats something (shutters, roof, heating): flashing only after typing the name, no “Install” from Home Assistant.')}</span>
  </label>

  <div class="row">
    <span class="muted small grow" style="overflow-wrap:anywhere">
      {#if missing.length}<span class="warn-text">{t('Still missing to create: {list}', { list: missing.join(', ') })}</span>
      {:else if board.fqbn}{t('Built with')} <code>{board.fqbn}{Object.keys(board.options).length ? ':' + Object.entries(board.options).map(([k, v]) => `${k}=${v}`).join(',') : ''}</code>, Core {board.core}.{/if}
    </span>
    <a class="btn flat" href="#/">{t('Cancel')}</a>
    <button disabled={!ready || saving} onclick={create} title={missing.length ? t('Missing: {list}', { list: missing.join(', ') }) : ''}>{t('Create')}</button>
  </div>
</div>

<style>
  .form {
    max-width: 1000px;
  }
  .notice.form {
    margin-bottom: 12px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
  }
  .tpl {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .tpl label {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 10px;
    cursor: pointer;
  }
  .tpl label.on {
    border-color: var(--primary);
    background: color-mix(in srgb, var(--primary) 6%, transparent);
  }
  .switch {
    display: flex;
    gap: 10px;
    align-items: flex-start;
  }
  .switch input {
    margin-top: 3px;
    width: 16px;
    height: 16px;
    accent-color: var(--warn);
  }
  @media (max-width: 700px) {
    .tpl {
      grid-template-columns: 1fr;
    }
  }
</style>
