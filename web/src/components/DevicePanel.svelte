<script module lang="ts">
  import type { DeviceSummary, LibSpec } from '../lib/types';
  export type Define = { key: string; type: 'text' | 'number' | 'bool' | 'secret'; value?: string | number | boolean; secret?: string };
  export type Detail = DeviceSummary & {
    yaml: string;
    libraries: LibSpec[];
    options: Record<string, string>;
    otaRaw: { host: string; port: number | null; method: string; passwordSecret: string | null; passwordPlain: boolean };
    defines: Define[];
  };
  export interface Fw {
    id: string;
    version?: string;
    core: string;
    fqbn: string;
    flashBytes?: number;
    flashMax?: number;
    ramBytes?: number;
    files: string[];
    flashed?: boolean;
    problems: string[];
  }
  export type Tab = 'def' | 'params' | 'blocks' | 'libs' | 'fw';
</script>

<script lang="ts">
  import { get, post, put, patch, del, enc, fmtBytes, fwDate } from '../lib/api';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { confirmBox, confirmProtected } from '../lib/dialog.svelte';
  import { flashOta, flashUsb } from '../lib/actions';
  import { go } from '../lib/router.svelte';
  import CodeBox from './CodeBox.svelte';
  import BoardPicker from './BoardPicker.svelte';
  import { specLabel, type BoardValue } from '../lib/types';

  let {
    dev,
    fws,
    busyFlash,
    onchanged,
    onjob,
    tab = $bindable(),
  }: { dev: Detail; fws: Fw[]; busyFlash: boolean; onchanged: () => Promise<void> | void; onjob: (id: string) => void; tab?: Tab } = $props();

  if (!tab) tab = (localStorage.getItem('sketchyard.panel.tab') as Tab) ?? 'def';
  $effect(() => {
    if (tab) localStorage.setItem('sketchyard.panel.tab', tab);
  });
  const name = $derived(dev.name);
  let secretNames = $state<string[]>([]);
  async function loadSecretNames() {
    secretNames = (await tryDo(() => get<string[]>('api/secrets/names'))) ?? [];
  }
  void loadSecretNames();

  // ---------- Definition: Formular oder YAML ----------
  let defMode = $state<'form' | 'yaml'>((localStorage.getItem('sketchyard.panel.defmode') as 'form' | 'yaml') ?? 'form');
  $effect(() => localStorage.setItem('sketchyard.panel.defmode', defMode));
  let yaml = $state('');
  let yamlBase = $state('');
  const yamlDirty = $derived(yaml !== yamlBase);
  let host = $state('');
  let port = $state('');
  let method = $state('');
  let pwChoice = $state(''); // '' = kein Passwort, '__new' = neues eingeben, sonst Secret-Name
  let pwNew = $state('');
  let showPwNew = $state(false);
  let formBase = $state('');
  const formKey = $derived(`${host}|${port}|${method}|${pwChoice}|${pwNew}`);
  const formDirty = $derived(formKey !== formBase);
  let showBoard = $state(false);
  let board = $state<BoardValue>({ core: '', fqbn: '', options: {} });

  // Bei neuen Daten vom Server: Formular/YAML übernehmen, ungespeicherte Änderungen behalten
  let lastYaml = '';
  $effect(() => {
    if (dev.yaml === lastYaml) return;
    lastYaml = dev.yaml;
    if (!yamlDirty) yaml = yamlBase = dev.yaml;
    else yamlBase = dev.yaml;
    if (!formDirty || !formBase) {
      host = dev.otaRaw.host;
      port = dev.otaRaw.port ? String(dev.otaRaw.port) : '';
      method = dev.otaRaw.method;
      pwChoice = dev.otaRaw.passwordSecret ?? '';
      pwNew = '';
      formBase = `${host}|${port}|${method}|${pwChoice}|${pwNew}`;
    }
    if (!paramsDirty) resetParams();
  });

  async function saveForm() {
    const body: Record<string, unknown> = { host, port: port ? Number(port) : null, method };
    if (pwChoice === '__new') {
      if (!pwNew) return toast('Neues Passwort eingeben', true);
      body.password = pwNew;
    } else body.passwordSecret = pwChoice;
    if (await tryDo(() => patch(`api/devices/${enc(name)}/ota`, body), 'Gespeichert')) {
      formBase = '';
      await loadSecretNames();
      await onchanged();
    }
  }
  async function saveYaml() {
    if (await tryDo(() => put(`api/devices/${enc(name)}`, { yaml }), 'Gespeichert')) {
      yamlBase = yaml;
      await onchanged();
    }
  }
  function openBoard() {
    if (!showBoard && dev.core && dev.board) {
      const [pk, arch] = dev.core.split('@')[0].split(':');
      board = { core: dev.core, fqbn: `${pk}:${arch}:${dev.board}`, options: { ...dev.options } };
    }
    showBoard = !showBoard;
  }
  async function saveBoard() {
    if (await tryDo(() => patch(`api/devices/${enc(name)}/board`, board), 'Board geändert')) {
      showBoard = false;
      await onchanged();
    }
  }
  async function setProtected(on: boolean) {
    let confirm: string | undefined;
    if (!on) {
      const n = await confirmProtected(name, 'Schutz aufheben');
      if (n === null) return;
      confirm = n;
    }
    if (await tryDo(() => patch(`api/devices/${enc(name)}/protected`, { protected: on, confirm }), on ? 'Gerät ist jetzt geschützt' : 'Schutz aufgehoben')) await onchanged();
  }
  async function remove() {
    let confirm: string | undefined;
    if (dev.protected) {
      const n = await confirmProtected(name, 'Gerät löschen');
      if (n === null) return;
      confirm = n;
    } else if (!(await confirmBox('Gerät löschen', `„${name}“ löschen? Projekt-Code und Firmware-Stände bleiben erhalten.`, 'Löschen', true))) return;
    if (await tryDo(() => del(`api/devices/${enc(name)}`, { confirm }), 'Gerät gelöscht')) go('/');
  }

  // ---------- Parameter (defines) ----------
  let params = $state<Define[]>([]);
  let paramsBase = $state('[]');
  const paramsDirty = $derived(JSON.stringify(params) !== paramsBase);
  function resetParams() {
    params = dev.defines.map((d) => ({ ...d }));
    paramsBase = JSON.stringify(params);
  }
  function addParam() {
    params.push({ key: '', type: 'text', value: '' });
  }
  async function saveParams() {
    const list = params
      .filter((p) => p.key.trim())
      .map((p) => {
        const key = p.key.trim();
        if (p.type === 'secret') return { key, secret: p.secret ?? '' };
        if (p.type === 'number') return { key, value: Number(p.value) };
        if (p.type === 'bool') return { key, value: p.value === true || p.value === 'true' };
        return { key, value: String(p.value ?? '') };
      });
    for (const p of list) if ('value' in p && typeof p.value === 'number' && !Number.isFinite(p.value)) return toast(`${p.key}: keine Zahl`, true);
    if (await tryDo(() => put(`api/devices/${enc(name)}/defines`, { defines: list }), 'Parameter gespeichert')) {
      paramsBase = '';
      await onchanged();
      resetParams();
    }
  }

  // ---------- Bausteine (Platzhalter, Struktur für Meilenstein 4) ----------
  const BLOCKS = [
    { id: 'network', label: 'Netzwerk', text: 'WLAN oder Ethernet (W5500, ENC28J60) mit Zugangsdaten aus secrets.yaml', ms: 4 },
    { id: 'ota', label: 'OTA + Safe-Mode', text: 'Flashen übers Netz, OTA-Fenster nach dem Start, Safe-Mode nach 3 Fehlstarts, Watchdog', ms: 4 },
    { id: 'status', label: 'Status', text: 'Online, laufende Version, Uptime, Reset-Grund, IP → Sketchyard und Home Assistant', ms: 4 },
    { id: 'logs', label: 'Logs', text: 'node.log(…) → Serial und MQTT → Live-Log hier in der App', ms: 4 },
    { id: 'ha', label: 'Home Assistant', text: 'Entitäten per MQTT-Discovery (Sensor, Schalter, Zahl, Auswahl, Licht, Cover …)', ms: 5 },
  ];

  // ---------- Bibliotheken ----------
  interface RegLib {
    name: string;
    latest: string;
    versions: string[];
    sentence?: string;
    dependencies?: { name: string }[];
  }
  interface OwnLib {
    kind: string;
    id: string;
    name: string;
    sentence?: string;
    spec: LibSpec;
  }
  let q = $state('');
  let results = $state<RegLib[] | null>(null);
  let searching = $state(false);
  let pickVer = $state<Record<string, string>>({});
  let own = $state<OwnLib[] | null>(null);
  $effect(() => {
    if (tab === 'libs' && own === null) void get<OwnLib[]>('api/libraries/own').then((r) => (own = r));
  });
  async function search() {
    searching = true;
    results = (await tryDo(() => get<RegLib[]>(`api/libraries/search?q=${enc(q)}`))) ?? [];
    searching = false;
  }
  async function addLib(spec: LibSpec) {
    const r = await tryDo(() => post<{ added: string[] }>(`api/devices/${enc(name)}/libraries`, { spec }));
    if (r) {
      toast(`Eingetragen: ${r.added.join(', ')}`);
      await onchanged();
    }
  }
  async function removeLib(i: number) {
    if (await tryDo(() => del(`api/devices/${enc(name)}/libraries/${i}`))) await onchanged();
  }

  // ---------- Firmware + USB ----------
  interface SerialPort {
    address: string;
    label: string;
    board?: string;
    chip?: string;
  }
  let ports = $state<SerialPort[] | null>(null);
  let usbPort = $state('');
  async function loadPorts() {
    ports = null;
    ports = (await tryDo(() => get<SerialPort[]>('api/serial-ports'))) ?? [];
    const last = localStorage.getItem(`sketchyard.usb.${name}`) ?? '';
    if (!ports.some((p) => p.address === usbPort)) usbPort = ports.some((p) => p.address === last) ? last : '';
  }
  let usbOpen = $state(false);
  async function ota(f?: Fw) {
    const j = await flashOta(dev, f);
    if (j) onjob(j);
  }
  async function usb(f?: Fw) {
    const j = await flashUsb(dev, usbPort, f);
    if (j) onjob(j);
  }
