<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script module lang="ts">
  import type { DeviceSummary, LibSpec } from '../lib/types';
  export type Define = { key: string; type: 'text' | 'number' | 'bool' | 'secret'; value?: string | number | boolean; secret?: string };
  export type Detail = DeviceSummary & {
    yaml: string;
    toolsReady?: boolean;
    libraries: LibSpec[];
    options: Record<string, string>;
    otaRaw: { host: string; port: number | null; method: string; passwordSecret: string | null; passwordPlain: boolean };
    defines: Define[];
    blocksRaw: BlocksRaw | null;
    blocksSupported: boolean;
    libBundled: string;
    setup?: Setup;
  };
  /** Stand der Einrichtung (Checkliste) – vom Server, ohne Secret-Werte */
  export interface Setup {
    blocks: boolean;
    network: 'ok' | 'missing' | 'none' | 'ethernet' | 'lora' | 'off';
    ha: boolean;
    broker: boolean;
    appMqtt: 'ok' | 'down' | 'none';
    io: number;
    ioHa: number;
    otaPassword: 'ok' | 'missing' | 'plain' | 'none';
  }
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
    /** A31: diese Firmware leert die Sperrliste des Gateways einmal */
    clearBlocks?: boolean;
  }
  export type Tab = 'def' | 'params' | 'io' | 'blocks' | 'libs' | 'fw';
  export interface BlocksRaw {
    version?: string;
    network?: { type: 'wifi' | 'ethernet'; chip?: string; cs?: number; ssid?: string; password?: string; restart_s?: number; tx_power?: number; fallback_s?: number; improv?: boolean; hotspot?: { after_min?: number; password?: string } };
    ota?: boolean | { window_s?: number; watchdog_s?: number; safe_boots?: number };
    status?: boolean;
    logs?: boolean | { level?: string };
    /** 1.0: eigener MQTT-Zugang (Passwort nur als Secret-Name) */
    mqtt?: { host: string; port?: number; user?: string; userSecret?: string; password?: string };
    ha?: boolean | { device_id?: string; prefix?: string };
    time?: boolean | { tz?: string; ntp?: string[]; lat?: number; lon?: number; ha?: boolean };
    persist?: { interval_s?: number };
    lora?: { key?: string | { name?: string }; network?: string; frequency?: number; bandwidth?: number; spreading_factor?: number; coding_rate?: string | number; sync_word?: number; tcxo?: number; power?: number; cmd_reserve_pct?: number; poll_s?: number; assume_state?: boolean };
    lora_gateway?: { frequency?: number; bandwidth?: number; spreading_factor?: number; coding_rate?: string | number; sync_word?: number; tcxo?: number; power?: number; net_key?: string | { name?: string }; devices?: { name?: string; key?: string | { name?: string } }[]; clear_blocks?: boolean; cmd_valid_min?: number };
    sleep?: boolean | { seconds?: number; awake_s?: number; wake_pin?: number; wake_level?: 'low' | 'high' };
    ha_values?: Record<string, string | { entity: string; attribute?: string }>;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { get, post, put, patch, del, enc, fmtBytes, fwDate } from '../lib/api';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { confirmBox, confirmProtected } from '../lib/dialog.svelte';
  import { deleteDevice, flashOta, flashUsb, otaAddr, stateAddrText } from '../lib/actions';
  import { go } from '../lib/router.svelte';
  import CodeBox from './CodeBox.svelte';
  import BoardPicker from './BoardPicker.svelte';
  import CoreVersion from './CoreVersion.svelte';
  import UsbFlash from './UsbFlash.svelte';
  import IoTable from './IoTable.svelte';
  import { leaveOk } from '../lib/pending';
  import { keepBuildVersions } from '../lib/yamlkeep';
  import SetupChecklist, { type Fix } from './SetupChecklist.svelte';
  import LibNews from './LibNews.svelte';
  import HaValues, { type HaValueRow } from './HaValues.svelte';
  import { ioText } from '../lib/texts';
  import { specLabel, type BoardValue } from '../lib/types';
  import { t, locale } from '../lib/i18n.svelte';

  let {
    dev,
    fws,
    busyFlash,
    onchanged,
    onjob,
    tab = $bindable(),
    oninstall,
  }: { dev: Detail; fws: Fw[]; busyFlash: boolean; onchanged: () => Promise<void> | void; onjob: (id: string) => void; tab?: Tab; oninstall?: () => void } = $props();

  if (!tab) tab = (localStorage.getItem('sketchyard.panel.tab') as Tab) ?? 'def';
  // B10: ein Satz je Reiter, was er ist (Baustein = fertige Funktion der Bibliothek, Modul = eigener Code)
  let tabHelp = $state(localStorage.getItem('sketchyard.panel.help') !== '0');
  $effect(() => localStorage.setItem('sketchyard.panel.help', tabHelp ? '1' : '0'));
  const TAB_HELP = $derived<Record<Tab, string>>({
    def: t('Definition: board, network address and settings of this device – what Sketchyard builds and where it flashes.'),
    params: t('Parameters: values for your code (e.g. times, limits) that you change here without touching the code.'),
    io: t('I/O (pin table): which pin does what (relay, sensor, button …). Sketchyard creates the code objects and the Home Assistant entities from it.'),
    blocks: t('Blocks: ready-made functions of the Sketchyard library (WiFi, Home Assistant, logs, updates) – switched on here, no code needed. Your own code lives in modules (left).'),
    libs: t('Libraries: Arduino libraries this device is built with, with fixed versions.'),
    fw: t('Firmware: built versions, install over WiFi or USB cable, go back to an older one.'),
  });
  $effect(() => {
    if (tab) localStorage.setItem('sketchyard.panel.tab', tab);
  });
  const name = $derived(dev.name);
  // A28: ohne gewählten LoRa-Schlüssel nimmt (oder erzeugt) der Server lora_key_<gerät>
  const loraAutoKey = $derived(`lora_key_${dev.name.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`);
  const loraAutoNet = $derived(`lora_net_${dev.name.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`);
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
    else {
      // ein Bau hat inzwischen Core oder Bibliothek umgestellt: nicht mit der alten Version überschreiben
      yaml = keepBuildVersions(yaml, yamlBase, dev.yaml);
      yamlBase = dev.yaml;
    }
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
    else keepLibVersion();
  });

  async function saveForm() {
    const body: Record<string, unknown> = { host, port: port ? Number(port) : null, method };
    if (pwChoice === '__new') {
      if (!pwNew) return toast(t('Enter a new password'), true);
      body.password = pwNew;
    } else body.passwordSecret = pwChoice;
    if (await tryDo(() => patch(`api/devices/${enc(name)}/ota`, body), t('Saved'))) {
      formBase = '';
      await loadSecretNames();
      await onchanged();
    }
  }
  async function saveYaml() {
    await onchanged(); // neuester Stand, falls gerade ein Bau die Version umgestellt hat
    await tick();
    if (await tryDo(() => put(`api/devices/${enc(name)}`, { yaml }), t('Saved'))) {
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
    if (await tryDo(() => patch(`api/devices/${enc(name)}/board`, board), t('Board changed'))) {
      showBoard = false;
      await onchanged();
    }
  }
  async function setProtected(on: boolean) {
    let confirm: string | undefined;
    if (!on) {
      const n = await confirmProtected(name, t('Remove protection'));
      if (n === null) return;
      confirm = n;
    }
    if (await tryDo(() => patch(`api/devices/${enc(name)}/protected`, { protected: on, confirm }), on ? t('Device is now protected') : t('Protection removed'))) await onchanged();
  }
  // 0.24: derselbe Dialog wie ⋯ → „Löschen …“ (Gerät + HA-Einträge + Projekt)
  async function remove() {
    if (await deleteDevice({ name, project: dev.project, protected: dev.protected })) go('/');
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
    for (const p of list) if ('value' in p && typeof p.value === 'number' && !Number.isFinite(p.value)) return toast(t('{key}: not a number', { key: p.key }), true);
    if (await tryDo(() => put(`api/devices/${enc(name)}/defines`, { defines: list }), t('Parameters saved'))) {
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
    fb: boolean;
    fbS: number;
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
    persistS: number;
    time: boolean;
    tz: string;
    ntp: string;
    lat: string;
    lon: string;
    timeHa: boolean;
    lora: boolean;
    loraKey: string;
    loraNet: string;
    loraFreq: string;
    loraBw: string;
    loraSf: string;
    loraCr: string;
    loraSync: string;
    loraTcxo: string;
    loraDbm: string;
    loraReserve: string;
    loraPoll: string;
    loraAssume: boolean;
    gwValid: string;
    gw: boolean;
    gwDevs: { name: string; key: string }[];
    gwNet: boolean;
    gwNetKey: string;
    gwClear: boolean;
    sleep: boolean;
    sleepS: string;
    awakeS: string;
    wakePin: string;
    wakeHigh: boolean;
    haValues: HaValueRow[];
  }
  let bf = $state<BlockForm>(emptyBlocks());
  // Baustein time: Zeitzonen und Standort-Vorschlag aus HA (einmal laden, wenn der Abschnitt aufgeht)
  let timeInfo = $state<{ tz: string; zones: string[]; ha: { lat: number; lon: number; tz?: string } | null } | null>(null);
  $effect(() => {
    if (bf.time && !timeInfo) void get<NonNullable<typeof timeInfo>>('api/time-info').then((i) => (timeInfo = i));
  });
  // A33: Befehls-Reserve gibt es ab Bibliothek 0.20
  const libFrom = (wa: number, wb: number) => {
    const [a = 0, b = 0] = (bf.version || '').split('.').map((x) => parseInt(x, 10) || 0);
    return a > wa || (a === wa && b >= wb);
  };
  const loraV2 = $derived(libFrom(0, 20));
  // 1.3: Abfrage, „Schalter springen nicht zurück“, Gültigkeit der Befehle. Gesetzte Werte zeigt auch eine ältere Version.
  const loraCmd = $derived(libFrom(1, 3) || !!bf.loraPoll || bf.loraAssume || !!bf.gwValid);
  // WLAN Standard | anderes (0.25.1)
  // eigene Secrets dieses Geräts: <name>[_n]_wifi_ssid (1.0: _n, wenn ein anderes Gerät denselben Grundnamen hat)
  const devKey = $derived(dev.name.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase());
  const ownSsidKey = $derived(new RegExp(`^${devKey}(?:_\\d+)?_wifi_ssid$`).test(bf.ssid) ? bf.ssid : `${devKey}_wifi_ssid`);
  const ownPwKey = $derived(ownSsidKey.replace(/_wifi_ssid$/, '_wifi_password'));
  const wifiIsDefault = $derived(bf.ssid === 'wifi_ssid' && (bf.wpw === '' || bf.wpw === 'wifi_password'));
  let wOwnOpen = $state(false);
  let wOwnSsid = $state('');
  let wOwnPw = $state('');
  function useDefaultWifi() {
    wOwnOpen = false;
    bf.ssid = 'wifi_ssid';
    bf.wpw = secretNames.includes('wifi_password') ? 'wifi_password' : '';
  }
  async function saveOwnWifi() {
    const r = await tryDo(() => put<{ ssid: string; password?: string }>(`api/devices/${enc(dev.name)}/wifi-mode`, { mode: 'own', ssid: wOwnSsid.trim() || undefined, password: wOwnPw || undefined }), t('WiFi saved – build and flash again'));
    if (!r) return;
    wOwnSsid = wOwnPw = '';
    wOwnOpen = false;
    // Gerätedatei ist schon geändert – Formular und Ausgangsstand nachziehen, damit nichts „ungespeichert“ wirkt
    bf.ssid = r.ssid;
    bf.wpw = r.password ?? '';
    if (blocksBase) blocksBase = JSON.stringify({ ...(JSON.parse(blocksBase) as BlockForm), ssid: bf.ssid, wpw: bf.wpw });
    for (const k of [r.ssid, r.password]) if (k && !secretNames.includes(k)) secretNames = [...secretNames, k];
  }
  // MQTT Standard | anderes (1.0): eigener Zugang als sketchyard.mqtt, Passwort im Secret <name>[_n]_mqtt_password
  const mq = $derived(dev.blocksRaw?.mqtt);
  let mOwnOpen = $state(false);
  let mHost = $state('');
  let mPort = $state('');
  let mUser = $state('');
  let mPw = $state('');
  function openOwnMqtt() {
    mOwnOpen = true;
    mHost = mq?.host ?? '';
    mPort = mq?.port ? String(mq.port) : '';
    mUser = mq?.user ?? '';
    mPw = '';
  }
  async function saveMqtt(mode: 'default' | 'own') {
    const body = mode === 'default' ? { mode } : { mode, host: mHost.trim(), port: mPort.trim() || null, user: mUser.trim() || undefined, password: mPw || undefined };
    if (!(await tryDo(() => put(`api/devices/${enc(dev.name)}/mqtt-mode`, body), t('MQTT saved – build and flash again')))) return;
    mOwnOpen = false;
    mPw = '';
    await onchanged();
  }
  let blocksBase = $state('');
  const blocksDirty = $derived(blocksBase !== '' && JSON.stringify(bf) !== blocksBase);
  function emptyBlocks(): BlockForm {
    return { enabled: false, version: '', net: true, netType: 'wifi', chip: 'w5500', cs: 17, ssid: '', wpw: '', netRestart: 60, txPower: '', fb: false, fbS: 20, improv: true, ap: false, apAfter: 3, apPw: '', ota: true, window: 30, wdt: 8, boots: 3, status: true, logs: true, level: 'info', ha: false, haDevice: '', haPrefix: '', persistS: 60, time: false, tz: '', ntp: '', lat: '', lon: '', timeHa: true, lora: false, loraKey: '', loraNet: '', loraFreq: '', loraBw: '', loraSf: '', loraCr: '', loraSync: '', loraTcxo: '', loraDbm: '', loraReserve: '', loraPoll: '', loraAssume: false, gwValid: '', gw: false, gwDevs: [], gwNet: false, gwNetKey: '', gwClear: false, sleep: false, sleepS: '300', awakeS: '30', wakePin: '', wakeHigh: false, haValues: [] };
  }
  function resetBlocks() {
    const b = dev.blocksRaw;
    const f = emptyBlocks();
    if (b) {
      const o = typeof b.ota === 'object' ? b.ota : {};
      const l = typeof b.logs === 'object' ? b.logs : {};
      const h = typeof b.ha === 'object' ? b.ha : {};
      const tm = typeof b.time === 'object' ? b.time : {};
      const lo: NonNullable<BlocksRaw['lora']> = b.lora ?? b.lora_gateway ?? {};
      const sl = typeof b.sleep === 'object' && b.sleep ? b.sleep : {};
      const s = (v: unknown) => (v === undefined || v === null ? '' : String(v));
      const sec = (k: unknown) => (k && typeof k === 'object' ? ((k as { name?: string }).name ?? '') : s(k));  // Secret kommt als { name }
      Object.assign(f, {
        lora: !!b.lora,
        gw: !!b.lora_gateway,
        gwDevs: (b.lora_gateway?.devices ?? []).map((d) => ({ name: d.name ?? '', key: sec(d.key) })),
        gwNet: !!b.lora_gateway?.net_key,
        gwNetKey: sec(b.lora_gateway?.net_key),
        gwClear: !!b.lora_gateway?.clear_blocks,
        loraNet: b.lora?.network ?? '',
        loraKey: sec(lo.key),
        loraFreq: s(lo.frequency),
        loraBw: s(lo.bandwidth),
        loraSf: s(lo.spreading_factor),
        loraCr: s(lo.coding_rate),
        loraSync: lo.sync_word !== undefined && lo.sync_word !== null ? `0x${Number(lo.sync_word).toString(16)}` : '',
        loraTcxo: s(lo.tcxo),
        loraDbm: s(lo.power),
        loraReserve: s(b.lora?.cmd_reserve_pct),
        loraPoll: s(b.lora?.poll_s),
        loraAssume: !!b.lora?.assume_state,
        gwValid: s(b.lora_gateway?.cmd_valid_min),
        time: !!b.time,
        tz: tm.tz ?? '',
        ntp: (tm.ntp ?? []).join(', '),
        lat: tm.lat != null ? String(tm.lat) : '',
        lon: tm.lon != null ? String(tm.lon) : '',
        timeHa: tm.ha !== false,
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
        fb: b.network?.type === 'ethernet' && !!b.network?.ssid,
        fbS: b.network?.fallback_s ?? 20,
        improv: !!b.network?.improv,
        ap: !!b.network?.hotspot,
        apAfter: b.network?.hotspot?.after_min ?? 3,
        apPw: b.network?.hotspot?.password ?? (secretNames.includes('ap_password') ? 'ap_password' : ''),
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
        persistS: b.persist?.interval_s ?? 60,
        sleep: !!b.sleep,
        sleepS: String(sl.seconds ?? 300),
        awakeS: String(sl.awake_s ?? 30),
        wakePin: s(sl.wake_pin),
        wakeHigh: sl.wake_level === 'high',
        haValues: Object.entries(b.ha_values ?? {}).map(([k, v]) => (typeof v === 'string' ? { name: k, entity: v, attribute: '' } : { name: k, entity: v.entity ?? '', attribute: v.attribute ?? '' })),
      });
    }
    bf = f;
    blocksBase = JSON.stringify(f);
  }
  /** Ungespeicherte Änderungen offen, aber ein Bau hat die Bibliothek umgestellt: neue Version übernehmen. */
  function keepLibVersion() {
    const base = blocksBase ? (JSON.parse(blocksBase) as BlockForm) : null;
    const now = dev.blocksRaw?.version;
    if (!base?.enabled || !now || now === base.version) return;
    if (bf.version === base.version) bf.version = now;
    blocksBase = JSON.stringify({ ...base, version: now });
  }
  async function saveBlocks(enable = bf.enabled) {
    const f = bf;
    // A31: anderes Netz bzw. eigener ↔ abgeleiteter Schlüssel = neuer Funkschlüssel → Gerät muss neu geflasht werden
    const was = blocksBase ? (JSON.parse(blocksBase) as BlockForm) : null;
    if (enable && was?.enabled && was.lora && f.lora && (was.loraNet || f.loraNet) && was.loraNet !== f.loraNet &&
      !(await confirmBox(t('New radio key'), t('The device gets a different radio key. Flash it again – until then the gateway no longer accepts it.'), t('Save'))))
      return;
    const body = !enable
      ? { enabled: false }
      : !blocksBase || !JSON.parse(blocksBase).enabled
        ? { enabled: true } // erstmals: Vorschlag fürs Board
        : {
            enabled: true,
            version: f.version !== was?.version ? f.version : undefined, // nur wenn hier geändert, sonst bleibt die der Definition
            network: f.net
              ? f.netType === 'wifi'
                ? { type: 'wifi', ssid: f.ssid ? { secret: f.ssid } : null, password: f.wpw ? { secret: f.wpw } : null, restart_s: f.netRestart, tx_power: f.txPower ? Number(f.txPower) : null, improv: f.improv, hotspot: f.ap ? { after_min: Number(f.apAfter), password: f.apPw ? { secret: f.apPw } : null } : null }
                : { type: 'ethernet', chip: f.chip, cs: Number(f.cs), restart_s: f.netRestart, ...(f.chip === 'lan8720' && f.fb ? { ssid: f.ssid ? { secret: f.ssid } : null, password: f.wpw ? { secret: f.wpw } : null, fallback_s: Number(f.fbS) } : { ssid: null, password: null }) }
              : null,
            ota: f.ota ? (f.window !== 30 || f.wdt !== 8 || f.boots !== 3 ? { window_s: Number(f.window), watchdog_s: Number(f.wdt), safe_boots: Number(f.boots) } : true) : false,
            status: f.status,
            logs: f.logs ? (f.level !== 'info' ? { level: f.level } : true) : false,
            ha: f.ha ? ((f.haDevice.trim() && !(f.lora && f.loraNet)) || f.haPrefix.trim() ? { ...(f.haDevice.trim() && !(f.lora && f.loraNet) ? { device_id: f.haDevice.trim() } : {}), ...(f.haPrefix.trim() ? { prefix: f.haPrefix.trim() } : {}) } : true) : false,
            time: f.time
              ? {
                  ...(f.tz ? { tz: f.tz } : {}),
                  ntp: f.ntp.split(/[,\s]+/).filter(Boolean),
                  lat: f.lat.trim() ? Number(f.lat.replace(',', '.')) : null,
                  lon: f.lon.trim() ? Number(f.lon.replace(',', '.')) : null,
                  ...(f.timeHa ? {} : { ha: false }),
                }
              : null,
            persist: Number(f.persistS) !== 60 ? { interval_s: Number(f.persistS) } : null,
            lora: f.lora && f.loraNet
              ? { network: f.loraNet, tcxo: f.loraTcxo, power: f.loraDbm, cmd_reserve_pct: f.loraReserve, poll_s: f.loraPoll, assume_state: f.loraAssume }
              : f.lora
              ? { key: f.loraKey ? { secret: f.loraKey } : null, frequency: f.loraFreq, bandwidth: f.loraBw, spreading_factor: f.loraSf, coding_rate: f.loraCr || undefined, sync_word: f.loraSync, tcxo: f.loraTcxo, power: f.loraDbm, cmd_reserve_pct: f.loraReserve, poll_s: f.loraPoll, assume_state: f.loraAssume }
              : null,
            lora_gateway: f.gw
              ? {
                  devices: f.gwDevs.filter((d) => d.name.trim()).map((d) => ({ name: d.name.trim(), key: d.key ? { secret: d.key } : null })),
                  ...(f.gwNet ? { net_key: f.gwNetKey ? { secret: f.gwNetKey } : true } : f.gwClear ? { clear_blocks: true } : {}),
                  frequency: f.loraFreq, bandwidth: f.loraBw, spreading_factor: f.loraSf, coding_rate: f.loraCr || undefined, sync_word: f.loraSync, tcxo: f.loraTcxo, power: f.loraDbm, cmd_valid_min: f.gwValid,
                }
              : null,
            sleep: f.sleep ? { seconds: f.sleepS, awake_s: f.awakeS, wake_pin: isEsp8266 ? null : f.wakePin, wake_level: f.wakeHigh ? 'high' : 'low' } : null,
            ha_values: f.ha && f.net && !f.lora && f.haValues.length ? Object.fromEntries(f.haValues.map((v) => [v.name.trim(), v.attribute.trim() ? { entity: v.entity.trim(), attribute: v.attribute.trim() } : v.entity.trim()])) : null,
          };
    if (await tryDo(() => put(`api/devices/${enc(name)}/blocks`, body), enable ? t('Blocks saved') : t('Blocks deselected'))) {
      blocksBase = '';
      await onchanged();
      if ((f.lora && !f.loraKey && !f.loraNet) || (f.gw && f.gwNet && !f.gwNetKey)) await loadSecretNames();  // lora_key_/lora_net_ ist evtl. neu
      resetBlocks();
      if (f.gw) void loadLoraNet();
    }
  }
  async function toggleBlocks(on: boolean) {
    if (!on && !(await confirmBox(t('Deselect blocks'), t('The device definition loses the “sketchyard:” block. The sketch then has to work without Sketchyard.h (network/OTA on its own).'), t('Deselect'), true))) {
      bf.enabled = true;
      return;
    }
    await saveBlocks(on);
  }
  // A31: Gateways der App (für „network:“) und Netz des Gateways (Mitglieder, Sperrliste) – nie Schlüssel
  let loraGws = $state<{ name: string; net: boolean }[] | null>(null);
  $effect(() => {
    if (bf.lora && !loraGws)
      void get<DeviceSummary[]>('api/devices').then((l) => (loraGws = l.filter((d) => d.blocks?.loraGw && d.name !== dev.name).map((d) => ({ name: d.name, net: !!d.blocks?.loraNet }))));
  });
  type LoraNet = {
    netKey: boolean;
    members: { name: string; kind: 'list' | 'net'; devId: string }[];
    blocked?: string[];
    nonce: boolean;
    connected: boolean;
    unblock?: { devId: string; state: 'sent' | 'early' | 'timeout' };
  };
  let loraNet = $state<LoraNet | null>(null);
  let blockId = $state('');
  let unblockPoll: ReturnType<typeof setTimeout> | undefined;
  async function loadLoraNet() {
    loraNet = (await tryDo(() => get<LoraNet>(`api/devices/${enc(name)}/lora/net`))) ?? null;
    // offener Entsperr-Versuch: nachfragen, bis das Gateway antwortet oder die Minute um ist
    clearTimeout(unblockPoll);
    if (loraNet?.unblock?.state === 'sent') unblockPoll = setTimeout(() => void loadLoraNet(), 3000);
  }
  $effect(() => () => clearTimeout(unblockPoll));
  const unblockWaiting = $derived(loraNet?.unblock?.state === 'sent');
  $effect(() => {
    if (tab === 'blocks' && dev.blocksRaw?.lora_gateway && !loraNet) void loadLoraNet();
  });
  async function loraForget(id: string) {
    if (!(await confirmBox(t('Forget radio device'), t('The gateway frees the learn slot of radio ID {id} and deletes its name, label and HA ID. The replay guard stays: old recordings of the device are still rejected. If the device sends again, the gateway learns it again – to keep it out, block it.', { id }), t('Forget'), true))) return;
    if (await tryDo(() => post(`api/devices/${enc(name)}/lora/forget`, { devId: id }), t('Forget sent to the gateway'))) blockId = '';
  }
  async function loraBlock(id: string, on: boolean) {
    if (on && !(await confirmBox(t('Block radio device'), t('The gateway drops everything from radio ID {id} until it is unblocked.', { id }), t('Block'), true))) return;
    if (await tryDo(() => post(`api/devices/${enc(name)}/lora/${on ? 'block' : 'unblock'}`, { devId: id }), on ? t('Block sent to the gateway') : t('Unblock sent to the gateway'))) {
      blockId = '';
      setTimeout(() => void loadLoraNet(), 1500);  // Gateway meldet die neue Liste retained zurück
    }
  }

  // Baustein sleep: nur ESP32/ESP8266; ESP8266 wacht per Brücke GPIO16→RST bzw. RST-Taster (kein Weck-Pin)
  const isEsp8266 = $derived(!!dev.fqbn?.startsWith('esp8266:'));
  /** LAN8720 vorerst nur am WT32-ETH01 (N1/N3, wie die Prüfung im Server) */
  // C3 SuperMini: die Lib begrenzt ohne Auswahl auf 8,5 dBm (Antenne) → "voll" als eigene Stufe
  const isSuperMini = $derived(!!dev.fqbn && /^esp32:esp32:nologo_esp32c3_super_mini(:|$)/.test(dev.fqbn));
  const txSteps = $derived(isSuperMini ? ['20.5', '15', '11', '5'] : ['15', '11', '8.5', '5']);
  const isWt32 = $derived(!!dev.fqbn && /^esp32:esp32:wt32-eth01(:|$)/.test(dev.fqbn));
  const sleepOk = $derived(!!dev.fqbn && /^(esp32|esp8266):/.test(dev.fqbn));
  // C3/C6: interner Pull wirkte im Tiefschlaf nicht (A20-Test am C3) → Hinweis immer sichtbar, keine Sperre
  const isC3C6 = $derived(!!dev.fqbn && /^esp32:[^:]+:[^:]*c[36]/i.test(dev.fqbn));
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
      toast(t('Added: {id}', { id: r.added.join(', ') }));
      await onchanged();
    }
  }
  // Update-Hinweis nur auf Klick (kein Netz beim Öffnen des Tabs)
  let libUpd = $state<{ updates: { name: string; current: string; latest: string }[]; offline: boolean } | null>(null);
  let checkingUpd = $state(false);
  const hasRegLibs = $derived(dev.libraries.some((l) => typeof l === 'string'));
  const updFor = (l: LibSpec) => (typeof l === 'string' ? libUpd?.updates.find((u) => l === `${u.name}@${u.current}`) : undefined);
  async function checkLibUpdates() {
    checkingUpd = true;
    libUpd = (await tryDo(() => get<typeof libUpd>(`api/devices/${enc(name)}/libraries/updates`))) ?? null;
    checkingUpd = false;
    if (libUpd && !libUpd.updates.length) toast(libUpd.offline ? t('No network – checked against the local index: all up to date.') : t('All libraries are up to date.'));
  }
  async function updateLib(u: { name: string; latest: string }) {
    await addLib(`${u.name}@${u.latest}`);
    if (libUpd) libUpd = { ...libUpd, updates: libUpd.updates.filter((x) => x.name !== u.name) };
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
    serverHost = i.platform === 'win32' ? t('Windows PC') : i.platform;
  });
  async function ota(f?: Fw) {
    const j = await flashOta(dev, f, onchanged);
    if (j) onjob(j);
  }
  async function usb(f?: Fw) {
    const j = await flashUsb(dev, usbPort, f);
    if (j) onjob(j);
  }
  // A34: Erweiterungsboard (sy-ext) – vorgebaute Firmware
  let extInfo = $state<{ version: string; boards: { id: string; title: string; file: string }[] } | null>(null);
  let extBoard = $state('nano');
  async function extOpen(e: Event) {
    if ((e.currentTarget as HTMLDetailsElement).open && !extInfo) extInfo = (await tryDo(() => get<typeof extInfo>('api/ext-firmware'))) ?? null;
  }
  async function extFlash() {
    const b = extInfo?.boards.find((x) => x.id === extBoard);
    if (!b || !usbPort) return;
    const title = t('Flash extension board');
    if (!(await confirmBox(title, t('Flash sy-ext {version} for {board} over USB ({port})? Only the extension board may be plugged into this port.', { version: extInfo!.version, board: b.title, port: usbPort }), title))) return;
    const r = await tryDo(() => post<{ job: string }>('api/ext-flash', { board: b.id, port: usbPort }));
    if (r?.job) onjob(r.job);
  }

  /** Reiter wechseln; ungespeicherte Pin-Zeilen nur nach Rückfrage (M2) */
  async function pick(x: Tab): Promise<boolean> {
    if (x === tab) return true;
    if (tab === 'io' && !(await leaveOk())) return false;
    tab = x;
    return true;
  }

  // ---------- Checkliste: Punkt anklicken → zur Stelle ----------
  async function fix(f: Fix) {
    if (f === 'board') {
      if (!(await pick('def'))) return;
      if (!showBoard) openBoard();
    } else if (f === 'install') {
      if (oninstall) oninstall();
      else void pick('fw');
    } else if (f === 'haOn') {
      if (!bf.enabled || blocksDirty) void pick('blocks');
      else {
        bf.ha = true;
        void saveBlocks();
      }
    }
  }
