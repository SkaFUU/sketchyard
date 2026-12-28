<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, put, del, enc } from '../lib/api';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { ask, askText, confirmBox } from '../lib/dialog.svelte';
  import CodeBox from '../components/CodeBox.svelte';
  import McpSettings from '../components/McpSettings.svelte';
  import OwnModules from '../components/OwnModules.svelte';
  import { ATTRIBUTION, COPYRIGHT, MAKER_URL, sourceUrl } from '../lib/source';
  import { t, lang, setLang, langChosen, locale, LANGS, type Lang } from '../lib/i18n.svelte';
  import type { Defaults } from '../lib/types';

  // ---------- Sprache ----------
  let langSel = $state<Lang | ''>(langChosen() ? lang() : '');
  let devLang = $state<Lang>('en');
  async function pickLang(v: Lang | '') {
    langSel = v;
    setLang(v || null);
    // Namen der Status-Entitäten in HA folgen der App-Sprache (gilt ab dem nächsten Build)
    if (devLang !== lang() && (await tryDo(() => put('api/settings', { deviceLang: lang() })))) devLang = lang();
  }

  let info = $state<{ version: string; data: string; port: number; ha: boolean; auth?: boolean; docker?: boolean } | null>(null);

  // ---------- Anmeldung (nur ohne Home Assistant, z. B. Docker) ----------
  let authFixed = $state(false);
  let pwOld = $state('');
  let pwNew = $state('');
  let pwNew2 = $state('');
  async function changePassword() {
    if (pwNew !== pwNew2) return toast(t('The two passwords differ'), true);
    if (await tryDo(() => post('api/auth/password', { old: pwOld, password: pwNew }), t('Password changed - other browsers are signed out'))) pwOld = pwNew = pwNew2 = '';
  }
  async function logout() {
    await post('api/auth/logout').catch(() => undefined);
    location.reload();
  }

  // ---------- Secrets (verdeckt) ----------
  let entries = $state<{ key: string; value: string; reserved?: boolean }[]>([]);
  let shown = $state<Record<string, boolean>>({});
  let allShown = $state(false);
  let rawOpen = $state(false);
  let raw = $state('');
  let rawSaved = $state('');
  async function loadSecrets() {
    entries = (await tryDo(() => get<{ key: string; value: string; reserved?: boolean }[]>('api/secrets/entries'))) ?? [];
  }
  const mask = (v: string) => (v ? '••••••••' : t('(empty)'));
  async function editSecret(key: string) {
    // alter Wert wird nicht vorausgefüllt (stünde sonst im Klartext im Feld)
    const v = await ask({ title: t('Change secret “{key}”', { key }), input: { label: t('New value (leave empty = unchanged)'), value: '' }, ok: t('Save') });
    if (v === null) return;
    if (v === '') return toast(t('Nothing changed'));
    if (await tryDo(() => put('api/secrets/entry', { key, value: v }), t('Saved'))) await loadSecrets();
  }
  async function addSecret() {
    const key = await askText(t('New secret'), t('Name (letters, digits, _)'), '', t('Device definitions and parameters use it by its name, e.g. wifi_password.'));
    if (!key) return;
    if (entries.some((e) => e.key === key)) return toast(t('“{key}” already exists', { key }), true);
    const v = await ask({ title: t('Value for “{key}”', { key }), input: { label: t('Value') }, ok: t('Save') });
    if (v === null) return;
    if (await tryDo(() => put('api/secrets/entry', { key, value: v }), t('Saved'))) await loadSecrets();
  }
  // Zufällig erzeugen (A28): nur LoRa-Schlüssel und OTA-Passwort; der Wert kommt nie zurück
  type GenKind = 'lora' | 'ota';
  const genKindOf = (key: string): GenKind | null => (/^lora_(key|net)/.test(key) ? 'lora' : /^ota_password/.test(key) ? 'ota' : null);
  async function generateNew(kind: GenKind) {
    const pre = kind === 'lora' ? 'lora_key_' : 'ota_password_';
    const key = await askText(kind === 'lora' ? t('Generate LoRa key') : t('Generate OTA password'), t('Name (letters, digits, _)'), pre, kind === 'lora' ? t('32 random hex digits (16 bytes), one key per device – e.g. lora_key_ plus the device name.') : t('24 random characters (letters, digits, - and _).'));
    if (!key) return;
    if (entries.some((e) => e.key === key)) return toast(t('“{key}” already exists', { key }), true);
    if (await tryDo(() => post('api/secrets/generate', { key, kind }), t('Generated'))) await loadSecrets();
  }
  async function regenerate(key: string, kind: GenKind) {
    const warn = /^lora_net/.test(key) ? t('This is the network key of a LoRa gateway: every device with derived key in this network (network:) gets a new key. Flash the gateway and all these devices again – until then they lose the connection.') : kind === 'lora' ? t('Devices with the old key lose the connection until they are flashed again (device and gateway).') : t('Devices with the old password accept no OTA update until they are flashed again via USB or with the old password.');
    if (!(await confirmBox(t('Generate “{key}” again?', { key }), warn, t('Generate new'), true))) return;
    if (await tryDo(() => post('api/secrets/generate', { key, kind, overwrite: true }), t('Generated'))) await loadSecrets();
  }
  async function removeSecret(key: string) {
    if (!(await confirmBox(t('Delete secret'), t('Delete “{key}”? Devices that use it can then no longer be built or flashed.', { key }), t('Delete'), true))) return;
    if (await tryDo(() => del(`api/secrets/entry/${enc(key)}`), t('Deleted'))) await loadSecrets();
  }
  async function openRaw() {
    raw = rawSaved = (await get<{ text: string }>('api/secrets')).text;
    rawOpen = true;
  }
  async function saveRaw() {
    if (await tryDo(() => put('api/secrets', { text: raw }), t('secrets.yaml saved'))) {
      rawSaved = raw;
      await loadSecrets();
    }
  }

  // ---------- MQTT ----------
  interface MqttStatus {
    connected: boolean;
    source?: string;
    error?: string;
    passive?: boolean;
    passiveReason?: string;
    ha?: boolean;
  }
  let force = $state(false);
  let mq = $state<MqttStatus | null>(null);
  let mqUrl = $state('');
  let mqUser = $state('');
  let mqSecret = $state('');
  let mqSaved = $state('');
  async function loadMqtt() {
    mq = await get<MqttStatus>('api/mqtt');
  }
  // Standard-Zugangsdaten (0.25.1): WLAN + Broker für Geräte (werden in die Firmware gebaut).
  // Passwörter kommen nie vom Server zurück – leeres Feld = unverändert.
  let defs = $state<Defaults | null>(null);
  let dSsid = $state('');
  let dWpw = $state('');
  let dHost = $state('');
  let dPort = $state('');
  let dUser = $state('');
  let dMpw = $state('');
  let dSaved = $state('');
  const dKey = $derived(`${dSsid}|${dHost}|${dPort}|${dUser}|${dWpw}|${dMpw}`);
  function takeDefaults(d: Defaults) {
    defs = d;
    dSsid = d.wifi.ssid;
    dHost = d.mqtt.host;
    dPort = d.mqtt.port ? String(d.mqtt.port) : '';
    dUser = d.mqtt.username;
    dWpw = dMpw = '';
    dSaved = dKey;
  }
  async function saveDefaults() {
    const r = await tryDo(
      () => put<Defaults>('api/defaults', { wifi: { ssid: dSsid, password: dWpw || undefined }, mqtt: { host: dHost, port: dPort || null, username: dUser, password: dMpw || undefined } }),
      t('Saved – applies from the next build'),
    );
    if (r) {
      takeDefaults(r);
      await loadSecrets();
    }
  }
  async function setForce(v: boolean) {
    if (await tryDo(() => put('api/settings', { mqttForce: v }), v ? t('This instance reports to HA') : t('Saved'))) setTimeout(loadMqtt, 2500);
  }
  async function saveMqtt() {
    if (await tryDo(() => put('api/settings', { mqtt: { url: mqUrl, username: mqUser, passwordSecret: mqSecret } }), t('MQTT saved'))) {
      mqSaved = `${mqUrl}|${mqUser}|${mqSecret}`;
      setTimeout(loadMqtt, 1500);
    }
  }

  // ---------- Werte aus Home Assistant (A24) ----------
  let hv = $state<{ configured: boolean; connected: boolean; error?: string; version?: string; env?: boolean } | null>(null);
  let haUrl = $state('');
  let haSecret = $state('');
  let haSaved = $state('');
  async function loadHv() {
    hv = await get('api/havalues').catch(() => null);
  }
  async function saveHa() {
    if (await tryDo(() => put('api/settings', { haApi: { url: haUrl, tokenSecret: haSecret } }), t('Saved'))) {
      haSaved = `${haUrl}|${haSecret}`;
      setTimeout(loadHv, 2000);
    }
  }

  // ---------- Sicherung ----------
  let bSecrets = $state(true);
  let bFirmware = $state<'none' | 'flashed' | 'all'>('flashed');
  type Choice = 'import' | 'replace' | 'skip';
  interface Item {
    key: string;
    kind: string;
    name: string;
    status: 'new' | 'same' | 'different';
    detail?: string;
    choice: Choice;
  }
  let preview = $state<{ upload: string; manifest: { created?: string; app?: string; secrets?: boolean }; items: Item[] } | null>(null);
  let importing = $state(false);
  let importResult = $state<string[] | null>(null);
  const kindLabel = $derived<Record<string, string>>({ project: t('Projects'), device: t('Devices'), library: t('Own libraries'), secret: 'Secrets', settings: t('Settings'), firmware: t('Firmware versions') });
  const statusLabel = $derived({ new: t('new'), same: t('same'), different: t('different from here') });
  const grouped = $derived(preview ? Object.keys(kindLabel).map((k) => ({ kind: k, items: preview!.items.filter((i) => i.kind === k) })).filter((g) => g.items.length) : []);
  function download() {
    const url = `api/backup?secrets=${bSecrets ? 1 : 0}&firmware=${bFirmware}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  async function pickBackup(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    (e.target as HTMLInputElement).value = '';
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    importResult = null;
    preview = (await tryDo(() => post('api/backup/preview', fd))) ?? null;
  }
  function setAll(kind: string, c: Choice) {
    for (const i of preview?.items ?? []) if (i.kind === kind && (c !== 'import' || i.status === 'new') && (c !== 'replace' || i.status !== 'new')) i.choice = c;
  }
  async function doImport() {
    if (!preview) return;
    importing = true;
    const choices = Object.fromEntries(preview.items.map((i) => [i.key, i.choice]));
    const r = await tryDo(() => post<{ done: string[] }>('api/backup/import', { upload: preview!.upload, choices }));
    importing = false;
    if (r) {
      importResult = r.done;
      preview = null;
      toast(t('{n} entries taken over', { n: r.done.length }));
      await loadSecrets();
    }
  }

  onMount(async () => {
    info = await get('api/info');
    if (info?.auth) authFixed = !!(await get<{ fixed?: boolean }>('api/auth').catch(() => null))?.fixed;
    await loadSecrets();
    const s = await get<{ mqtt?: { url: string; username?: string; passwordSecret?: string }; deviceMqtt?: { host: string; port?: number; username?: string; passwordSecret?: string }; deviceLang?: Lang; haApi?: { url: string; tokenSecret?: string } }>('api/settings');
    haUrl = s.haApi?.url ?? '';
    haSecret = s.haApi?.tokenSecret ?? '';
    haSaved = `${haUrl}|${haSecret}`;
    void loadHv();
    devLang = s.deviceLang ?? 'en';
    const d = await get<Defaults>('api/defaults').catch(() => null);
    if (d) takeDefaults(d);
    mqUrl = s.mqtt?.url ?? '';
    mqUser = s.mqtt?.username ?? '';
    mqSecret = s.mqtt?.passwordSecret ?? '';
    mqSaved = `${mqUrl}|${mqUser}|${mqSecret}`;
    await loadMqtt();
  });
</script>

<h1>{t('Settings')}</h1>
<div class="cols">
  <div class="stack">
    <div class="card stack" class:missing={!!defs?.missing.length} id="defaults">
      <div class="row">
        <h2 class="grow">{t('Default credentials')}</h2>
        {#if defs}{#if defs.missing.length}<span class="badge err">{t('incomplete')}</span>{:else}<span class="badge ok">{t('complete')}</span>{/if}{/if}
      </div>
      <p class="muted small">{t('Every new device uses this WiFi and this MQTT broker. Stored as secrets, built into the firmware – after a change, rebuild and flash the devices. Passwords are never shown; an empty password field keeps the stored one.')}</p>
      <h3>{t('WiFi')}</h3>
      <div class="grid2">
        <label class="field">{t('WiFi name')}<input bind:value={dSsid} maxlength="32" autocomplete="off" spellcheck="false" class:bad={defs?.missing.includes('wifi_ssid')} /></label>
        <label class="field">{t('WiFi password')}<input type="password" bind:value={dWpw} autocomplete="new-password" placeholder={defs?.wifi.passwordSet ? t('set – leave empty = unchanged') : t('not set')} class:bad={defs?.missing.includes('wifi_password')} /></label>
      </div>
      <h3>{t('MQTT for devices')}</h3>
      <p class="muted small">{@html t('Devices with the blocks <strong>Status</strong> or <strong>Logs</strong> log in to the broker with these credentials. The Mosquitto of Home Assistant refuses devices without user and password.')}</p>
      <div class="grid3">
        <label class="field">{t('Broker address (IP of Home Assistant)')}<input bind:value={dHost} placeholder={t('e.g. 192.168.1.10')} class:bad={defs?.missing.includes('mqtt_host')} /></label>
        <label class="field">Port<input bind:value={dPort} placeholder="1883" inputmode="numeric" /></label>
        <label class="field">{t('User')}<input bind:value={dUser} placeholder={t('e.g. sketchyard-devices')} autocomplete="off" class:bad={defs?.missing.includes('mqtt_user')} /></label>
      </div>
      <label class="field">{t('MQTT password')}<input type="password" bind:value={dMpw} autocomplete="new-password" placeholder={defs?.mqtt.passwordSet ? t('set – leave empty = unchanged') : t('not set')} class:bad={defs?.missing.includes('mqtt_password')} /></label>
      <p class="muted small">{t('Recommendation: create a separate user just for devices (Home Assistant → Settings → People → Users, or in the Mosquitto app under “Logins”).')}</p>
      <div class="row"><span class="grow"></span><button disabled={dKey === dSaved} onclick={saveDefaults}>{t('Save')}</button></div>
    </div>

    <div class="card stack">
      <div class="row">
        <h2 class="grow">Secrets <span class="muted small">secrets.yaml</span></h2>
        <button class="flat small" onclick={() => ((allShown = !allShown), (shown = {}))}>{allShown ? t('hide all') : t('show all')}</button>
        <button class="small" onclick={addSecret}>+ {t('New')}</button>
      </div>
      <p class="muted small">{@html t('Passwords and credentials. Used by name: <code>!secret name</code> in the definition or as a parameter. Stored only in the data folder, never in project code, never in logs.')}</p>
      {#if !entries.length}<p class="muted small">{t('None yet.')}</p>{/if}
      <table class="secrets">
        <tbody>
          {#each entries as e (e.key)}
            <tr>
              <td class="mono">{e.key}</td>
              <td class="mono val">{allShown || shown[e.key] ? e.value : mask(e.value)}{#if e.reserved}<span class="warn small" title={t('The value is a Sketchyard keyword (e.g. sketchyard). It is never hidden – do not use it for a password.')}> ⚠ {t('keyword, not hidden')}</span>{/if}</td>
              <td class="acts">
                <button class="flat small" onclick={() => (shown[e.key] = !shown[e.key])} disabled={allShown}>{shown[e.key] || allShown ? t('hide') : t('show')}</button>
                <button class="flat small" onclick={() => editSecret(e.key)}>{t('change')}</button>
                {#if genKindOf(e.key)}<button class="flat small" onclick={() => regenerate(e.key, genKindOf(e.key)!)} title={t('Generate a new random value')}>{t('new random')}</button>{/if}
                <button class="danger small" onclick={() => removeSecret(e.key)} title={t('Delete')}>×</button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if !rawOpen}
        <div class="row">
          <span class="muted small">{t('Generate randomly:')}</span>
          <button class="flat small" onclick={() => generateNew('lora')}>+ {t('LoRa key')}</button>
          <button class="flat small" onclick={() => generateNew('ota')}>+ {t('OTA password')}</button>
          <span class="grow"></span><button class="flat small" onclick={openRaw}>{t('Edit file (YAML, values visible) …')}</button></div>
      {:else}
        <div class="notice small">{t('The file shows all values in plain text.')}</div>
        <CodeBox bind:value={raw} language="yaml" height="240px" onsave={saveRaw} />
        <div class="row"><span class="grow"></span><button class="flat small" onclick={() => (rawOpen = false)}>{t('Close')}</button><button class="small" disabled={raw === rawSaved} onclick={saveRaw}>{t('Save')}</button></div>
      {/if}
    </div>

    <div class="card stack">
      <div class="row">
        <h2 class="grow">MQTT (Home Assistant)</h2>
        {#if mq}
          {#if mq.connected}<span class="badge ok">{t('connected')} · {mq.source}</span>
          {:else if mq.source}<span class="badge err" title={mq.error ?? ''}>{t('not connected')}{mq.error ? ` – ${mq.error}` : ''}</span>
          {:else}<span class="badge">{t('off')}</span>{/if}
        {/if}
      </div>
      <p class="muted small">{@html t('Per device, Home Assistant shows: <strong>Online</strong>, <strong>Firmware</strong> (update – “Install” flashes via OTA, not for protected devices) and a <strong>Build</strong> button.')}</p>
      {#if info?.ha && mq?.source === 'Home Assistant (Mosquitto)'}
        <p class="small">{t('Runs as a Home Assistant app: the credentials come automatically from the Mosquitto app.')}</p>
      {:else}
        <div class="grid3">
          <label class="field">Broker <input bind:value={mqUrl} placeholder={t('mqtt://192.168.1.10:1883 – empty = off')} /></label>
          <label class="field">{t('User')} <input bind:value={mqUser} /></label>
          <label class="field">{t('Password (secret name)')}
            <select bind:value={mqSecret}>
              <option value="">{t('no password')}</option>
              {#each entries as e (e.key)}<option value={e.key}>{e.key}</option>{/each}
            </select>
          </label>
        </div>
        <div class="row"><span class="grow"></span><button disabled={`${mqUrl}|${mqUser}|${mqSecret}` === mqSaved} onclick={saveMqtt}>{t('Save and connect')}</button></div>
        {#if info?.docker}<p class="muted small">{t('Any MQTT broker works, e.g. the Mosquitto app of Home Assistant (create a user there) or your own Mosquitto. Without a broker, building and flashing still work – only the entities in Home Assistant are missing.')}</p>
        {:else if mqUrl}<p class="muted small">{t('For development only: if a Sketchyard app in Home Assistant manages the same devices, this instance reports nothing to HA (otherwise everything would be there twice).')}</p>{/if}
      {/if}
      {#if mq?.passive}
        <div class="notice small">
          {mq.passiveReason}
          <label class="row" style="margin-top:6px"><input type="checkbox" bind:checked={force} onchange={() => setForce(force)} /> {t('report to HA anyway (only if the HA instance does not manage these devices)')}</label>
        </div>
      {/if}
    </div>

    <div class="card stack">
      <div class="row">
        <h2 class="grow">{t('Home Assistant values for devices')}</h2>
        {#if hv}
          {#if hv.connected}<span class="badge ok">{t('connected')}{hv.version ? ` · HA ${hv.version}` : ''}</span>
          {:else if hv.configured || hv.error}<span class="badge err">{t('not connected')}{hv.error ? ` – ${hv.error}` : ''}</span>
          {:else}<span class="badge">{t('off')}</span>{/if}
        {/if}
      </div>
      <p class="muted small">{t('Devices can read states of Home Assistant entities (block “Values from Home Assistant”). Read only: the app never changes anything in Home Assistant.')}</p>
      {#if info?.ha}
        <p class="small">{t('Runs as a Home Assistant app: access comes automatically.')}</p>
      {:else if hv?.env}
        <p class="small">{@html t('Set via <code>SKETCHYARD_HA_URL</code> and <code>SKETCHYARD_HA_TOKEN</code> (docker-compose.yml).')}</p>
      {:else}
        <div class="grid2">
          <label class="field">{t('Home Assistant address')}<input bind:value={haUrl} placeholder={t('e.g. http://homeassistant.local:8123 – empty = off')} /></label>
          <label class="field">{t('Long-lived token (secret)')}
            <select bind:value={haSecret}>
              <option value="">{t('– choose –')}</option>
              {#each entries as e (e.key)}<option value={e.key}>{e.key}</option>{/each}
            </select>
          </label>
        </div>
        <p class="muted small">{t('Create the token in Home Assistant: your profile → Security → Long-lived access tokens. Store it here as a secret (e.g. ha_token) – it never appears in device files or logs.')}</p>
        <div class="row"><span class="grow"></span><button disabled={`${haUrl}|${haSecret}` === haSaved} onclick={saveHa}>{t('Save and connect')}</button></div>
      {/if}
    </div>
  </div>

  <div class="stack">
    {#if info?.auth}
      <div class="card stack">
        <div class="row">
          <h2 class="grow">{t('Sign-in')}</h2>
          <button class="flat small" onclick={logout}>{t('Sign out')}</button>
        </div>
        {#if authFixed}
          <p class="muted small">{t('The password is set with SKETCHYARD_PASSWORD (docker-compose.yml) - change it there and restart the container.')}</p>
        {:else}
          <div class="grid3">
            <label class="field">{t('Current password')}<input type="password" bind:value={pwOld} autocomplete="current-password" /></label>
            <label class="field">{t('New password (at least 8 characters)')}<input type="password" bind:value={pwNew} autocomplete="new-password" /></label>
            <label class="field">{t('Repeat password')}<input type="password" bind:value={pwNew2} autocomplete="new-password" /></label>
          </div>
          <div class="row"><span class="grow"></span><button disabled={!pwOld || pwNew.length < 8} onclick={changePassword}>{t('Change password')}</button></div>
          <p class="muted small">{t('Forgotten? Set SKETCHYARD_PASSWORD in docker-compose.yml and restart the container.')}</p>
        {/if}
        <p class="muted small">{t('Without HTTPS use only in the home network; from outside only via a reverse proxy with HTTPS or a VPN.')}</p>
      </div>
    {/if}
    <McpSettings {info} />
    <OwnModules />

    <div class="card stack">
      <h2>{t('Language')}<span class="muted small">Language / Sprache</span></h2>
      <label class="field">{t('Language of the app')}
        <select value={langSel} onchange={(e) => pickLang((e.target as HTMLSelectElement).value as Lang | '')}>
          <option value="">{t('Automatic (Home Assistant / browser)')}</option>
          {#each LANGS as l (l.id)}<option value={l.id}>{l.label}</option>{/each}
        </select>
      </label>
      <p class="muted small">{t('The status entities Sketchyard adds to Home Assistant (online, firmware, restart …) get their names in this language from the next build: {lang}. Entity names you set in your sketch stay unchanged.', { lang: LANGS.find((l) => l.id === devLang)?.label ?? devLang })}</p>
    </div>

    <div class="card stack">
      <h2>{t('Backup')}</h2>
      <p class="muted small">{t('A ZIP file with projects, device definitions, own libraries and settings – e.g. for moving from the PC into Home Assistant. Cores and tools are not included, they are loaded again when needed.')}</p>
      <h3>{t('Export')}</h3>
      <label class="check"><input type="checkbox" bind:checked={bSecrets} /> {t('Include secrets')}</label>
      {#if bSecrets}<div class="notice small">{t('The file then contains all passwords in plain text (WiFi, OTA, MQTT …). Keep it safe, do not pass it on.')}</div>
      {:else}<p class="muted small">{t('Without secrets also without firmware versions – the passwords are built into the firmware. Passwords written directly in project code are still included.')}</p>{/if}
      <label class="field">{t('Firmware versions')}
        <select bind:value={bFirmware} disabled={!bSecrets}>
          <option value="none">{t('none')}</option>
          <option value="flashed">{t('only the last flashed per device')}</option>
          <option value="all">{t('all stored')}</option>
        </select>
      </label>
      <div class="row"><span class="grow"></span><button onclick={download}>{t('Download backup')}</button></div>

      <h3>{t('Import')}</h3>
      {#if !preview}
        <label class="field">{t('Choose a backup file (.zip) – you see first what will be taken over')}
          <input type="file" accept=".zip" onchange={pickBackup} />
        </label>
      {:else}
        <p class="small">{t('Backup from {date}', { date: preview.manifest.created ? new Date(preview.manifest.created).toLocaleString(locale()) : '?' })} (Sketchyard {preview.manifest.app ?? '?'}) · {preview.manifest.secrets ? t('with secrets') : t('without secrets')}</p>
        {#each grouped as g (g.kind)}
          <div class="grp">
            <div class="row">
              <strong class="grow">{kindLabel[g.kind]}</strong>
              <button class="flat small" onclick={() => setAll(g.kind, 'import')}>{t('take new ones')}</button>
              <button class="flat small" onclick={() => setAll(g.kind, 'replace')}>{t('replace all')}</button>
              <button class="flat small" onclick={() => setAll(g.kind, 'skip')}>{t('none')}</button>
            </div>
            {#each g.items as i (i.key)}
              <div class="item row">
                <span class="mono grow">{i.name}{#if i.detail}<span class="muted small"> · {i.detail}</span>{/if}</span>
                <span class="badge {i.status === 'new' ? 'ok' : i.status === 'different' ? 'warn' : ''}">{statusLabel[i.status]}</span>
                <select bind:value={i.choice}>
                  {#if i.status === 'new'}<option value="import">{t('take over')}</option>{/if}
                  {#if i.status !== 'new'}<option value="replace">{t('replace')}</option>{/if}
                  <option value="skip">{t('skip')}</option>
                </select>
              </div>
            {/each}
          </div>
        {/each}
        <div class="row">
          <button class="flat" onclick={() => (preview = null)}>{t('Cancel')}</button><span class="grow"></span>
          <button disabled={importing || !preview.items.some((i) => i.choice !== 'skip')} onclick={doImport}>{#if importing}<span class="spin"></span>{/if}{t('Take over selection')}</button>
        </div>
      {/if}
      {#if importResult}
        <div class="notice info small">{t('Taken over: {list}.', { list: importResult.length ? importResult.join(', ') : t('nothing') })} {t('Cores and tools are loaded automatically by the first build.')}</div>
      {/if}
    </div>

    {#if info}
      <div class="card">
        <h2>{t('About')}</h2>
        <table>
          <tbody>
            <!-- Namensnennung nach AGPL-3.0 §7(b), siehe NOTICE: muss erhalten bleiben, auch in veränderten Fassungen -->
            <tr><td class="muted">Sketchyard</td><td><b>{ATTRIBUTION}</b> – <a href={MAKER_URL} target="_blank" rel="noreferrer">mt-automation.at</a><div class="muted small">{COPYRIGHT}</div></td></tr>
            <tr><td class="muted">Version</td><td>{info.version}</td></tr>
            <tr><td class="muted">{t('License')}</td><td>{t('App AGPL-3.0 with an attribution term (NOTICE), device library MIT (your firmware stays yours)')} – <a href={sourceUrl(info.version)} target="_blank" rel="noreferrer">{t('Source code')}</a></td></tr>
            <tr><td class="muted">{t('Data folder')}</td><td class="mono">{info.data}</td></tr>
            <tr><td class="muted">Port</td><td>{info.port}</td></tr>
            <tr><td class="muted">Build</td><td>{t('arduino-cli (GPL-3.0, separate program)')} – <a href="https://github.com/arduino/arduino-cli" target="_blank" rel="noreferrer">{t('Source code')}</a></td></tr>
          </tbody>
        </table>
        <p class="muted small">Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not affiliated with Arduino.</p>
      </div>
    {/if}
  </div>
</div>

<style>
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }
  .grid3 {
    display: grid;
    grid-template-columns: 2fr 1fr 1fr;
    gap: 12px;
  }
  .grid2 {
    display: grid;
    grid-template-columns: 2fr 1fr;
    gap: 12px;
  }
  .card.missing {
    border: 2px solid var(--err);
  }
  input.bad {
    border-color: var(--err);
  }
  .secrets td {
    vertical-align: middle;
  }
  .val {
    overflow-wrap: anywhere;
  }
  .acts {
    text-align: right;
    white-space: nowrap;
    width: 1%;
  }
  .check {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .grp {
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 6px 10px;
  }
  .item {
    padding: 3px 0;
    border-top: 1px solid var(--divider);
    flex-wrap: nowrap;
  }
  @media (max-width: 1100px) {
    .cols,
    .grid2,
    .grid3 {
      grid-template-columns: 1fr;
    }
  }
</style>