</script>

<div class="panel">
  <div class="tabs small-tabs" role="tablist">
    <button class:active={tab === 'def'} onclick={() => (tab = 'def')}>Definition{yamlDirty || formDirty ? ' •' : ''}</button>
    <button class:active={tab === 'params'} onclick={() => (tab = 'params')}>Parameter{paramsDirty ? ' •' : ''}</button>
    <button class:active={tab === 'blocks'} onclick={() => (tab = 'blocks')}>Bausteine</button>
    <button class:active={tab === 'libs'} onclick={() => (tab = 'libs')}>Bibliotheken{dev.libraries.length ? ` (${dev.libraries.length})` : ''}</button>
    <button class:active={tab === 'fw'} onclick={() => (tab = 'fw')}>Firmware</button>
  </div>

  <div class="body">
    {#if tab === 'def'}
      <div class="row">
        <div class="seg">
          <button class:on={defMode === 'form'} onclick={() => (defMode = 'form')}>Formular</button>
          <button class:on={defMode === 'yaml'} onclick={() => (defMode = 'yaml')}>YAML</button>
        </div>
        <span class="grow"></span>
        {#if defMode === 'yaml'}
          <button class="flat small" disabled={!yamlDirty} onclick={() => (yaml = yamlBase)}>Verwerfen</button>
          <button class="small" disabled={!yamlDirty} onclick={saveYaml}>Speichern</button>
        {/if}
      </div>
      {#if dev.error}<div class="notice err small">{dev.error}</div>{/if}

      {#if defMode === 'yaml' || dev.error}
        <p class="muted small">Gleiche Daten wie im Formular. Passwörter mit <code>!secret name</code>, <code>defines:</code> landen in <code>sketchyard_config.h</code>.</p>
        <CodeBox bind:value={yaml} language="yaml" height="420px" onsave={saveYaml} />
      {:else}
        <section>
          <h3>Schutz</h3>
          <label class="switch">
            <input type="checkbox" checked={dev.protected} onchange={(e) => setProtected((e.target as HTMLInputElement).checked)} />
            <span><strong>Geschützt</strong> – für Geräte, die etwas bewegen oder heizen (Rollläden, Dach, Heizung).</span>
          </label>
          <p class="muted small">Flashen (OTA, USB, Zurückrollen) nur nach Eintippen des Gerätenamens. Home Assistant zeigt die Version, bietet aber kein „Installieren“; die KI-Schnittstelle darf nicht flashen.</p>
        </section>

        <section>
          <h3>Board</h3>
          <div class="kv">
            <span class="muted">Board</span><span class="mono">{dev.fqbn}</span>
            <span class="muted">Core</span><span class="mono">{dev.core}</span>
            <span class="muted">Projekt</span><span><a href="#/editor/{enc(dev.project ?? '')}">{dev.project}</a></span>
          </div>
          <div class="row"><span class="grow"></span><button class="flat small" onclick={openBoard}>{showBoard ? 'Schließen' : 'Board ändern …'}</button></div>
          {#if showBoard}
            <div class="stack">
              <BoardPicker bind:value={board} />
              <div class="row"><span class="grow"></span><button class="small" disabled={!board.fqbn} onclick={saveBoard}>Übernehmen</button></div>
            </div>
          {/if}
        </section>

        <section>
          <h3>OTA</h3>
          {#if !dev.ota}<div class="notice small">Für dieses Board gibt es kein OTA – Flashen nur per USB (Reiter Firmware).</div>{/if}
          <label class="field">Adresse (IP oder name.local)<input bind:value={host} placeholder="z. B. 192.168.1.50 oder geraet.local" /></label>
          <div class="two">
            <label class="field">Port<input bind:value={port} inputmode="numeric" placeholder={`Standard ${dev.port ?? ''}`} /></label>
            <label class="field">Verfahren
              <select bind:value={method}>
                <option value="">automatisch ({dev.method})</option>
                <option value="espota">ArduinoOTA (ESP, Pico)</option>
                <option value="http">ArduinoOTA JAndrassy (HTTP)</option>
                <option value="none">kein OTA</option>
              </select>
            </label>
          </div>
          <label class="field">Passwort
            <select bind:value={pwChoice}>
              <option value="">kein Passwort</option>
              {#each secretNames as s (s)}<option value={s}>aus secrets.yaml: {s}</option>{/each}
              <option value="__new">neues Passwort eingeben …</option>
            </select>
          </label>
          {#if pwChoice === '__new'}
            <div class="row">
              {#if showPwNew}<input class="grow" bind:value={pwNew} autocomplete="off" />{:else}<input class="grow" type="password" bind:value={pwNew} autocomplete="new-password" />{/if}
              <button class="flat small" onclick={() => (showPwNew = !showPwNew)}>{showPwNew ? 'verbergen' : 'zeigen'}</button>
            </div>
            <p class="muted small">Wird in <code>secrets.yaml</code> als <code>{name.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase()}_ota</code> gespeichert.</p>
          {/if}
          {#if dev.otaRaw.passwordPlain}<div class="notice small">Das Passwort steht im Klartext in der Definition – bitte als Secret speichern.</div>{/if}
          <p class="muted small">Der Sketch bekommt Passwort und Port automatisch als <code>SKETCHYARD_OTA_PASSWORD</code> / <code>SKETCHYARD_OTA_PORT</code>.</p>
          <div class="row"><span class="grow"></span><button class="flat small" disabled={!formDirty} onclick={() => (formBase = '', lastYaml = '')}>Verwerfen</button><button class="small" disabled={!formDirty} onclick={saveForm}>Speichern</button></div>
        </section>

        <section>
          <div class="row"><span class="grow"></span><button class="danger small" onclick={remove}>Gerät löschen</button></div>
        </section>
      {/if}
    {:else if tab === 'params'}
      <p class="muted small">Werte für dieses Gerät, im Code als <code>#define</code> (aus <code>sketchyard_config.h</code>). Gleicher Code, andere Werte je Gerät.</p>
      <table class="params">
        <thead><tr><th>Name</th><th>Art</th><th>Wert</th><th></th></tr></thead>
        <tbody>
          {#each params as p, i (i)}
            <tr>
              <td><input class="mono" bind:value={p.key} placeholder="NAME" /></td>
              <td>
                <select bind:value={p.type}>
                  <option value="text">Text</option>
                  <option value="number">Zahl</option>
                  <option value="bool">Ja/Nein</option>
                  <option value="secret">Secret</option>
                </select>
              </td>
              <td>
                {#if p.type === 'secret'}
                  <select bind:value={p.secret}>
                    <option value={undefined} disabled>– wählen –</option>
                    {#each secretNames as s (s)}<option value={s}>{s}</option>{/each}
                  </select>
                {:else if p.type === 'bool'}
                  <select bind:value={p.value}><option value={true}>ja (1)</option><option value={false}>nein (0)</option></select>
                {:else}
                  <input bind:value={p.value} inputmode={p.type === 'number' ? 'decimal' : 'text'} />
                {/if}
              </td>
              <td><button class="x" title="Entfernen" onclick={() => params.splice(i, 1)}>×</button></td>
            </tr>
          {/each}
        </tbody>
      </table>
      <div class="row">
        <button class="flat small" onclick={addParam}>+ Parameter</button>
        <span class="grow"></span>
        <button class="flat small" disabled={!paramsDirty} onclick={resetParams}>Verwerfen</button>
        <button class="small" disabled={!paramsDirty} onclick={saveParams}>Speichern</button>
      </div>
      <p class="muted small">Secrets verwaltest du unter <a href="#/settings">Einstellungen</a>; hier wird nur der Name gewählt.</p>
    {:else if tab === 'blocks'}
      <div class="notice info small">Bausteine kommen mit Meilenstein 4: fertige Funktionen per Haken statt eigenem Code – wie bei ESPHome, der eigene Code bleibt freies C++.</div>
      {#each BLOCKS as b (b.id)}
        <label class="block">
          <input type="checkbox" disabled />
          <span class="grow"><strong>{b.label}</strong><span class="muted small"> · {b.text}</span></span>
          <span class="badge">Meilenstein {b.ms}</span>
        </label>
      {/each}
    {:else if tab === 'libs'}
      <h3>Verwendet (feste Versionen)</h3>
      {#if !dev.libraries.length}<p class="muted small">Keine. Bibliotheken des Cores (WiFi, Ethernet …) sind automatisch dabei.</p>{/if}
      {#each dev.libraries as l, i (i)}
        <div class="row lib"><span class="mono grow">{specLabel(l)}</span><button class="danger small" onclick={() => removeLib(i)}>Entfernen</button></div>
      {/each}
      <h3>Aus der Arduino-Registry</h3>
      <form class="row" onsubmit={(e) => (e.preventDefault(), search())}>
        <input class="grow" bind:value={q} placeholder="z. B. PubSubClient" />
        <button class="small" disabled={searching}>{#if searching}<span class="spin"></span>{/if}Suchen</button>
      </form>
      {#if results}
        {#if !results.length}<p class="muted small">Nichts gefunden.</p>{/if}
        {#each results as r (r.name)}
          <div class="lib reg">
            <div class="row">
              <strong class="grow">{r.name}</strong>
              <select bind:value={pickVer[r.name]}>
                {#each r.versions as v, i (v)}<option value={v} selected={i === 0}>{v}</option>{/each}
              </select>
              <button class="small" onclick={() => addLib(`${r.name}@${pickVer[r.name] ?? r.latest}`)}>+</button>
            </div>
            <div class="muted small">{r.sentence ?? ''}{r.dependencies?.length ? ` · braucht: ${r.dependencies.map((d) => d.name).join(', ')}` : ''}</div>
          </div>
        {/each}
      {/if}
      <h3>Eigene Bibliotheken</h3>
      <p class="muted small">Ordner, ZIP oder Git unter <a href="#/libraries">Bibliotheken</a> hinzufügen.</p>
      {#each own ?? [] as o (o.kind + o.id)}
        <div class="row lib"><span class="badge">{o.kind}</span><span class="mono grow">{o.id}</span><button class="small" onclick={() => addLib(o.spec)}>+</button></div>
      {/each}
    {:else if tab === 'fw'}
      <h3>Firmware-Stände <span class="muted small">(die letzten 5, der geflashte immer)</span></h3>
      {#if !fws.length}<p class="muted small">Noch keine – „Bauen“ erzeugt die erste.</p>{/if}
      {#each fws as f (f.id)}
        <div class="fw" class:cur={f.flashed}>
          <div class="row">
            <strong>{fwDate(f.id)}</strong>
            {#if f.version}<span class="mono">v{f.version}</span>{/if}
            {#if f.flashed}<span class="badge ok">läuft (zuletzt geflasht)</span>{/if}
            <span class="grow"></span>
            {#if dev.ota}
              {#if f.problems.length}<span class="badge warn" title={f.problems.join('\n')}>nicht per OTA</span>
              {:else}<button class="small flat" onclick={() => ota(f)} disabled={!dev.host || busyFlash} title={f.flashed ? '' : 'Diesen Stand flashen (auch Zurückrollen)'}>OTA</button>{/if}
            {/if}
            {#if usbOpen}<button class="small flat" onclick={() => usb(f)} disabled={!usbPort || busyFlash}>USB</button>{/if}
          </div>
          <div class="muted small">
            {fmtBytes(f.flashBytes)}{f.flashMax ? ` (${Math.round((100 * (f.flashBytes ?? 0)) / f.flashMax)} %)` : ''} · RAM {fmtBytes(f.ramBytes)} · Core {f.core.split('@')[1]} ·
            {#each f.files.filter((x) => !x.endsWith('.elf')) as file (file)}<a href="api/devices/{enc(name)}/firmware/{f.id}/{file}" download>{file.replace('firmware', '')}</a>{' '}{/each}
          </div>
        </div>
      {/each}

      <h3>Per USB flashen</h3>
      {#if !usbOpen}
        <p class="muted small">Für die Erstinstallation oder Boards ohne OTA: Board per USB an den Rechner, auf dem Sketchyard läuft.</p>
        <button class="small flat" onclick={() => ((usbOpen = true), loadPorts())}>Schnittstellen suchen …</button>
      {:else}
        {#if ports === null}<p class="muted small"><span class="spin"></span> Suche …</p>
        {:else if !ports.length}<p class="muted small">Keine serielle Schnittstelle gefunden. Datenkabel und Treiber prüfen.</p>
        {:else}
          <select bind:value={usbPort} style="width:100%">
            <option value="" disabled>– Schnittstelle wählen –</option>
            {#each ports as p (p.address)}<option value={p.address}>{p.label} – {p.board ?? p.chip ?? 'ohne USB-Kennung'}</option>{/each}
          </select>
        {/if}
        <div class="row">
          <button class="flat small" onclick={loadPorts}>Neu suchen</button><span class="grow"></span>
          <button class="small" disabled={!usbPort || !fws.length || busyFlash} onclick={() => usb()}>Neueste per USB flashen</button>
        </div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .small-tabs {
    margin: 0;
    flex-wrap: nowrap;
    overflow-x: auto;
    padding: 0 2px;
    scrollbar-width: thin;
  }
  .small-tabs button {
    background: none;
    color: var(--text2);
    border-radius: 0;
    border-bottom: 2px solid transparent;
    padding: 9px 8px;
    font-size: 12.5px;
    flex: none;
  }
  .small-tabs button.active {
    color: var(--primary);
    border-color: var(--primary);
  }
  .small-tabs button:hover:not(:disabled) {
    background: var(--hover);
  }
  .body {
    flex: 1;
    overflow: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--divider);
  }
  section:last-child {
    border: none;
  }
  h3 {
    margin: 6px 0 0;
  }
  .kv {
    display: grid;
    grid-template-columns: 64px 1fr;
    gap: 4px 8px;
    overflow-wrap: anywhere;
  }
  .two {
    display: grid;
    grid-template-columns: 1fr 1.4fr;
    gap: 8px;
  }
  .seg {
    display: inline-flex;
    border: 1px solid var(--divider);
    border-radius: 7px;
    overflow: hidden;
  }
  .seg button {
    background: none;
    color: var(--text2);
    border-radius: 0;
    padding: 3px 10px;
    font-size: 12px;
  }
  .seg button.on {
    background: color-mix(in srgb, var(--primary) 14%, transparent);
    color: var(--primary);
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
  .params td {
    padding: 3px 4px;
  }
  .params td:nth-child(2) {
    width: 96px;
  }
  .params td:nth-child(4) {
    width: 1%;
  }
  .params input,
  .params select {
    width: 100%;
    min-width: 0;
  }
  .x {
    background: none;
    color: var(--text2);
    padding: 2px 6px;
  }
  .block {
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 8px;
    border: 1px solid var(--divider);
    border-radius: 8px;
    opacity: 0.8;
  }
  .lib {
    padding: 2px 0;
  }
  .reg {
    border-bottom: 1px solid var(--divider);
    padding: 6px 0;
  }
  .fw {
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 8px 10px;
  }
  .fw.cur {
    border-color: color-mix(in srgb, var(--ok) 50%, transparent);
  }
</style>
