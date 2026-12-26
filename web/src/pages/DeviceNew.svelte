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
  import ModulePicker from '../components/ModulePicker.svelte';
  import type { BoardValue, Defaults } from '../lib/types';

  // Vorbelegung aus „Im Netzwerk gefunden“: ?from=1&name=…&host=…&port=…&board=…&auth=yes&method=http
  const q = route.query;
  const fromScan = q.from === '1';
  const groupFor = (port: string, board: string) =>
    port === '3232' || /^esp32/.test(board) ? 'esp32:esp32' : port === '8266' ? 'esp8266:esp8266' : port === '2040' ? 'rp2040:rp2040' : port === '65280' ? 'arduino:avr' : '';
  const g = groupFor(q.port ?? '', q.board ?? '');
  const boardId = q.board && q.board !== 'arduino' ? q.board : '';

  // Drei Schritte: 1 Name · 2 Board · 3 Netzwerk – alles Weitere steht unter „Erweitert“
  let step = $state(1);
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
  // WLAN: gespeichertes (wifi_ssid aus secrets.yaml) oder gleich ein neues – landet in secrets.yaml, nie in der Gerätedatei
  let secretNames = $state<string[]>([]);
  let wifiMode = $state<'saved' | 'new' | 'later'>('new');
  let wifiSsid = $state('');
  let savedSsid = $state('');
  let wifiPw = $state('');
  let showWifiPw = $state(false);
  let broker = $state(false);
  let defMissing = $state<Defaults['missing']>([]);
  let ha = $state(true);
  // Hotspot als Rückfall (0.20): vorgeschlagen, sobald ap_password in secrets.yaml steht
  let hotspot = $state(true);
  // Assistent (A35): gewählte Module mit Anzahl – Pins schlägt der Server vor
  let picks = $state<Record<string, number>>({});

  // Hardware-Profil: Board + fest verbaute Hardware (Funk, Display, GPS, Akku, LED, Taster) – füllt nur vor
  interface Profile {
    id: string;
    title: string;
    fqbn: string;
    hardware: string[];
    io: { name: string; pin: number; type: string; label?: string }[];
    fixed: Record<string, string>;
    levels: 'config' | 'docs';
    options?: Record<string, string>;
    absent?: Record<string, string>;
    flash?: string;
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
    if (p) board = { core: `${p.fqbn.split(':').slice(0, 2).join(':')}@`, fqbn: p.fqbn, options: { ...(p.options ?? {}) } };
  }

  onMount(async () => {
    const [pr, pf, sn, st, wn] = await Promise.all([
      get<{ name: string; devices: string[] }[]>('api/projects'),
      get<Profile[]>('api/profiles').catch(() => [] as Profile[]),
      get<string[]>('api/secrets/names').catch(() => [] as string[]),
      get<Defaults>('api/defaults').catch(() => null),
      get<{ ssid: string | null }>('api/secrets/wifi-name').catch(() => ({ ssid: null })),
    ]);
    savedSsid = wn.ssid ?? '';
    projects = pr;
    profiles = pf;
    secretNames = sn;
    if (sn.includes('wifi_ssid')) wifiMode = 'saved';
    broker = !!st?.mqtt.host;
    defMissing = st?.missing ?? [];
  });

  const nameOk = $derived(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(name));
  const nameTaken = $derived(projects.some((p) => p.devices.includes(name)));
  /** Gerätebibliothek (Bausteine) – nur RP2040/RP2350, ESP32, ESP8266 und nicht mit leerer Vorlage */
  const withLib = $derived(/^(rp2040:rp2040|esp32:esp32|esp8266:esp8266):/.test(board.fqbn) && !(project === '__new' && template === 'empty'));
  /** WLAN-Boards wie im Server (defaultBlocks) – die übrigen RP2040 nehmen Ethernet (W5500) */
  const wifiBoard = $derived(/^esp(8266|32):/.test(board.fqbn) || /^rp2040:rp2040:rpipico2?w$/.test(board.fqbn));
  const step1Ok = $derived(nameOk && !nameTaken && !!project);
  const step2Ok = $derived((kind === 'board' || !!profile) && !!board.core && !!board.fqbn && (project !== '__new' || template !== 'example' || !!example));
  const wifiOk = $derived(!withLib || !wifiBoard || wifiMode !== 'new' || !!wifiSsid.trim());
  /** Was zum Anlegen noch fehlt – steht sichtbar neben „Anlegen“ */
  const missing = $derived(
    [
      !nameOk ? t('Name') : nameTaken ? t('Name already taken') : '',
      !project ? t('Project') : '',
      kind === 'profile' && !profile ? t('Hardware profile') : !board.core ? t('Board package') : !board.fqbn ? 'Board' : '',
      project === '__new' && template === 'example' && !example ? t('Example') : '',
      !wifiOk ? t('WiFi name') : '',
    ].filter(Boolean),
  );
  const ready = $derived(step1Ok && step2Ok && wifiOk);

  function next(e?: Event) {
    e?.preventDefault();
    if (step === 1 && step1Ok) step = 2;
    else if (step === 2 && step2Ok) step = 3;
    else if (step === 3 && ready) void create();
  }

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
          // Neuling-Weg: OTA-Passwort erzeugen, HA nur abschalten, wenn ausdrücklich gewählt
          otaAuto: true,
          ha: withLib ? (ha ? undefined : false) : undefined,
          modules: project === '__new' && template === 'modules' && withLib ? Object.entries(picks).filter(([, n]) => n > 0).map(([type, count]) => ({ type, count })) : undefined,
          hotspot: withLib && wifiBoard && secretNames.includes('ap_password') && hotspot ? true : undefined,
          wifi: !withLib || !wifiBoard ? undefined : wifiMode === 'later' ? false : wifiMode === 'new' && wifiSsid.trim() ? { ssid: wifiSsid.trim(), password: wifiPw || undefined } : undefined,
        }),
      t('Device “{name}” created', { name }),
    );
    wifiPw = '';
    saving = false;
    if (r) go(`/device/${enc(name)}?setup=1`);
  }
  const STEPS = $derived([t('Name'), 'Board', t('Network')]);
