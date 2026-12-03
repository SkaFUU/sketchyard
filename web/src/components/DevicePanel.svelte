<script module lang="ts">
  import type { DeviceSummary, LibSpec } from '../lib/types';
  export type Define = { key: string; type: 'text' | 'number' | 'bool' | 'secret'; value?: string | number | boolean; secret?: string };
  export type Detail = DeviceSummary & {
    yaml: string;
    libraries: LibSpec[];
    options: Record<string, string>;
    otaRaw: { host: string; port: number | null; method: string; passwordSecret: string | null; passwordPlain: boolean };
    defines: Define[];
    blocksRaw: BlocksRaw | null;
    blocksSupported: boolean;
    libBundled: string;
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
  export type Tab = 'def' | 'params' | 'io' | 'blocks' | 'libs' | 'fw';
  export interface BlocksRaw {
    version?: string;
    network?: { type: 'wifi' | 'ethernet'; chip?: string; cs?: number; ssid?: string; password?: string; restart_s?: number; tx_power?: number; improv?: boolean; hotspot?: { after_min?: number; password?: string } };
    ota?: boolean | { window_s?: number; watchdog_s?: number; safe_boots?: number };
    status?: boolean;
    logs?: boolean | { level?: string };
    ha?: boolean | { device_id?: string; prefix?: string };
    time?: boolean | { tz?: string; ntp?: string[]; lat?: number; lon?: number; ha?: boolean };
  }
</script>

<script lang="ts">
  import { get, post, put, patch, del, enc, fmtBytes, fwDate } from '../lib/api';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { confirmBox, confirmProtected } from '../lib/dialog.svelte';
  import { flashOta, flashUsb } from '../lib/actions';
  import { go } from '../lib/router.svelte';
  import CodeBox from './CodeBox.svelte';
  import BoardPicker from './BoardPicker.svelte';
  import UsbFlash from './UsbFlash.svelte';
  import IoTable from './IoTable.svelte';
  import { ioText } from '../lib/texts';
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
    if (!blocksDirty) resetBlocks();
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
  // Lesbarer Boardname + Optionen mit Beschriftung (aus den Board-Daten des Cores; sonst roh)
  interface BoardInfo {
    id: string;
    name: string;
    menus: { id: string; label: string; options: { id: string; label: string }[] }[];
  }
  let boardInfo = $state<BoardInfo | null>(null);
  let showOpts = $state(false);
  let boardInfoFor = '';
  $effect(() => {
    const key = `${dev.core}|${dev.board}`;
    if (!dev.core || !dev.board || key === boardInfoFor) return;
    boardInfoFor = key;
    boardInfo = null;
    get<{ ready: boolean; boards?: BoardInfo[] }>(`api/cores/${enc(dev.core)}/boards`)
      .then((r) => (boardInfo = r.boards?.find((b) => b.id === dev.board) ?? null))
      .catch(() => {});
  });
  const optList = $derived(
    Object.entries(dev.options ?? {}).map(([k, v]) => {
      const m = boardInfo?.menus.find((x) => x.id === k);
      return { label: m?.label ?? k, value: m?.options.find((o) => o.id === v)?.label ?? v };
    }),
  );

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

  // ---------- Bausteine (Geräte-Bibliothek Sketchyard) ----------
  interface BlockForm {
    enabled: boolean;
    version: string;
    net: boolean;
    netType: 'wifi' | 'ethernet';
    chip: string;
    cs: number;
    ssid: string;
    wpw: string;
    netRestart: number;
    txPower: string;
    improv: boolean;
    ap: boolean;
    apAfter: number;
    apPw: string;
    ota: boolean;
    window: number;
    wdt: number;
    boots: number;
    status: boolean;
    logs: boolean;
    level: string;
    ha: boolean;
    haDevice: string;
    haPrefix: string;
    time: boolean;
    tz: string;
    ntp: string;
    lat: string;
    lon: string;
    timeHa: boolean;
  }
  let bf = $state<BlockForm>(emptyBlocks());
  // Baustein time: Zeitzonen und Standort-Vorschlag aus HA (einmal laden, wenn der Abschnitt aufgeht)
  let timeInfo = $state<{ tz: string; zones: string[]; ha: { lat: number; lon: number; tz?: string } | null } | null>(null);
  $effect(() => {
    if (bf.time && !timeInfo) void get<NonNullable<typeof timeInfo>>('api/time-info').then((i) => (timeInfo = i));
  });
  let blocksBase = $state('');
  const blocksDirty = $derived(blocksBase !== '' && JSON.stringify(bf) !== blocksBase);
  function emptyBlocks(): BlockForm {
    return { enabled: false, version: '', net: true, netType: 'wifi', chip: 'w5500', cs: 17, ssid: '', wpw: '', netRestart: 60, txPower: '', improv: true, ap: false, apAfter: 3, apPw: '', ota: true, window: 30, wdt: 8, boots: 3, status: true, logs: true, level: 'info', ha: false, haDevice: '', haPrefix: '', time: false, tz: '', ntp: '', lat: '', lon: '', timeHa: true };
  }
  function resetBlocks() {
    const b = dev.blocksRaw;
    const f = emptyBlocks();
    if (b) {
      const o = typeof b.ota === 'object' ? b.ota : {};
      const l = typeof b.logs === 'object' ? b.logs : {};
      const h = typeof b.ha === 'object' ? b.ha : {};
      const t = typeof b.time === 'object' ? b.time : {};
      Object.assign(f, {
        time: !!b.time,
        tz: t.tz ?? '',
        ntp: (t.ntp ?? []).join(', '),
        lat: t.lat != null ? String(t.lat) : '',
        lon: t.lon != null ? String(t.lon) : '',
        timeHa: t.ha !== false,
        enabled: true,
        version: b.version ?? dev.libBundled,
        net: !!b.network,
        netType: b.network?.type ?? 'wifi',
        chip: b.network?.chip ?? 'w5500',
        cs: b.network?.cs ?? 17,
        ssid: b.network?.ssid ?? '',
        wpw: b.network?.password ?? '',
        netRestart: b.network?.restart_s ?? 60,
        txPower: b.network?.tx_power != null ? String(b.network.tx_power) : '',
        improv: !!b.network?.improv,
        ap: !!b.network?.hotspot,
        apAfter: b.network?.hotspot?.after_min ?? 3,
        apPw: b.network?.hotspot?.password ?? '',
        ota: !!b.ota,
        window: o.window_s ?? 30,
        wdt: o.watchdog_s ?? 8,
        boots: o.safe_boots ?? 3,
        status: !!b.status,
        logs: !!b.logs,
        level: l.level ?? 'info',
        ha: !!b.ha,
        haDevice: h.device_id ?? '',
        haPrefix: h.prefix ?? '',
      });
    }
    bf = f;
    blocksBase = JSON.stringify(f);
  }
  async function saveBlocks(enable = bf.enabled) {
    const f = bf;
    const body = !enable
      ? { enabled: false }
      : !blocksBase || !JSON.parse(blocksBase).enabled
        ? { enabled: true } // erstmals: Vorschlag fürs Board
        : {
            enabled: true,
            version: f.version,
            network: f.net
              ? f.netType === 'wifi'
                ? { type: 'wifi', ssid: f.ssid ? { secret: f.ssid } : null, password: f.wpw ? { secret: f.wpw } : null, restart_s: f.netRestart, tx_power: f.txPower ? Number(f.txPower) : null, improv: f.improv, hotspot: f.ap ? { after_min: Number(f.apAfter), password: f.apPw ? { secret: f.apPw } : null } : null }
                : { type: 'ethernet', chip: f.chip, cs: Number(f.cs), restart_s: f.netRestart }
              : null,
            ota: f.ota ? (f.window !== 30 || f.wdt !== 8 || f.boots !== 3 ? { window_s: Number(f.window), watchdog_s: Number(f.wdt), safe_boots: Number(f.boots) } : true) : false,
            status: f.status,
            logs: f.logs ? (f.level !== 'info' ? { level: f.level } : true) : false,
            ha: f.ha ? (f.haDevice.trim() || f.haPrefix.trim() ? { ...(f.haDevice.trim() ? { device_id: f.haDevice.trim() } : {}), ...(f.haPrefix.trim() ? { prefix: f.haPrefix.trim() } : {}) } : true) : false,
            time: f.time
              ? {
                  ...(f.tz ? { tz: f.tz } : {}),
                  ntp: f.ntp.split(/[,\s]+/).filter(Boolean),
                  lat: f.lat.trim() ? Number(f.lat.replace(',', '.')) : null,
                  lon: f.lon.trim() ? Number(f.lon.replace(',', '.')) : null,
                  ...(f.timeHa ? {} : { ha: false }),
                }
              : null,
          };
    if (await tryDo(() => put(`api/devices/${enc(name)}/blocks`, body), enable ? 'Bausteine gespeichert' : 'Bausteine abgewählt')) {
      blocksBase = '';
      await onchanged();
      resetBlocks();
    }
  }
  async function toggleBlocks(on: boolean) {
    if (!on && !(await confirmBox('Bausteine abwählen', 'Die Gerätedefinition verliert den Block „sketchyard:“. Der Sketch muss dann ohne Sketchyard.h auskommen (Netzwerk/OTA selbst).', 'Abwählen', true))) {
      bf.enabled = true;
      return;
    }
    await saveBlocks(on);
  }
  const libOutdated = $derived(!!dev.blocksRaw && (dev.blocksRaw.version ?? dev.libBundled) !== dev.libBundled);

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
  // Flash-Weg: im Browser (Board am eigenen Rechner) oder am Server-Rechner (nur PC-Instanz)
  let usbWay = $state<'browser' | 'server'>((localStorage.getItem('sketchyard.usbway') as 'browser' | 'server') ?? 'browser');
  $effect(() => localStorage.setItem('sketchyard.usbway', usbWay));
  let usbFwId = $state<string | undefined>();
  let serverLocal = $state(false);
  let serverHost = $state('');
  void get<{ ha: boolean; platform: string }>('api/info').then((i) => {
    serverLocal = !i.ha;
    serverHost = i.platform === 'win32' ? 'Windows-PC' : i.platform;
  });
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
    <button class:active={tab === 'io'} onclick={() => (tab = 'io')}>{ioText.tab}</button>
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
            <span class="muted">Board</span><span title={dev.fqbn}>{boardInfo?.name ?? dev.board}</span>
            <span class="muted">Core</span><span class="mono">{dev.core}</span>
            <span class="muted">Projekt</span><span><a href="#/editor/{enc(dev.project ?? '')}">{dev.project}</a></span>
          </div>
          {#if optList.length}
            <button class="link small" onclick={() => (showOpts = !showOpts)}>{showOpts ? '▾' : '▸'} Optionen ({optList.length})</button>
            {#if showOpts}
              <div class="kv opts">
                {#each optList as o (o.label)}<span class="muted">{o.label}</span><span>{o.value}</span>{/each}
                <span class="muted">FQBN</span><span class="mono small">{dev.fqbn}</span>
              </div>
            {/if}
          {/if}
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
    {:else if tab === 'io'}
      <IoTable device={name} {onchanged} />
    {:else if tab === 'blocks'}
      {#if !dev.blocksSupported}
        <div class="notice small">Bausteine gibt es für RP2040/RP2350 (arduino-pico), ESP32 und ESP8266. Dieses Board nutzt eigenen Code für Netzwerk und OTA.</div>
      {:else}
        <label class="switch">
          <input type="checkbox" checked={bf.enabled} onchange={(e) => toggleBlocks((e.target as HTMLInputElement).checked)} />
          <span><strong>Geräte-Bibliothek Sketchyard verwenden</strong> – fertige Funktionen per Haken, der eigene Code bleibt freies C++.</span>
        </label>
        {#if !bf.enabled}
          <p class="muted small">Im Sketch dann nur:</p>
          <pre class="snip">#include "sketchyard_config.h"
#include &lt;Sketchyard.h&gt;
Sketchyard node;
void setup() &#123; node.begin(); /* … */ &#125;
void loop()  &#123; node.loop();  /* … */ &#125;</pre>
        {:else}
          <div class="row small">
            <span class="muted">Bibliothek {bf.version || dev.libBundled}</span>
            {#if libOutdated}<span class="badge info">App bringt {dev.libBundled}</span><button class="flat small" onclick={() => ((bf.version = dev.libBundled), saveBlocks())}>aktualisieren</button>{/if}
          </div>

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.net} /><span><strong>Netzwerk</strong> – verbinden, Neuverbindung, Hostname = Gerätename</span></label>
            {#if bf.net}
              <div class="two">
                <label class="field">Art
                  <select bind:value={bf.netType}><option value="wifi">WLAN</option><option value="ethernet">Ethernet (W5500 …)</option></select>
                </label>
                <label class="field">Neustart ohne Netz nach (s, 0 = nie)<input type="number" min="0" bind:value={bf.netRestart} /></label>
              </div>
              {#if bf.netType === 'wifi'}
                <div class="two">
                  <label class="field">WLAN-Name (Secret)
                    <select bind:value={bf.ssid}><option value="">– wählen –</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                  </label>
                  <label class="field">WLAN-Passwort (Secret)
                    <select bind:value={bf.wpw}><option value="">kein Passwort</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                  </label>
                </div>
                <p class="muted small">Mehrere Access-Points mit gleichem Namen: der stärkste zuerst, dann einzeln durchprobiert.</p>
                <label class="field">Sendeleistung (ESP32/ESP8266)
                  <select bind:value={bf.txPower}>
                    <option value="">voll (Standard)</option>
                    {#each ['15', '11', '8.5', '5'] as p (p)}<option value={p}>{p.replace('.', ',')} dBm</option>{/each}
                    {#if bf.txPower && !['15', '11', '8.5', '5'].includes(bf.txPower)}<option value={bf.txPower}>{bf.txPower.replace('.', ',')} dBm</option>{/if}
                  </select>
                </label>
                <p class="muted small">Weniger Sendeleistung hilft bei Boards mit schlecht angepasster Antenne (z. B. ESP32-C3 SuperMini verliert sonst das WLAN): 8,5 dBm probieren.</p>
                <label class="switch"><input type="checkbox" bind:checked={bf.improv} /><span><strong>WLAN über USB einrichten</strong> (Improv) – nach dem Flashen im Browser „WLAN einrichten“; das Gerät hört nur in den ersten 30 s nach dem Start, im Safe-Mode und ohne WLAN auf die serielle Schnittstelle</span></label>
                <label class="switch"><input type="checkbox" bind:checked={bf.ap} /><span><strong>WLAN-Notfall-Hotspot</strong> – findet das Gerät sein WLAN nicht, öffnet es den Hotspot „{dev.name}-setup“; dort am Handy das WLAN neu eingeben, ohne neu zu kompilieren</span></label>
                {#if bf.ap}
                  <div class="two">
                    <label class="field">Hotspot nach (min ohne WLAN)<input type="number" min="1" max="60" bind:value={bf.apAfter} /></label>
                    <label class="field">Hotspot-Passwort (Secret, mind. 8 Zeichen)
                      <select bind:value={bf.apPw}><option value="">– wählen –</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                    </label>
                  </div>
                  <p class="muted small">Ein offener Hotspot ist nicht möglich. Lege in secrets.yaml z. B. <code>ap_password</code> an. Während der Hotspot läuft, sucht das Gerät weiter sein WLAN; ist es wieder da, geht der Hotspot nach einer Minute aus. Der Neustart ohne Netz gilt dann erst nach 30 Minuten.</p>
                {/if}
              {:else}
                <div class="two">
                  <label class="field">Chip
                    <select bind:value={bf.chip}><option value="w5500">W5500</option><option value="w5100s">W5100S</option><option value="enc28j60">ENC28J60</option></select>
                  </label>
                  <label class="field">CS-Pin<input type="number" min="0" bind:value={bf.cs} /></label>
                </div>
              {/if}
            {/if}
          </section>

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.ota} /><span><strong>OTA + Safe-Mode</strong> – Flashen übers Netz mit dem Passwort aus der Definition</span></label>
            {#if bf.ota}
              <div class="three">
                <label class="field">Fenster (s)<input type="number" min="0" bind:value={bf.window} /></label>
                <label class="field" title="Watchdog-Zeit in Sekunden">Watchdog s<input type="number" min="2" max="8" bind:value={bf.wdt} /></label>
                <label class="field">Fehlstarts<input type="number" min="1" bind:value={bf.boots} /></label>
              </div>
              <p class="muted small">Nach dem Start {bf.window} s nur Netzwerk + OTA – so lässt sich auch flashen, wenn der eigene Code hängt. Nach {bf.boots} Fehlstarts in Folge: Safe-Mode (eigener Code läuft nicht, OTA und Status schon). 60 s stabil setzt den Zähler zurück.{dev.fqbn?.startsWith('esp32') ? ' ESP32: stürzt neue Firmware vorher ab, startet die vorherige.' : ''}</p>
            {/if}
          </section>

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.status} /><span><strong>Status</strong> – laufende Version, Laufzeit, IP, letzter Neustart (mit Stelle), Safe-Mode → hier und in Home Assistant</span></label>
            <label class="switch"><input type="checkbox" bind:checked={bf.logs} /><span><strong>Logs</strong> – <code>node.log(SyLevel::Info, "…")</code> → Serial und Live-Log hier</span></label>
            {#if bf.logs}
              <label class="field">Ab Stufe
                <select bind:value={bf.level}><option value="debug">Debug</option><option value="info">Info</option><option value="warn">Warnung</option><option value="error">Fehler</option></select>
              </label>
            {/if}
            {#if bf.status || bf.logs}<p class="muted small">Brauchen den Broker für Geräte (<a href="#/settings">Einstellungen</a>).</p>{/if}
          </section>

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.ha} /><span><strong>Home Assistant</strong> – eigene Entitäten aus dem Sketch: <code>HaSensor</code>, <code>HaSwitch</code>, <code>HaNumber</code> … (im Editor <code>ha</code> tippen → Vorschläge „HA: … anlegen“)</span></label>
            {#if bf.ha}
              <div class="two">
                <label class="field">Kennung des HA-Geräts <span class="muted small">(leer = sketchyard_…)</span>
                  <input bind:value={bf.haDevice} placeholder="z. B. vitocal" title="Nur beim Umzug von ArduinoHA: Kennung des alten HA-Geräts" />
                </label>
                <label class="field">Discovery-Prefix<input bind:value={bf.haPrefix} placeholder="homeassistant" /></label>
              </div>
              <p class="muted small">Entitäten erscheinen nach dem OTA-Fenster (nicht im Safe-Mode) am selben HA-Gerät wie Status und Firmware. Umstieg von ArduinoHA: gleiche Kennung und gleiche Schlüssel → HA behält Entitäten und Verlauf.</p>
            {/if}
          </section>

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.time} disabled={!bf.net} /><span><strong>Uhrzeit</strong> – per NTP (sonst von dieser App über MQTT), mit Sommer-/Winterzeit und Sonnenzeiten: <code>node.time()</code>, <code>node.timeValid()</code>, <code>node.sun()</code></span></label>
            {#if bf.time}
              <div class="two">
                <label class="field">Zeitzone
                  <select bind:value={bf.tz}>
                    <option value="">wie diese App ({timeInfo?.tz ?? '…'})</option>
                    {#each timeInfo?.zones ?? [] as z (z)}<option value={z}>{z}</option>{/each}
                  </select>
                </label>
                <label class="field">NTP-Server <span class="muted small">(leer = pool.ntp.org, höchstens zwei)</span>
                  <input bind:value={bf.ntp} placeholder="pool.ntp.org" />
                </label>
              </div>
              <div class="two">
                <label class="field">Breite (Sonnenzeiten, optional)<input bind:value={bf.lat} inputmode="decimal" placeholder="z. B. 48.21" /></label>
                <label class="field">Länge<input bind:value={bf.lon} inputmode="decimal" placeholder="z. B. 16.37" /></label>
              </div>
              {#if timeInfo?.ha && (bf.lat !== String(timeInfo.ha.lat) || bf.lon !== String(timeInfo.ha.lon))}
                <button class="flat small" onclick={() => ((bf.lat = String(timeInfo!.ha!.lat)), (bf.lon = String(timeInfo!.ha!.lon)))}>Standort von Home Assistant übernehmen</button>
              {/if}
              {#if bf.ha}<label class="switch"><input type="checkbox" bind:checked={bf.timeHa} /><span>In HA: Diagnose „Zeit gültig“ und „Letzte Zeit-Synchronisation“</span></label>{/if}
              <p class="muted small">Bis die Uhr gestellt ist (<code>node.timeValid()</code>), sollen eigene Schaltzeiten nicht auslösen – Beispiel „Zeitschaltuhr“ zeigt, wie. Ohne Netz bleibt die Zeit ungültig.</p>
            {/if}
          </section>

          <div class="row">
            <span class="muted small grow">Gleiche Daten wie <code>sketchyard:</code> in der YAML-Definition.</span>
            <button class="flat small" disabled={!blocksDirty} onclick={resetBlocks}>Verwerfen</button>
            <button class="small" disabled={!blocksDirty} onclick={() => saveBlocks()}>Speichern</button>
          </div>
        {/if}
      {/if}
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
            {#if f.flashed}<span class="badge ok">zuletzt geflasht</span>{/if}
            <span class="grow"></span>
            {#if dev.ota}
              {#if f.problems.length}<span class="badge warn" title={f.problems.join('\n')}>nicht per OTA</span>
              {:else}<button class="small flat" onclick={() => ota(f)} disabled={!dev.host || busyFlash} title={f.flashed ? '' : 'Diesen Stand flashen (auch Zurückrollen)'}>OTA</button>{/if}
            {/if}
            {#if usbOpen && usbWay === 'server'}<button class="small flat" onclick={() => usb(f)} disabled={!usbPort || busyFlash}>USB</button>
            {:else}<button class="small flat" onclick={() => (usbFwId = f.id === fws[0]?.id ? undefined : f.id)} title="Diesen Stand per USB (unten)">USB</button>{/if}
          </div>
          <div class="muted small">
            {fmtBytes(f.flashBytes)}{f.flashMax ? ` (${Math.round((100 * (f.flashBytes ?? 0)) / f.flashMax)} %)` : ''} · RAM {fmtBytes(f.ramBytes)} · Core {f.core.split('@')[1]} ·
            {#each f.files.filter((x) => !x.endsWith('.elf')) as file (file)}<a href="api/devices/{enc(name)}/firmware/{f.id}/{file}" download>{file.replace('firmware', '')}</a>{' '}{/each}
          </div>
        </div>
      {/each}

      <h3>Per USB flashen <span class="muted small">{usbFwId ? `Stand ${fwDate(usbFwId)}` : 'neuester Stand'}</span></h3>
      <p class="muted small">Für die Erstinstallation, Boards ohne OTA oder wenn OTA nicht mehr geht.</p>
      {#if serverLocal}
        <div class="seg">
          <button class:on={usbWay === 'browser'} onclick={() => (usbWay = 'browser')} title="Board steckt am Rechner mit diesem Browser">Über den Browser</button>
          <button class:on={usbWay === 'server'} onclick={() => (usbWay = 'server')} title="Board steckt am Rechner, auf dem Sketchyard läuft">Am Server-Rechner</button>
        </div>
      {/if}
      {#if !fws.length}
        <p class="muted small">Zuerst bauen.</p>
      {:else if usbWay === 'browser' || !serverLocal}
        {#key usbFwId}<UsbFlash device={name} fwId={usbFwId} {onjob} ondone={onchanged} />{/key}
      {:else if !usbOpen}
        <p class="muted small">Board per USB an den Rechner, auf dem Sketchyard läuft (hier: {serverHost}).</p>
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
    /* umbrechen statt seitlich schieben: kein Reiter wird abgeschnitten (auch mit längeren Texten in EN) */
    flex-wrap: wrap;
    padding: 0 2px;
    row-gap: 0;
  }
  .small-tabs button {
    background: none;
    color: var(--text2);
    border-radius: 0;
    border-bottom: 2px solid transparent;
    padding: 9px 7px;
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
  .kv.opts {
    grid-template-columns: minmax(80px, 40%) 1fr;
    font-size: 12.5px;
  }
  /* Felder brechen bei schmalem Panel um statt quer zu scrollen */
  .two {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 8px;
  }
  .two select {
    min-width: 0;
    width: 100%;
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
  .three {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
    gap: 8px;
  }
  .three input,
  .two input {
    min-width: 0;
  }
  .snip {
    background: var(--code-bg);
    border-radius: 6px;
    padding: 8px 10px;
    font-size: 12px;
    margin: 0;
    overflow-x: auto;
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