</script>

<div class="panel">
  <SetupChecklist {dev} hasFw={fws.length > 0} {onchanged} ontab={(x) => pick(x)} onfix={fix} />
  <div class="tabs small-tabs" role="tablist">
    <button class:active={tab === 'def'} onclick={() => pick('def')}>{t('Definition')}{yamlDirty || formDirty ? ' •' : ''}</button>
    <button class:active={tab === 'params'} onclick={() => pick('params')}>{t('Parameters')}{paramsDirty ? ' •' : ''}</button>
    <button class:active={tab === 'io'} onclick={() => pick('io')}>{ioText.tab}</button>
    <button class:active={tab === 'blocks'} onclick={() => pick('blocks')}>{t('Blocks')}</button>
    <button class:active={tab === 'libs'} onclick={() => pick('libs')}>{t('Libraries')}{dev.libraries.length ? ` (${dev.libraries.length})` : ''}</button>
    <button class:active={tab === 'fw'} onclick={() => pick('fw')}>Firmware</button>
    <span class="grow"></span>
    <button class="info" class:active={tabHelp} onclick={() => (tabHelp = !tabHelp)} title={t('What is this tab for?')} aria-label={t('What is this tab for?')} aria-expanded={tabHelp}>ⓘ</button>
  </div>
  {#if tabHelp}<p class="tabhelp muted small">{TAB_HELP[tab ?? 'def']}</p>{/if}

  <div class="body">
    {#if tab === 'def'}
      <div class="row">
        <div class="seg">
          <button class:on={defMode === 'form'} onclick={() => (defMode = 'form')}>{t('Form')}</button>
          <button class:on={defMode === 'yaml'} onclick={() => (defMode = 'yaml')}>YAML</button>
        </div>
        <span class="grow"></span>
        {#if defMode === 'yaml'}
          <button class="flat small" disabled={!yamlDirty} onclick={() => (yaml = yamlBase)}>{t('Discard')}</button>
          <button class="small" disabled={!yamlDirty} onclick={saveYaml}>{t('Save')}</button>
        {/if}
      </div>
      {#if dev.error}<div class="notice err small">{dev.error}</div>{/if}

      {#if defMode === 'yaml' || dev.error}
        <p class="muted small">{@html t('Same data as in the form. Passwords with <code>!secret name</code>, <code>defines:</code> end up in <code>sketchyard_config.h</code>.')}</p>
        <CodeBox bind:value={yaml} language="yaml" height="420px" onsave={saveYaml} />
      {:else}
        <section>
          <h3>{t('Protection')}</h3>
          <label class="switch">
            <input type="checkbox" checked={dev.protected} onchange={(e) => setProtected((e.target as HTMLInputElement).checked)} />
            <span><strong>{t('Protected')}</strong> – {t('for devices that move or heat something (shutters, roof, heating).')}</span>
          </label>
          <p class="muted small">{t('Flashing (OTA, USB, rollback) only after typing the device name. Home Assistant shows the version but offers no “Install”; the AI interface may not flash.')}</p>
        </section>

        <section>
          <h3>Board</h3>
          <div class="kv">
            <span class="muted">Board</span><span title={dev.fqbn}>{boardInfo?.name ?? dev.board}</span>
            {#if dev.core}<CoreVersion {name} core={dev.core} knownBad={dev.knownBad} newer={dev.coreNewer} newerBlocked={dev.coreNewerBlocked} prev={dev.corePrev} {onjob} {onchanged} />{/if}
            <span class="muted">{t('Project')}</span><span><a href="#/editor/{enc(dev.project ?? '')}">{dev.project}</a></span>
          </div>
          {#if optList.length}
            <button class="link small" onclick={() => (showOpts = !showOpts)}>{showOpts ? '▾' : '▸'} {t('Options')} ({optList.length})</button>
            {#if showOpts}
              <div class="kv opts">
                {#each optList as o (o.label)}<span class="muted">{o.label}</span><span>{o.value}</span>{/each}
                <span class="muted">FQBN</span><span class="mono small">{dev.fqbn}</span>
              </div>
            {/if}
          {/if}
          <div class="row"><span class="grow"></span><button class="flat small" onclick={openBoard}>{showBoard ? t('Close') : t('Change board …')}</button></div>
          {#if showBoard}
            <div class="stack">
              <BoardPicker bind:value={board} />
              <div class="row"><span class="grow"></span><button class="small" disabled={!board.fqbn} onclick={saveBoard}>{t('Apply')}</button></div>
            </div>
          {/if}
        </section>

        <section>
          <h3>OTA</h3>
          {#if !dev.ota}<div class="notice small">{t('There is no OTA for this board – flashing via USB only (tab Firmware).')}</div>{/if}
          <label class="field">{t('Address (IP or name.local)')}<input bind:value={host} placeholder={!dev.host && dev.hostState ? stateAddrText(dev.hostState) : t('e.g. 192.168.1.50 or device.local')} /></label>
          {#if !dev.host && dev.hostState}<p class="muted small">{t('Offered when flashing from the app (with confirmation) as long as no address is entered here. Home Assistant and “Update all” need a fixed address.')}</p>{/if}
          <div class="two">
            <label class="field">Port<input bind:value={port} inputmode="numeric" placeholder={t('default {port}', { port: dev.port ?? '' })} /></label>
            <label class="field">{t('Method')}
              <select bind:value={method}>
                <option value="">{t('automatic ({m})', { m: dev.method ?? '' })}</option>
                <option value="espota">ArduinoOTA (ESP, Pico)</option>
                <option value="http">ArduinoOTA JAndrassy (HTTP)</option>
                <option value="none">{t('no OTA')}</option>
              </select>
            </label>
          </div>
          <label class="field">{t('Password')}
            <select bind:value={pwChoice}>
              <option value="">{t('no password')}</option>
              {#each secretNames as s (s)}<option value={s}>{t('from secrets.yaml: {s}', { s })}</option>{/each}
              <option value="__new">{t('enter a new password …')}</option>
            </select>
          </label>
          {#if pwChoice === '__new'}
            <div class="row">
              {#if showPwNew}<input class="grow" bind:value={pwNew} autocomplete="off" />{:else}<input class="grow" type="password" bind:value={pwNew} autocomplete="new-password" />{/if}
              <button class="flat small" onclick={() => (showPwNew = !showPwNew)}>{showPwNew ? t('hide') : t('show')}</button>
            </div>
            <p class="muted small">{t('Stored in secrets.yaml as')} <code>{name.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase()}_ota</code>.</p>
          {/if}
          {#if dev.otaRaw.passwordPlain}<div class="notice small">{t('The password is in plain text in the definition – please store it as a secret.')}</div>{/if}
          <p class="muted small">{@html t('The sketch gets password and port automatically as <code>SKETCHYARD_OTA_PASSWORD</code> / <code>SKETCHYARD_OTA_PORT</code>.')}</p>
          <div class="row"><span class="grow"></span><button class="flat small" disabled={!formDirty} onclick={() => (formBase = '', lastYaml = '')}>{t('Discard')}</button><button class="small" disabled={!formDirty} onclick={saveForm}>{t('Save')}</button></div>
        </section>

        <section>
          <div class="row"><span class="grow"></span><button class="danger small" onclick={remove}>{t('Delete …')}</button></div>
        </section>
      {/if}
    {:else if tab === 'params'}
      <p class="muted small">{@html t('Values for this device, in code as <code>#define</code> (from <code>sketchyard_config.h</code>). Same code, different values per device.')}</p>
      <table class="params">
        <thead><tr><th>{t('Name')}</th><th>{t('Type')}</th><th>{t('Value')}</th><th></th></tr></thead>
        <tbody>
          {#each params as p, i (i)}
            <tr>
              <td><input class="mono" bind:value={p.key} placeholder="NAME" /></td>
              <td>
                <select bind:value={p.type}>
                  <option value="text">{t('Text')}</option>
                  <option value="number">{t('Number')}</option>
                  <option value="bool">{t('Yes/No')}</option>
                  <option value="secret">Secret</option>
                </select>
              </td>
              <td>
                {#if p.type === 'secret'}
                  <select bind:value={p.secret}>
                    <option value={undefined} disabled>{t('– choose –')}</option>
                    {#each secretNames as s (s)}<option value={s}>{s}</option>{/each}
                  </select>
                {:else if p.type === 'bool'}
                  <select bind:value={p.value}><option value={true}>{t('yes')} (1)</option><option value={false}>{t('no')} (0)</option></select>
                {:else}
                  <input bind:value={p.value} inputmode={p.type === 'number' ? 'decimal' : 'text'} />
                {/if}
              </td>
              <td><button class="x" title={t('Remove')} onclick={() => params.splice(i, 1)}>×</button></td>
            </tr>
          {/each}
        </tbody>
      </table>
      <div class="row">
        <button class="flat small" onclick={addParam}>+ {t('Parameter')}</button>
        <span class="grow"></span>
        <button class="flat small" disabled={!paramsDirty} onclick={resetParams}>{t('Discard')}</button>
        <button class="small" disabled={!paramsDirty} onclick={saveParams}>{t('Save')}</button>
      </div>
      <p class="muted small">{@html t('You manage secrets under <a href="#/settings">Settings</a>; here you only pick the name.')}</p>
    {:else if tab === 'io'}
      <IoTable device={name} {onchanged} />
    {:else if tab === 'blocks'}
      {#if !dev.blocksSupported}
        <div class="notice small">{t('Blocks exist for RP2040/RP2350 (arduino-pico), ESP32 and ESP8266. This board uses its own code for network and OTA.')}</div>
      {:else}
        <label class="switch">
          <input type="checkbox" checked={bf.enabled} onchange={(e) => toggleBlocks((e.target as HTMLInputElement).checked)} />
          <span><strong>{t('Use the Sketchyard device library')}</strong> – {t('ready-made functions by checkbox, your own code stays plain C++.')}</span>
        </label>
        {#if !bf.enabled}
          <p class="muted small">{t('Then in the sketch only:')}</p>
          <pre class="snip">#include "sketchyard_config.h"
#include &lt;Sketchyard.h&gt;
Sketchyard node;
void setup() &#123; node.begin(); /* … */ &#125;
void loop()  &#123; node.loop();  /* … */ &#125;</pre>
        {:else}
          <div class="row small">
            <span class="muted">{t('Library {v}', { v: bf.version || dev.libBundled })}</span>
            {#if libOutdated}<span class="badge info">{t('App brings {v}', { v: dev.libBundled })}</span><button class="flat small" onclick={() => ((bf.version = dev.libBundled), saveBlocks())}>{t('update')}</button>{/if}
          </div>

          {#if dev.libUpdate}
            <div class="notice info small">
              <strong>{t('New device library')}</strong> · {dev.libUpdate.from} → {dev.libUpdate.to}. {t('“Install” puts it on the device.')}
              <LibNews u={dev.libUpdate} max={6} />
            </div>
          {/if}

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.net} disabled={bf.lora || bf.gw} /><span><strong>{t('Network')}</strong> – {t('connect, reconnect, hostname = device name')}</span></label>
            {#if bf.net}
              <div class="two">
                <label class="field">{t('Type')}
                  <select bind:value={bf.netType}><option value="wifi">{t('WiFi')}</option><option value="ethernet">Ethernet (W5500 …)</option></select>
                </label>
                <label class="field">{t('Restart without network after (s, 0 = never)')}<input type="number" min="0" bind:value={bf.netRestart} /></label>
              </div>
              {#if bf.netType === 'wifi'}
                <!-- 0.25.1: WLAN Standard | anderes – eigene Werte landen als Secrets <gerät>_wifi_ssid/_password -->
                <div class="row wmode">
                  <label class="row"><input type="radio" name="wmode" checked={wifiIsDefault} onchange={useDefaultWifi} disabled={!secretNames.includes('wifi_ssid')} /> {t('Default WiFi')}</label>
                  <label class="row"><input type="radio" name="wmode" checked={!wifiIsDefault} onchange={() => (wOwnOpen = true)} /> {t('other')}</label>
                  {#if !wifiIsDefault && bf.ssid}<span class="muted small">{bf.ssid === ownSsidKey ? t('own WiFi of this device') : t('custom: {name}', { name: bf.ssid })}</span>{/if}
                </div>
                {#if !secretNames.includes('wifi_ssid')}<p class="muted small">{@html t('No default WiFi yet – enter it under <a href="#/settings">Settings → Default credentials</a>.')}</p>{/if}
                {#if !wifiIsDefault || wOwnOpen}
                  <div class="two">
                    <label class="field">{t('WiFi name')}<input bind:value={wOwnSsid} maxlength="32" autocomplete="off" spellcheck="false" placeholder={bf.ssid === ownSsidKey ? t('set – leave empty = unchanged') : ''} /></label>
                    <label class="field">{t('WiFi password')}<input type="password" bind:value={wOwnPw} maxlength="63" autocomplete="new-password" placeholder={bf.wpw === ownPwKey ? t('set – leave empty = unchanged') : t('not set')} /></label>
                  </div>
                  <div class="row"><span class="muted small grow">{t('Only for this device; the default stays unchanged. Then build and flash again.')}</span><button type="button" class="small" disabled={!wOwnSsid.trim() && !(bf.ssid === ownSsidKey && wOwnPw)} onclick={saveOwnWifi}>{t('Use this WiFi')}</button></div>
                {/if}
                <details class="small">
                  <summary>{t('Secret names (advanced)')}</summary>
                  <div class="two">
                    <label class="field">{t('WiFi name (secret)')}
                      <select bind:value={bf.ssid}><option value="">{t('– choose –')}</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                    </label>
                    <label class="field">{t('WiFi password (secret)')}
                      <select bind:value={bf.wpw}><option value="">{t('no password')}</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                    </label>
                  </div>
                </details>
                <p class="muted small">{t('Several access points with the same name: the strongest first, then tried one by one.')}</p>
                <label class="field">{t('Transmit power (ESP32/ESP8266)')}
                  <select bind:value={bf.txPower}>
                    <option value="">{isSuperMini ? t('8.5 dBm (default for the C3 SuperMini)') : t('full (default)')}</option>
                    {#each txSteps as p (p)}<option value={p}>{p === '20.5' ? t('full') : `${Number(p).toLocaleString(locale())} dBm`}</option>{/each}
                    {#if bf.txPower && !txSteps.includes(bf.txPower)}<option value={bf.txPower}>{Number(bf.txPower).toLocaleString(locale())} dBm</option>{/if}
                  </select>
                </label>
                <p class="muted small">{isSuperMini ? t('The C3 SuperMini has a poorly matched antenna and often does not connect at full power – hence 8.5 dBm by default. “full” only if it works better on this board.') : t('Only on WiFi problems: less transmit power can help boards with a poorly matched antenna (e.g. ESP32-C3 SuperMini, try 8.5 dBm), but can also make it worse. Compare, otherwise keep the default.')}</p>
                <label class="switch"><input type="checkbox" bind:checked={bf.improv} /><span><strong>{t('Set up WiFi via USB')}</strong> (Improv) – {t('after flashing in the browser “Set up WiFi”; the device only listens on the serial port in the first 30 s after start, in safe mode and without WiFi')}</span></label>
                <label class="switch"><input type="checkbox" bind:checked={bf.ap} /><span><strong>{t('WiFi emergency hotspot')}</strong> – {t('if the device cannot find its WiFi, it opens the hotspot “{name}-setup”; enter the WiFi again there on your phone, without recompiling', { name: dev.name })}</span></label>
                {#if bf.ap}
                  <div class="two">
                    <label class="field">{t('Hotspot after (min without WiFi)')}<input type="number" min="1" max="60" bind:value={bf.apAfter} /></label>
                    <label class="field">{t('Hotspot password (secret, at least 8 characters)')}
                      <select bind:value={bf.apPw}><option value="">{t('– choose –')}</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                    </label>
                  </div>
                  <p class="muted small">{@html t('An open hotspot is not possible. Add e.g. <code>ap_password</code> in secrets.yaml. While the hotspot runs, the device keeps looking for its WiFi; once it is back, the hotspot goes off after a minute. The restart without network then only applies after 30 minutes.')}</p>
                {:else}
                  <div class="notice info small">{@html t('Without the hotspot, a changed WiFi password means fetching the device and setting it up again via USB. Recommended: switch it on (needs <code>ap_password</code> in secrets.yaml, at least 8 characters).')}</div>
                {/if}
              {:else}
                <div class="two">
                  <label class="field">Chip
                    <select bind:value={bf.chip}><option value="w5500">W5500</option><option value="w5100s">W5100S</option><option value="enc28j60">ENC28J60</option>{#if isWt32 || bf.chip === 'lan8720'}<option value="lan8720">LAN8720 (WT32-ETH01)</option>{/if}</select>
                  </label>
                  {#if bf.chip !== 'lan8720'}<label class="field">{t('CS pin')}<input type="number" min="0" bind:value={bf.cs} /></label>{/if}
                </div>
                {#if bf.chip === 'lan8720'}
                  <label class="switch"><input type="checkbox" bind:checked={bf.fb} /><span><strong>{t('WiFi as fallback')}</strong> – {t('without LAN (cable pulled, switch off) the device connects to the WiFi; when the LAN is back, it switches back')}</span></label>
                  {#if bf.fb}
                    <div class="two">
                      <label class="field">{t('WiFi name (secret)')}
                        <select bind:value={bf.ssid}><option value="">{t('– choose –')}</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                      </label>
                      <label class="field">{t('WiFi password (secret)')}
                        <select bind:value={bf.wpw}><option value="">{t('no password')}</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                      </label>
                    </div>
                    <label class="field">{t('WiFi after (s without LAN)')}<input type="number" min="5" max="600" bind:value={bf.fbS} /></label>
                  {/if}
                {/if}
              {/if}
            {/if}
          </section>

          {#if dev.blocksRaw && bf.net && !bf.lora && (bf.status || bf.logs || bf.ha || bf.gw)}
            <!-- 1.0: MQTT Standard | anderes – eigener Zugang je Gerät, Passwort nur als Secret -->
            <section>
              <strong>MQTT</strong>
              <div class="row wmode">
                <label class="row"><input type="radio" name="mmode" checked={!mq && !mOwnOpen} onchange={() => (mq ? saveMqtt('default') : (mOwnOpen = false))} /> {t('Default (MQTT for devices)')}</label>
                <label class="row"><input type="radio" name="mmode" checked={!!mq || mOwnOpen} onchange={openOwnMqtt} /> {t('other')}</label>
                {#if mq}<span class="muted small">{mq.host}{mq.port ? `:${mq.port}` : ''}{mq.user ? ` · ${mq.user}` : mq.userSecret ? ` · !secret ${mq.userSecret}` : ''} · {mq.password ? t('password set') : t('no password')}</span>{#if !mOwnOpen}<button type="button" class="flat small" onclick={openOwnMqtt}>{t('change')}</button>{/if}{/if}
              </div>
              {#if mOwnOpen}
                <div class="two">
                  <label class="field">{t('Broker (IP or name)')}<input bind:value={mHost} autocomplete="off" spellcheck="false" /></label>
                  <label class="field">Port<input bind:value={mPort} inputmode="numeric" placeholder="1883" /></label>
                  <label class="field">{t('User')}<input bind:value={mUser} autocomplete="off" spellcheck="false" placeholder={mq?.userSecret ? `!secret ${mq.userSecret}` : ''} /></label>
                  <label class="field">{t('Password')}<input type="password" bind:value={mPw} autocomplete="new-password" placeholder={mq?.password ? t('set – leave empty = unchanged') : t('not set')} /></label>
                </div>
                <div class="row"><span class="muted small grow">{t('Only for this device; the default stays unchanged. Then build and flash again.')}</span><button type="button" class="small" disabled={!mHost.trim()} onclick={() => saveMqtt('own')}>{t('Use this MQTT')}</button></div>
              {/if}
              {#if dev.mqttForeign}<div class="notice info small">{t('Status and logs appear in the app only if the device uses the same broker as the default (Settings → Default credentials).')}</div>{/if}
            </section>
          {/if}

          {#if dev.fqbn?.startsWith('esp32:esp32:')}
            <section>
              <label class="switch"><input type="checkbox" bind:checked={bf.lora} onchange={() => bf.lora && Object.assign(bf, { net: false, status: false, logs: false, time: false, ha: true, gw: false })} /><span>{@html t('<strong>LoRa</strong> – radio instead of network (SX1262, EU868): the HA entities go encrypted to a Sketchyard gateway')}</span></label>
              <label class="switch"><input type="checkbox" bind:checked={bf.gw} onchange={() => bf.gw && Object.assign(bf, { net: true, ha: true, lora: false, sleep: false })} /><span>{@html t('<strong>LoRa gateway</strong> – brings the LoRa devices to the broker; each one appears in Home Assistant as its own device (via this gateway)')}</span></label>
              {#if bf.gw}
                {#each bf.gwDevs as d, i (i)}
                  <div class="gwdev">
                    <label class="field gn">{t('Radio device (name as in the app)')}<input bind:value={d.name} placeholder="tracker" /></label>
                    <label class="field gk">{t('Key (secret, 32 hex digits)')}
                      <select bind:value={d.key}><option value="">{t('– from the device in the app –')}</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                    </label>
                    <button type="button" class="flat small gr" onclick={() => bf.gwDevs.splice(i, 1)}>{t('Remove')}</button>
                  </div>
                {/each}
                {#if bf.gwDevs.length < 16}<button type="button" class="flat small" onclick={() => bf.gwDevs.push({ name: '', key: '' })}>+ {t('Radio device')}</button>{/if}
                <label class="switch"><input type="checkbox" bind:checked={bf.gwNet} /><span>{@html t('<strong>Derived keys</strong> – devices with “network: {gw}” get their key from a network key; they need no entry in the list', { gw: name })}</span></label>
                {#if bf.gwNet}
                  <label class="field">{t('Network key (secret, 32 hex digits)')}
                    <select bind:value={bf.gwNetKey}><option value="">{t('– automatic: {name} –', { name: loraAutoNet })}</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                    {#if !bf.gwNetKey && !secretNames.includes(loraAutoNet)}<span class="muted small">{t('Created with a random value when saving (Settings → Secrets).')}</span>{/if}
                  </label>
                  <p class="muted small">{t('Only the gateway knows the network key; each device gets its own key derived from it. A new network key means: flash the gateway and all these devices again.')}</p>
                {:else if dev.blocksRaw?.lora_gateway}
                  <label class="switch"><input type="checkbox" bind:checked={bf.gwClear} /><span>{@html t('<strong>Clear block list</strong> – once: the next build gets the option; when you flash it, the gateway empties its block list at the first start')}</span></label>
                  {#if bf.gwClear}<p class="warn-text small">{t('Takes effect only when you flash a build with this option. Then all blocked radio devices are accepted again – also a lost or stolen one. Without a network key this is the only way to unblock. Once such a build is flashed or downloaded, the app switches the option off again; tab Firmware marks the builds that carry it.')}</p>{/if}
                {/if}
                {#if dev.blocksRaw?.lora_gateway && loraNet}
                  <div class="loranet">
                    <strong class="small">{t('Radio devices of this gateway')}</strong>
                    {#if loraNet.members.length}
                      <table class="small">
                        <thead><tr><th>{t('Device')}</th><th>{t('Key')}</th><th>{t('Radio ID')}</th><th></th></tr></thead>
                        <tbody>
                          {#each loraNet.members as m (m.devId + m.name)}
                            {@const isBlocked = !!loraNet.blocked?.includes(m.devId)}
                            <tr>
                              <td>{m.name}</td>
                              <td>{m.kind === 'net' ? t('derived') : t('list')}</td>
                              <td><code>{m.devId}</code>{#if isBlocked} <span class="badge warn">{t('blocked')}</span>{/if}</td>
                              <td>
                                {#if isBlocked}<button type="button" class="flat small" disabled={!loraNet.netKey || !loraNet.nonce || unblockWaiting} onclick={() => loraBlock(m.devId, false)}>{t('Unblock')}</button>
                                {:else}<button type="button" class="flat small" disabled={!loraNet.connected} onclick={() => loraBlock(m.devId, true)}>{t('Block')}</button>{/if}
                                {#if m.kind === 'net'}<button type="button" class="flat small" disabled={!loraNet.connected || !loraNet.netKey} onclick={() => loraForget(m.devId)}>{t('Forget')}</button>{/if}
                              </td>
                            </tr>
                          {/each}
                        </tbody>
                      </table>
                    {:else}<p class="muted small">{t('No radio devices yet.')}</p>{/if}
                    {#each (loraNet.blocked ?? []).filter((b) => !loraNet!.members.some((m) => m.devId === b)) as b (b)}
                      <div class="small"><code>{b}</code> <span class="badge warn">{t('blocked')}</span> <button type="button" class="flat small" disabled={!loraNet.netKey || !loraNet.nonce || unblockWaiting} onclick={() => loraBlock(b, false)}>{t('Unblock')}</button></div>
                    {/each}
                    {#if loraNet.unblock}
                      <p class="small" class:warn-text={loraNet.unblock.state !== 'sent'} role="status">
                        {#if loraNet.unblock.state === 'sent'}{t('Unblock {id}: sent, waiting for the gateway’s answer …', { id: loraNet.unblock.devId })}
                        {:else}{t('Unblock {id}: the gateway did not take the attempt (at most one try per minute). Try again after 1 min.', { id: loraNet.unblock.devId })}{/if}
                      </p>
                    {/if}
                    <div class="row">
                      <input class="small" bind:value={blockId} placeholder="1a2b3c4d" maxlength="8" aria-label={t('Radio ID')} />
                      <button type="button" class="flat small" disabled={!loraNet.connected || !/^[0-9a-f]{8}$/.test(blockId)} onclick={() => loraBlock(blockId, true)}>{t('Block')}</button>
                      {#if loraNet.netKey}<button type="button" class="flat small" disabled={!loraNet.connected || !/^[0-9a-f]{8}$/.test(blockId) || loraNet.members.some((m) => m.kind === 'list' && m.devId === blockId)} onclick={() => loraForget(blockId)}>{t('Forget')}</button>{/if}
                      <button type="button" class="flat small" onclick={loadLoraNet}>{t('Refresh')}</button>
                    </div>
                    <p class="muted small">
                      {#if !loraNet.connected}{t('No connection to the broker – blocking is not possible.')}
                      {:else if loraNet.blocked === undefined}{t('The gateway has not reported a block list yet (needs the device library {v}).', { v: '0.17.0' })}
                      {:else}{t('Blocking is stored on the gateway. Unblocking needs the network key and a fresh unlock code from the gateway (at most one try per minute).')}{loraNet.netKey ? ' ' + t('Forget frees the learn slot of a device with derived key; devices from the list cannot be forgotten.') : ''}{/if}
                    </p>
                  </div>
                {/if}
                <p class="muted small">{t('Only ONE gateway per device key. Commands from Home Assistant wait until the device sends next (it listens briefly after each transmission). Without an uplink for 30 min the device shows as unavailable.')}</p>
              {/if}
              {#if bf.lora && (bf.loraNet || loraGws?.some((g) => g.net))}
                <label class="field">{t('Key source')}
                  <select bind:value={bf.loraNet}>
                    <option value="">{t('own key (gateway lists the device)')}</option>
                    {#each loraGws ?? [] as g (g.name)}<option value={g.name} disabled={!g.net && g.name !== bf.loraNet}>{t('derived from gateway {gw}', { gw: g.name })}{g.net ? '' : ' – ' + t('derived keys off')}</option>{/each}
                    {#if bf.loraNet && loraGws && !loraGws.some((g) => g.name === bf.loraNet)}<option value={bf.loraNet}>{bf.loraNet}</option>{/if}
                  </select>
                </label>
              {/if}
              {#if bf.lora && bf.loraNet}
                <div class="two">
                  <label class="field">{t('Power (dBm)')}<input bind:value={bf.loraDbm} inputmode="numeric" placeholder="22" /></label>
                  <label class="field">{t('TCXO (V, 0 = crystal)')}<input bind:value={bf.loraTcxo} inputmode="decimal" placeholder="1.8" /></label>
                </div>
                <p class="muted small">{t('Key and radio values (frequency, spreading factor, bandwidth, coding rate, sync word) come from the gateway; the device needs no entry in its list. Renaming the device changes its key – flash it again then.')}</p>
              {:else if bf.lora || bf.gw}
                <div class="two">
                  {#if bf.lora}
                    <label class="field">{t('Key (secret, 32 hex digits)')}
                      <select bind:value={bf.loraKey}><option value="">{t('– automatic: {name} –', { name: loraAutoKey })}</option>{#each secretNames as s (s)}<option value={s}>{s}</option>{/each}</select>
                      {#if !bf.loraKey && !secretNames.includes(loraAutoKey)}<span class="muted small">{t('Created with a random value when saving (Settings → Secrets).')}</span>{/if}
                    </label>
                  {/if}
                  <label class="field">{t('Frequency (MHz)')}<input bind:value={bf.loraFreq} inputmode="decimal" placeholder="869.525" /></label>
                </div>
                <div class="three">
                  <label class="field">{t('Spreading factor')}
                    <select bind:value={bf.loraSf}><option value="">7</option>{#each ['8', '9', '10', '11', '12'] as v (v)}<option value={v}>{v}</option>{/each}</select>
                  </label>
                  <label class="field">{t('Bandwidth (kHz)')}
                    <select bind:value={bf.loraBw}><option value="">125</option>{#each ['62.5', '250', '500'] as v (v)}<option value={v}>{v}</option>{/each}</select>
                  </label>
                  <label class="field">{t('Power (dBm)')}<input bind:value={bf.loraDbm} inputmode="numeric" placeholder="22" /></label>
                </div>
                <div class="three">
                  <label class="field">Coding rate
                    <select bind:value={bf.loraCr}><option value="">4/6</option>{#each ['4/5', '4/7', '4/8'] as v (v)}<option value={v}>{v}</option>{/each}</select>
                  </label>
                  <label class="field">Sync word<input bind:value={bf.loraSync} placeholder="0x12" /></label>
                  <label class="field">{t('TCXO (V, 0 = crystal)')}<input bind:value={bf.loraTcxo} inputmode="decimal" placeholder="1.8" /></label>
                </div>
                {#if bf.gw}<p class="muted small">{t('Empty = default (Heltec Wireless Tracker). Gateway and devices need the same frequency, spreading factor, bandwidth, coding rate and sync word. The gateway only answers inside EU868 and inside its own airtime budget.')}</p>{:else}<p class="muted small">{t('Empty = default (Heltec Wireless Tracker). Gateway and devices need the same frequency, spreading factor, bandwidth, coding rate and sync word. The device only sends inside EU868 and stops when the airtime budget of the sub-band is used up (869.4–869.65 MHz: 10 %). Replaces the network; status and logs do not go over the radio. Each device needs its own key; the gateway gets the same one.')}</p>{/if}
              {/if}
              {#if bf.lora && loraV2}
                <div class="three">
                  <label class="field">{t('Command reserve (%)')}<input bind:value={bf.loraReserve} inputmode="numeric" placeholder="20" /></label>
                </div>
                <p class="muted small">{t('Share of the airtime budget kept free for answers to commands from Home Assistant (0–50 %, empty = 20). Values wait while only the reserve is left.')}</p>
              {/if}
              {#if bf.lora && loraCmd}
                <div class="three">
                  <label class="field">{t('Ask for commands every (s)')}<input bind:value={bf.loraPoll} inputmode="numeric" placeholder="5" /></label>
                </div>
                <p class="muted small">{t('So often the device asks the gateway for commands from Home Assistant when it sends nothing else (0–3600, empty = 5, 0 = off). Needs device library 1.3.0 on the gateway too. Devices with deep sleep ask once per wake-up.')}</p>
                <label class="switch"><input type="checkbox" bind:checked={bf.loraAssume} /><span>{@html t('<strong>Switches do not jump back</strong> – Home Assistant shows a command as the new state at once, while it is still on its way. Every 5 minutes the device reports the real state. Not for covers and locks.')}</span></label>
              {/if}
              {#if bf.gw && loraCmd}
                <div class="three">
                  <label class="field">{t('Commands valid for (min)')}<input bind:value={bf.gwValid} inputmode="numeric" placeholder="60" /></label>
                </div>
                <p class="muted small">{t('The gateway repeats a command from Home Assistant until the device confirms it, at most this long (0–10080, empty = 60, 0 = without limit). Then it is dropped and counted as lost. A late command still acts – choose a short time for devices where that could be dangerous, e.g. a gate. For devices with deep sleep it must be longer than the sleep time.')}</p>
              {/if}
            </section>
          {/if}

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.ota} /><span><strong>{t('OTA + safe mode')}</strong> – {t('flashing over the network with the password from the definition')}</span></label>
            {#if bf.ota}
              <div class="three">
                {#if !bf.lora}<label class="field">{t('Window (s)')}<input type="number" min="0" bind:value={bf.window} /></label>{/if}
                <label class="field" title={t('Watchdog time in seconds')}>Watchdog s<input type="number" min="2" max="8" bind:value={bf.wdt} /></label>
                <label class="field">{t('Failed starts')}<input type="number" min="1" bind:value={bf.boots} /></label>
              </div>
              {#if !bf.lora}<p class="muted small">{t('After start, {s} s network + OTA only – so flashing works even if your own code hangs. After {n} failed starts in a row: safe mode (own code does not run, OTA and status do). 60 s stable resets the counter.', { s: bf.window, n: bf.boots })}{dev.fqbn?.startsWith('esp32') ? ' ' + t('ESP32: if new firmware crashes before that, the previous one starts.') : ''}</p>{/if}
            {/if}
            <!-- LoRa: Safe-Mode läuft auch ohne ota (dann mit der Standard-Anzahl 3) -->
            {#if bf.lora}<p class="muted small">{t('With LoRa there is no OTA window and no flashing over the network (only USB). After {n} failed starts in a row: safe mode – own code does not run and the radio stays silent; it ends with power off/on or new firmware via USB. 60 s stable resets the counter. Safe mode works even with this block off.', { n: bf.ota ? bf.boots : 3 })}</p>{/if}
          </section>

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.status} disabled={bf.lora} /><span><strong>Status</strong> – {t('running version, uptime, IP, last restart (with location), safe mode → here and in Home Assistant')}</span></label>
            <label class="switch"><input type="checkbox" bind:checked={bf.logs} disabled={bf.lora} /><span><strong>Logs</strong> – <code>node.log(SyLevel::Info, "…")</code> → {t('Serial and live log here')}</span></label>
            {#if bf.logs}
              <label class="field">{t('From level')}
                <select bind:value={bf.level}><option value="debug">Debug</option><option value="info">Info</option><option value="warn">{t('Warning')}</option><option value="error">{t('Error')}</option></select>
              </label>
            {/if}
            {#if bf.status || bf.logs}<p class="muted small">{@html t('Need the broker for devices (<a href="#/settings">Settings</a>).')}</p>{/if}
          </section>

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.ha} /><span>{@html t('<strong>Home Assistant</strong> – own entities from the sketch: <code>HaSensor</code>, <code>HaSwitch</code>, <code>HaNumber</code> … (type <code>ha</code> in the editor → suggestions “HA: create …”)')}</span></label>
            {#if bf.ha}
              <div class="two">
                <label class="field">{t('HA device ID')} <span class="muted small">{t('(empty = sketchyard_…)')}</span>
                  {#if bf.lora && bf.loraNet}
                    <input value={`sketchyard_${dev.name.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`} disabled />
                    <span class="muted small">{t('Fixed for devices with derived key – the gateway enforces this ID.')}</span>
                  {:else}<input bind:value={bf.haDevice} placeholder={t('e.g. heatpump')} title={t('Only when moving from ArduinoHA: ID of the old HA device')} />{/if}
                </label>
                <label class="field">Discovery-Prefix<input bind:value={bf.haPrefix} placeholder="homeassistant" /></label>
              </div>
              <p class="muted small">{t('Entities appear after the OTA window (not in safe mode) on the same HA device as status and firmware. Moving from ArduinoHA: same ID and same keys → HA keeps entities and history.')}</p>
            {/if}
          </section>

          {#if bf.ha && bf.net && !bf.lora}
            <section>
              <strong>{t('Values from Home Assistant')}</strong>
              <p class="muted small">{t('States of existing entities (outdoor temperature, electricity price, sun position …) arrive on the device – nothing to set up in Home Assistant.')}</p>
              <HaValues bind:values={bf.haValues} device={dev.name} libVersion={bf.version || dev.libBundled} />
            </section>
          {/if}

          <section>
            <label class="switch"><input type="checkbox" bind:checked={bf.time} disabled={!bf.net} /><span>{@html t('<strong>Time</strong> – via NTP (otherwise from this app via MQTT), with daylight saving time and sun times: <code>node.time()</code>, <code>node.timeValid()</code>, <code>node.sun()</code>')}</span></label>
            {#if bf.time}
              <div class="two">
                <label class="field">{t('Time zone')}
                  <select bind:value={bf.tz}>
                    <option value="">{t('like this app ({tz})', { tz: timeInfo?.tz ?? '…' })}</option>
                    {#each timeInfo?.zones ?? [] as z (z)}<option value={z}>{z}</option>{/each}
                  </select>
                </label>
                <label class="field">{t('NTP server')} <span class="muted small">{t('(empty = pool.ntp.org, at most two)')}</span>
                  <input bind:value={bf.ntp} placeholder="pool.ntp.org" />
                </label>
              </div>
              <div class="two">
                <label class="field">{t('Latitude (sun times, optional)')}<input bind:value={bf.lat} inputmode="decimal" placeholder={t('e.g. 48.21')} /></label>
                <label class="field">{t('Longitude')}<input bind:value={bf.lon} inputmode="decimal" placeholder={t('e.g. 16.37')} /></label>
              </div>
              {#if timeInfo?.ha && (bf.lat !== String(timeInfo.ha.lat) || bf.lon !== String(timeInfo.ha.lon))}
                <button class="flat small" onclick={() => ((bf.lat = String(timeInfo!.ha!.lat)), (bf.lon = String(timeInfo!.ha!.lon)))}>{t('Take location from Home Assistant')}</button>
              {/if}
              {#if bf.ha}<label class="switch"><input type="checkbox" bind:checked={bf.timeHa} /><span>{t('In HA: diagnostics “Time valid” and “Last time sync”')}</span></label>{/if}
              <p class="muted small">{@html t('Until the clock is set (<code>node.timeValid()</code>), your own switching times should not trigger – the example “Timer switch” shows how. Without network the time stays invalid.')}</p>
            {/if}
          </section>

          {#if sleepOk}
            <section>
              <label class="switch"><input type="checkbox" bind:checked={bf.sleep} disabled={(!bf.net && !bf.lora) || bf.gw} /><span>{@html t('<strong>Deep sleep</strong> – for battery devices: wake up, report, sleep again (<code>node.sleepWhenDone()</code>)')}</span></label>
              {#if bf.sleep}
                <div class="two">
                  <label class="field">{t('Sleep time (s)')} <span class="muted small">{isEsp8266 ? t('(10–10800, 0 = only RST button)') : t('(10–86400, 0 = only wake pin)')}</span><input inputmode="numeric" bind:value={bf.sleepS} placeholder="300" /></label>
                  <label class="field">{t('Awake at most (s)')}<input inputmode="numeric" bind:value={bf.awakeS} placeholder="30" /></label>
                </div>
                {#if !isEsp8266}
                  <div class="two">
                    <label class="field">{t('Wake pin (GPIO, optional)')}<input inputmode="numeric" bind:value={bf.wakePin} placeholder={t('no wake pin')} /></label>
                    {#if bf.wakePin.trim() !== ''}<label class="switch"><input type="checkbox" bind:checked={bf.wakeHigh} /><span>{t('Wakes on HIGH (otherwise LOW)')}</span></label>{/if}
                  </div>
                  {#if isC3C6}<p class="warn-text small">{t('External resistor needed (e.g. 10 kΩ to the idle level).')}</p>{/if}
                {/if}
                <p class="muted small">
                  {isEsp8266
                    ? t('ESP8266: connect GPIO16 (D0) to RST, otherwise the timer cannot wake it. On some boards USB flashing does not work while the bridge is in place – remove it for flashing. A button between RST and GND wakes it at any time.')
                    : t('The wake pin needs a defined level: an external pull resistor – do not rely on the internal one in deep sleep.')}
                  {bf.lora
                    ? t('Over LoRa the gateway keeps commands (also HA buttons) until the device confirms them after waking. Keep the sleep time below 30 min – otherwise the gateway shows the device offline in between.')
                    : t('Updates over the network: the app keeps the device awake until the update is done (at most 15 min). HA buttons only arrive while the device is awake – use switches for commands that must arrive.')}
                </p>
              {/if}
            </section>
          {/if}

          <section>
            <strong>{t('Persist variables')}</strong>
            <label class="field">{t('Save changes at most every (s)')}<input type="number" min="10" max="86400" bind:value={bf.persistS} /></label>
            <p class="muted small">{@html t('Values that survive restart, power loss and updates: <code>Persist&lt;uint32_t&gt; hours("hours", 0);</code> – see example “Operating hours counter”. Changes are saved together at most this often (flash wears out), and always before a planned restart or OTA. A power cut loses at most the last interval.')}</p>
          </section>

          <div class="row">
            <span class="muted small grow">{@html t('Same data as <code>sketchyard:</code> in the YAML definition.')}</span>
            <button class="flat small" disabled={!blocksDirty} onclick={resetBlocks}>{t('Discard')}</button>
            <button class="small" disabled={!blocksDirty} onclick={() => saveBlocks()}>{t('Save')}</button>
          </div>
        {/if}
      {/if}
    {:else if tab === 'libs'}
      <h3>{t('Used (fixed versions)')}</h3>
      {#if !dev.libraries.length}<p class="muted small">{t('None. Libraries of the core (WiFi, Ethernet …) are included automatically.')}</p>{/if}
      {#each dev.libraries as l, i (i)}
        {@const u = updFor(l)}
        <div class="row lib">
          <span class="mono grow">{specLabel(l)}{#if u}{' '}<span class="badge info">{t('{v} available', { v: u.latest })}</span>{/if}</span>
          {#if u}<button class="small" title={t('Sets the new version in the device; it takes effect with the next build.')} onclick={() => updateLib(u)}>{t('Update')}</button>{/if}
          <button class="danger small" onclick={() => removeLib(i)}>{t('Remove')}</button>
        </div>
      {/each}
      {#if hasRegLibs}
        <div class="row">
          <button class="small" disabled={checkingUpd} onclick={checkLibUpdates}>{#if checkingUpd}<span class="spin"></span>{/if}{t('Check for updates')}</button>
          {#if libUpd?.offline}<span class="muted small">{t('No network – local index used.')}</span>{/if}
        </div>
      {/if}
      <h3>{t('From the Arduino registry')}</h3>
      <form class="row" onsubmit={(e) => (e.preventDefault(), search())}>
        <input class="grow" bind:value={q} placeholder={t('e.g. PubSubClient')} />
        <button class="small" disabled={searching}>{#if searching}<span class="spin"></span>{/if}{t('Search')}</button>
      </form>
      {#if results}
        {#if !results.length}<p class="muted small">{t('Nothing found.')}</p>{/if}
        {#each results as r (r.name)}
          <div class="lib reg">
            <div class="row">
              <strong class="grow">{r.name}</strong>
              <select bind:value={pickVer[r.name]}>
                {#each r.versions as v, i (v)}<option value={v} selected={i === 0}>{v}</option>{/each}
              </select>
              <button class="small" onclick={() => addLib(`${r.name}@${pickVer[r.name] ?? r.latest}`)}>+</button>
            </div>
            <div class="muted small">{r.sentence ?? ''}{r.dependencies?.length ? ` · ${t('needs: {list}', { list: r.dependencies.map((d) => d.name).join(', ') })}` : ''}</div>
          </div>
        {/each}
      {/if}
      <h3>{t('Own libraries')}</h3>
      <p class="muted small">{@html t('Add a folder, ZIP or Git under <a href="#/libraries">Libraries</a>.')}</p>
      {#each own ?? [] as o (o.kind + o.id)}
        <div class="row lib"><span class="badge">{o.kind}</span><span class="mono grow">{o.id}</span><button class="small" onclick={() => addLib(o.spec)}>+</button></div>
      {/each}
    {:else if tab === 'fw'}
      <h3>{t('Firmware versions')} <span class="muted small">{t('(the last 5, the flashed one always)')}</span></h3>
      {#if !fws.length}<p class="muted small">{t('None yet – “Build” creates the first one.')}</p>{/if}
      {#each fws as f (f.id)}
        <div class="fw" class:cur={f.flashed}>
          <div class="row">
            <strong>{fwDate(f.id)}</strong>
            {#if f.version}<span class="mono">v{f.version}</span>{/if}
            {#if f.flashed}<span class="badge ok">{t('last flashed')}</span>{/if}
            {#if f.clearBlocks}<span class="badge warn" title={t('This firmware empties the gateway’s block list once at its first start.')}>{t('clears block list')}</span>{/if}
            <span class="grow"></span>
            {#if dev.ota}
              {#if f.problems.length}<span class="badge warn" title={f.problems.join('\n')}>{t('not via OTA')}</span>
              {:else}<button class="small flat" onclick={() => ota(f)} disabled={!otaAddr(dev) || busyFlash} title={f.flashed ? '' : t('Flash this version (also rollback)')}>OTA</button>{/if}
            {/if}
            {#if usbOpen && usbWay === 'server'}<button class="small flat" onclick={() => usb(f)} disabled={!usbPort || busyFlash}>USB</button>
            {:else}<button class="small flat" onclick={() => (usbFwId = f.id === fws[0]?.id ? undefined : f.id)} title={t('This version via USB (below)')}>USB</button>{/if}
          </div>
          <div class="muted small">
            {fmtBytes(f.flashBytes)}{f.flashMax ? ` (${Math.round((100 * (f.flashBytes ?? 0)) / f.flashMax)} %)` : ''} · RAM {fmtBytes(f.ramBytes)} · Core {f.core.split('@')[1]} ·
            {#each f.files.filter((x) => !x.endsWith('.elf')) as file (file)}<a href="api/devices/{enc(name)}/firmware/{f.id}/{file}?dl=1" download>{file.replace('firmware', '')}</a>{' '}{/each}
          </div>
        </div>
      {/each}

      <h3>{t('Flash via USB')} <span class="muted small">{usbFwId ? t('version {date}', { date: fwDate(usbFwId) }) : t('newest version')}</span></h3>
      <p class="muted small">{t('For the first installation, boards without OTA or when OTA no longer works.')}</p>
      {#if serverLocal}
        <div class="seg">
          <button class:on={usbWay === 'browser'} onclick={() => (usbWay = 'browser')} title={t('Board is plugged into the computer with this browser')}>{t('Via the browser')}</button>
          <button class:on={usbWay === 'server'} onclick={() => (usbWay = 'server')} title={t('Board is plugged into the computer Sketchyard runs on')}>{t('On the server computer')}</button>
        </div>
      {/if}
      {#if !fws.length}
        <p class="muted small">{t('Build first.')}</p>
      {:else if usbWay === 'browser' || !serverLocal}
        {#key usbFwId}<UsbFlash device={name} fwId={usbFwId} {onjob} ondone={onchanged} />{/key}
      {:else if !usbOpen}
        <p class="muted small">{t('Plug the board via USB into the computer Sketchyard runs on (here: {host}).', { host: serverHost })}</p>
        <button class="small flat" onclick={() => ((usbOpen = true), loadPorts())}>{t('Search ports …')}</button>
      {:else}
        {#if ports === null}<p class="muted small"><span class="spin"></span> {t('Searching …')}</p>
        {:else if !ports.length}<p class="muted small">{t('No serial port found. Check the data cable and driver.')}</p>
        {:else}
          <select bind:value={usbPort} style="width:100%">
            <option value="" disabled>{t('– choose port –')}</option>
            {#each ports as p (p.address)}<option value={p.address}>{p.label} – {p.board ?? p.chip ?? t('no USB ID')}</option>{/each}
          </select>
        {/if}
        <div class="row">
          <button class="flat small" onclick={loadPorts}>{t('Search again')}</button><span class="grow"></span>
          <button class="small" disabled={!usbPort || !fws.length || busyFlash} onclick={() => usb()}>{t('Flash newest via USB')}</button>
        </div>
      {/if}
      <details ontoggle={extOpen}>
        <summary class="small">{t('Extension board (sy-ext)')}</summary>
        {#if !extInfo}<p class="muted small"><span class="spin"></span></p>
        {:else}
          <p class="muted small">{t('Firmware {version} for Arduino Nano, Uno, Pro Mini or Mega. Needs the Optiboot bootloader (Nano: “ATmega328P”, not “Old Bootloader”). Unplug the wire at D0 (RX) while flashing.', { version: extInfo.version })}</p>
          <select bind:value={extBoard} style="width:100%">
            {#each extInfo.boards as b (b.id)}<option value={b.id}>{b.title}</option>{/each}
          </select>
          <div class="row">
            <a class="small" href={`api/ext-firmware/${enc(extInfo.boards.find((x) => x.id === extBoard)?.file ?? '')}`} download>{t('Download HEX')}</a><span class="grow"></span>
            {#if serverLocal && usbWay === 'server' && usbOpen}
              <button class="small" disabled={!usbPort || busyFlash} onclick={extFlash}>{t('Flash extension board')}</button>
            {/if}
          </div>
        {/if}
      </details>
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
    gap: 0;
  }
  .small-tabs button {
    background: none;
    color: var(--text2);
    border-radius: 0;
    border-bottom: 2px solid transparent;
    /* knapp gehalten: alle 6 Reiter passen auch auf Deutsch in die Standardbreite 420 px */
    padding: 9px 6px;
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
  .small-tabs button.info {
    border-bottom: none;
    font-size: 15px;
    padding: 6px 8px;
  }
  /* Handy (390 px): Reiter etwas enger, damit das ⓘ nicht allein in eine zweite Zeile rutscht */
  @media (max-width: 700px) {
    .small-tabs button {
      padding: 9px 4px;
      font-size: 12px;
      min-width: 0;
    }
    .small-tabs button.info {
      padding: 6px 5px;
      min-width: 28px;
    }
  }
  @media (max-width: 420px) {
    .small-tabs button { padding: 9px 2px; font-size: 11.5px; }
    .small-tabs button.info { padding: 6px 3px; min-width: 24px; }
  }
  .tabhelp {
    margin: 0;
    padding: 6px 12px;
    border-bottom: 1px solid var(--divider);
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
    flex-shrink: 0; /* sonst staucht .body mehrzeiligen Text (360 px) */
    gap: 10px;
    align-items: flex-start;
  }
  .three {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
    gap: 8px;
  }
  /* Funkgerät am Gateway: Name oben, Schlüssel + Entfernen darunter (passt auch bei 390 px) */
  .gwdev {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: 'n n' 'k r';
    gap: 6px 8px;
    align-items: end;
    padding: 6px 0 8px;
    border-bottom: 1px solid var(--divider);
  }
  .gwdev .gn {
    grid-area: n;
  }
  .gwdev .gk {
    grid-area: k;
    min-width: 0;
  }
  .gwdev .gr {
    grid-area: r;
  }
  /* A31: Netz des Gateways – Tabelle scrollt auf schmalen Schirmen */
  .loranet {
    margin: 10px 0;
    overflow-x: auto;
  }
  .loranet table {
    width: 100%;
    border-collapse: collapse;
    margin: 4px 0;
  }
  .loranet th,
  .loranet td {
    text-align: left;
    padding: 3px 6px 3px 0;
    border-bottom: 1px solid var(--divider);
  }
  .loranet .row input {
    width: 9em;
  }
  .gwdev select,
  .gwdev input {
    min-width: 0;
    width: 100%;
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