</script>

<h1>{t('New device')}</h1>
{#if fromScan}
  <div class="notice info small form">
    {t('Taken from the device search:')} <strong>{q.name}</strong> ({q.host || q.ip}{q.port ? `:${q.port}` : ''}{q.board ? `, Board ${q.board}` : ''}). {t('Only the definition is created – nothing is flashed. Still choose project, core version and board options.')}
  </div>
{/if}
<ol class="steps form" aria-label={t('Steps')}>
  {#each STEPS as s, i (s)}
    <li class:now={step === i + 1} class:done={step > i + 1}>
      <button class="flat small" disabled={i + 1 > step && !(i === 1 ? step1Ok : step1Ok && step2Ok)} onclick={() => (step = i + 1)}><span class="num">{i + 1}</span> {s}</button>
    </li>
  {/each}
</ol>
<form class="card stack form" onsubmit={next}>
  {#if step === 1}
    <label class="field">{t('What is the device called?')}
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={name} placeholder={t('e.g. heating-basement')} autofocus autocomplete="off" spellcheck="false" />
    </label>
    <p class="muted small">{t('Letters, digits, - and _. The name is shown in Home Assistant and is the network name of the device.')}</p>
    {#if name && !nameOk}<div class="notice small">{t('Name: only letters, digits, - and _')}</div>{/if}
    {#if nameTaken}<div class="notice small">{t('A device with this name already exists.')}</div>{/if}
    <details class="adv" open={fromScan || project !== '__new' || template !== 'modules'}>
      <summary class="small">{t('Advanced: project, template, protection')}</summary>
      <div class="stack">
        <label class="field">{t('Project (code)')}
          <select bind:value={project}>
            {#if fromScan}<option value="" disabled>{t('– choose –')}</option>{/if}
            <option value="__new">{name ? t('New project “{name}”', { name }) : t('New project (named like the device)')}</option>
            {#each projects as p (p.name)}<option value={p.name}>{p.name}{p.devices.length ? ` (${t('used by {list}', { list: p.devices.join(', ') })})` : ''}</option>{/each}
          </select>
        </label>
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
          {#if template === 'example'}<p class="muted small">{t('You pick the example in the next step, after the board – then you only see fitting ones.')}</p>{/if}
        {/if}
        {#if fromScan && project === ''}<p class="muted small">{@html t('Device code not in Sketchyard yet? First import it under <a href="#/projects">Projects</a>, then choose it here.')}</p>{/if}
        <label class="switch">
          <input type="checkbox" bind:checked={prot} />
          <span><strong>{t('Protected')}</strong> – {t('device moves or heats something (shutters, roof, heating): flashing only after typing the name, no “Install” from Home Assistant.')}</span>
        </label>
      </div>
    </details>
  {:else if step === 2}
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
            {#if profile.io.length}{t('Prefilled in the pin table:')} {profile.io.map((r) => `${r.name} (GPIO${r.pin})`).join(', ')}{project === '__new' && template === 'empty' ? ` – ${t('only with template or example (device library)')}` : ''}.{/if}
            {#if Object.keys(profile.fixed).length}{t('Locked (built in):')} {Object.entries(profile.fixed).map(([g, why]) => `GPIO${g} ${why}`).join(', ')}.{/if}
            {#if Object.keys(profile.absent ?? {}).length}{t('Locked (not on the header):')} {Object.keys(profile.absent ?? {}).map((g) => (g === '17' ? 'A0' : `GPIO${g}`)).join(', ')}.{/if}
            {profile.levels === 'config' ? t('Switching levels (Vext …) confirmed from a running configuration on real boards; board picture from the manufacturer documents.') : t('Switching levels and board picture from the manufacturer documents, not checked on a real board.')}
          </p>
          {#if profile.flash}<div class="notice small">{profile.flash}</div>{/if}
        {/if}
        {#if profileOff}<div class="notice small">{t('The board no longer matches the profile – the device is created without the profile.')}</div>{/if}
      {/if}
    {/if}
    {#if kind === 'board' || profile}
      {#key profileId + kind}<BoardPicker bind:value={board} simple={!fromScan} />{/key}
    {/if}
    {#if project === '__new' && template === 'modules' && withLib && board.fqbn && !profileOff}
      <ModulePicker {board} profile={profile?.id} bind:picks />
    {/if}
    {#if project === '__new' && template === 'example'}
      <h2>{t('Example')}</h2>
      {#if board.fqbn}<ExamplePicker bind:selected={example} fqbn={board.fqbn} />{:else}<p class="muted small">{t('Choose the board above first – then the fitting examples appear.')}</p>{/if}
    {/if}
  {:else}
    {#if withLib && wifiBoard}
      <h2>{t('WiFi')}</h2>
      <div class="tpl">
        {#if secretNames.includes('wifi_ssid')}
          <label class:on={wifiMode === 'saved'}>
            <input type="radio" bind:group={wifiMode} value="saved" />
            <span><strong>{savedSsid ? t('Default WiFi ({ssid})', { ssid: savedSsid }) : t('Default WiFi')}</strong><br /><span class="muted small">{t('from Settings → Default credentials')}</span></span>
          </label>
        {/if}
        <label class:on={wifiMode === 'new'}>
          <input type="radio" bind:group={wifiMode} value="new" />
          <span><strong>{secretNames.includes('wifi_ssid') ? t('Other WiFi') : t('Enter WiFi')}</strong><br /><span class="muted small">{secretNames.includes('wifi_ssid') ? t('Only for this device – stored as its own secrets, the default stays unchanged.') : t('Becomes the default WiFi for further devices (Settings → Default credentials).')}</span></span>
        </label>
        <label class:on={wifiMode === 'later'}>
          <input type="radio" bind:group={wifiMode} value="later" />
          <span><strong>{t('Later')}</strong><br /><span class="muted small">{t('No WiFi is entered now – set it up via the USB cable right after the first install (“Set up WiFi”).')}</span></span>
        </label>
      </div>
      {#if wifiMode === 'new'}
        <div class="grid">
          <label class="field">{t('WiFi name')}<input bind:value={wifiSsid} maxlength="32" autocomplete="off" spellcheck="false" /></label>
          <label class="field">{t('Password')}
            <span class="row">
              {#if showWifiPw}<input class="grow" bind:value={wifiPw} maxlength="63" autocomplete="off" />{:else}<input class="grow" type="password" bind:value={wifiPw} maxlength="63" autocomplete="new-password" />{/if}
              <button type="button" class="flat small" onclick={() => (showWifiPw = !showWifiPw)}>{showWifiPw ? t('hide') : t('show')}</button>
            </span>
          </label>
        </div>
      {/if}
      {#if secretNames.includes('ap_password')}
        <label class="switch">
          <input type="checkbox" bind:checked={hotspot} />
          <span><strong>{t('Hotspot as fallback')}</strong> – {@html t('if the device cannot find its WiFi for 3 minutes, it opens the hotspot “{name}-setup” (password <code>ap_password</code>); enter the new WiFi there on your phone, no USB needed.', { name: name || '…' })}</span>
        </label>
      {:else}
        <p class="muted small">{@html t('Tip: with <code>ap_password</code> (at least 8 characters) in secrets.yaml, the assistant also switches on the hotspot as fallback – then a new WiFi password needs no USB.')}</p>
      {/if}
    {:else if withLib}
      <p class="muted small">{t('This board connects via network cable (Ethernet, W5500) – no WiFi needed.')}</p>
    {:else}
      <p class="muted small">{t('Without the device library (empty template or board without blocks) the network is in your own code.')}</p>
    {/if}
    {#if withLib && defMissing.some((m) => m.startsWith('mqtt'))}
      <div class="notice err small">{t('MQTT for devices incomplete (broker, user or password missing) – the Mosquitto of Home Assistant refuses the device.')} <a href="#/settings">{t('Complete the default credentials')}</a></div>
    {/if}
    {#if withLib}
      <label class="switch">
        <input type="checkbox" bind:checked={ha} />
        <span><strong>{t('Show in Home Assistant')}</strong> – {broker ? t('values and switches of the pin table appear in HA via MQTT.') : t('needs the MQTT broker in the settings – can be entered later.')}</span>
      </label>
      <p class="muted small">{t('Already on: update over the network (OTA, with its own password), status and logs in the app.')}</p>
    {/if}
    <details class="adv" open={fromScan}>
      <summary class="small">{t('Advanced: address and OTA password')}</summary>
      <div class="stack">
        <div class="grid">
          <label class="field">{t('Address (IP or name.local)')}
            <input bind:value={host} placeholder={t('empty = found automatically')} />
          </label>
          <label class="field">{t('Port (empty = board default)')}
            <input bind:value={port} inputmode="numeric" />
          </label>
          <label class="field">{t('OTA password')} {#if q.auth === 'yes'}<span class="warn-text">{t('– the device requires one')}</span>{/if}
            <span class="row">
              {#if showPw}<input class="grow" bind:value={pw} autocomplete="off" />{:else}<input class="grow" type="password" bind:value={pw} autocomplete="new-password" />{/if}
              <button type="button" class="flat small" onclick={() => (showPw = !showPw)}>{showPw ? t('hide') : t('show')}</button>
            </span>
          </label>
        </div>
        <p class="muted small">{@html t('Empty = Sketchyard creates one. The password goes into <code>secrets.yaml</code>, the device definition only refers to it with <code>!secret</code>.')}{method === 'http' ? ' ' + t('OTA method: ArduinoOTA by JAndrassy (HTTP).') : ''}</p>
      </div>
    </details>
  {/if}

  <div class="row">
    <span class="muted small grow" style="overflow-wrap:anywhere">
      {#if step === 3 && missing.length}<span class="warn-text">{t('Still missing to create: {list}', { list: missing.join(', ') })}</span>
      {:else if step >= 2 && board.fqbn}{t('Built with')} <code>{board.fqbn}</code>, Core {board.core}.{/if}
    </span>
    {#if step > 1}<button type="button" class="flat" onclick={() => step--}>{t('Back')}</button>{:else}<a class="btn flat" href="#/">{t('Cancel')}</a>{/if}
    {#if step < 3}
      <button type="submit" disabled={step === 1 ? !step1Ok : !step2Ok}>{t('Next')}</button>
    {:else}
      <button type="submit" disabled={!ready || saving} title={missing.length ? t('Missing: {list}', { list: missing.join(', ') }) : ''}>{t('Create')}</button>
    {/if}
  </div>
</form>

<style>
  .form {
    max-width: 1000px;
  }
  .notice.form {
    margin-bottom: 12px;
  }
  .steps {
    display: flex;
    gap: 6px;
    list-style: none;
    padding: 0;
    margin: 0 0 12px;
    flex-wrap: wrap;
  }
  .steps button {
    color: var(--text2);
  }
  .steps li.now button {
    color: var(--primary);
    font-weight: 600;
  }
  .steps li.done button {
    color: var(--text);
  }
  .num {
    display: inline-grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 1px solid currentColor;
    font-size: 12px;
    margin-right: 4px;
  }
  .steps li.done .num {
    background: var(--ok, #2e7d32);
    border-color: var(--ok, #2e7d32);
    color: #fff;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
  }
  .tpl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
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
  .tpl input[type='radio'] {
    width: 18px;
    height: 18px;
    flex: none;
  }
  .adv > summary {
    cursor: pointer;
    color: var(--text2);
    padding: 4px 0;
  }
  .adv[open] > summary {
    margin-bottom: 8px;
  }
  .switch {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    cursor: pointer;
  }
  .switch input {
    margin-top: 3px;
    width: 18px;
    height: 18px;
    flex: none;
  }
</style>
