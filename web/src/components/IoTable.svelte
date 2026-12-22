<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script module lang="ts">
  import type { BoardData } from './BoardImage.svelte';
  export interface IoRow {
    name: string;
    pin: number | null;
    type: string;
    label?: string;
    pull?: string;
    invert?: boolean;
    debounce_ms?: number;
    long_ms?: number;
    multi_ms?: number;
    active?: string;
    start?: string;
    interlock?: string;
    pause_ms?: number;
    max_on_s?: number;
    freq?: number;
    scale?: [number, number, number, number];
    /** Analog: in mV lesen (ESP32, ab Bibliothek 0.16.0) */
    mv?: boolean;
    filter?: number;
    interval_ms?: number;
    unit?: string;
    precision?: number;
    /** A33: Totband / höchstens alle s senden (Zahlenwerte in HA, ab Bibliothek 0.20.0) */
    deadband?: number;
    min_interval?: number;
    per_unit?: number;
    lockout_ms?: number;
    keep?: boolean;
    save_min?: number;
    pin2?: number;
    address?: number;
    index?: number;
    rom?: string;
    offset?: number;
    ha?: boolean;
    ha_as?: string;
    device_class?: string;
    icon?: string;
    override?: boolean;
    settle_ms?: number;
    factor?: number;
    baud?: number;
    power?: string;
    pins?: Record<string, number | undefined>;
    panel?: string;
    rotation?: number;
    text_size?: number;
    width?: number;
    height?: number;
    button?: string;
    /** Port-Expander-Kanal: Name der Expander-Zeile, pin = Kanal (0–7) statt GPIO */
    exp?: string;
  }
  export interface BoardPin {
    gpio: number;
    label: string;
    caps: string[];
    adc?: string;
    adc2?: boolean;
    bus?: string;
    strap?: string;
    warn?: string;
    error?: string;
    note?: string;
    onboard?: string;
    /** Hardware-Profil: fest verbaut */
    fixed?: string;
    /** Hardware-Profil: am Modul nicht herausgeführt */
    absent?: string;
  }
  export interface IoIssue {
    row: number;
    level: 'error' | 'warn';
    code: string;
    text: string;
  }
  interface IoData {
    items: IoRow[];
    chip: string;
    board: (BoardData & { adcMax: number; a0Max?: number; pins: BoardPin[] }) | null;
    issues: IoIssue[];
    ha: boolean;
    withLib: boolean;
    blocks: boolean;
    /** Geräte-Bibliothek dieses Geräts (null = ohne Bausteine) */
    libVersion: string | null;
    /** LoRa-Gerät: Vorschläge für Totband/Mindestabstand (grau, nicht gesetzt) */
    lora?: boolean;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { get, put, enc, wiringUrl } from '../lib/api';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { ioText as T } from '../lib/texts';
  import BoardImage from './BoardImage.svelte';
  import AnalogTemplate, { type AnalogFill } from './AnalogTemplate.svelte';
  import { ANALOG_MV_MIN_LIB, verLess } from '../lib/analogcalc';
  import { fits, pinMarks, rowUses } from '../lib/iomarks';
  import { loadModules, modOf, modules, groupIds, isI2c, i2cAddr, extraPins, hasHa, refsOf, pinSpec, txt, isPinless, type ExtPin } from '../lib/modules.svelte';
  import { t } from '../lib/i18n.svelte';
  import { pendingSaves, unsaved, ioFocus, type SaveProblem, type SaveResult } from '../lib/pending';

  let { device, onchanged }: { device: string; onchanged: () => Promise<void> | void } = $props();

  // Arten, Gruppen, Pins, I2C-Adressen, HA ja/nein aus den Modul-Manifesten (modules.svelte.ts);
  // Formulare und Texte der eingebauten Arten bleiben hier bzw. in texts.ts
  const SENSORS = ['ds18b20', 'dht22', 'bme280', 'bmp280', 'sht3x'];
  const DISPLAYS = ['st7735', 'ssd1306'];
  const PANELS = ['mini160x80_plugin', 'mini160x80', 'greentab', 'redtab', 'blacktab', 'greentab128'];
  const OUT = ['output', 'relay'];
  const QUICK = ['relay', 'button', 'ds18b20'];
  /** Arten mit eigenem Formular und Texten; alle anderen bekommen das allgemeine Formular aus dem Manifest */
  // PCF8574: Titel/Hinweis/Aufrufe in texts.ts (Doku-Seite), Felder aber aus dem Manifest
  const KNOWN = new Set(Object.keys(T.types).filter((x) => x !== 'pcf8574'));
  // „(eigenes Modul)“ nur bei lokal/Git; mitgelieferte (device-lib/modules) heißen wie eingebaute
  const typeTitle = (ty: string) => T.types[ty] ?? (txt(modOf(ty)?.title) || ty) + (modOf(ty)?.own === true ? ' ' + t('(own module)') : '');
  /** Art läuft auf diesem Board nicht (Manifest families) – in der Auswahl „Hinzufügen“ gesperrt */
  const offBoard = (ty: string) => {
    const f = modOf(ty)?.families;
    return !!f && !!data?.board && !f.includes(data.board.family);
  };
  const typeHelp = (ty: string) => T.typeHelp[ty] ?? txt(modOf(ty)?.help);
  /** Zeile als Feld-Sammlung (eigene Felder neuer Module) */
  const bag = (r: IoRow) => r as unknown as Record<string, unknown>;
  const groups = $derived({ basic: groupIds('basic'), sensor: groupIds('sensor'), hardware: groupIds('hardware') });
  let data = $state<IoData | null>(null);
  let rows = $state<IoRow[]>([]);
  let base = $state('[]');
  let open = $state<Record<number, boolean>>({});
  /** Zeile, für die der Vorlagen-Dialog (Analog) offen ist */
  let tplRow = $state<number | null>(null);
  function applyTemplate(f: AnalogFill) {
    const r = rows[tplRow!];
    r.scale = f.scale;
    r.unit = f.unit;
    r.device_class = f.device_class;
    r.precision = f.precision;
    if (f.filter !== undefined) r.filter = f.filter;
    if (f.mv) r.mv = true;
    else delete r.mv;
    tplRow = null;
  }
  const mvOk = $derived(!!data?.libVersion && !verLess(data.libVersion, ANALOG_MV_MIN_LIB));
  const dirty = $derived(JSON.stringify(rows) !== base);

  async function load() {
    // Modul-Manifeste mit laden: Auswahl, Pin-Regeln und Felder hängen daran
    const d = await tryDo(async () => (await Promise.all([get<IoData>(`api/devices/${enc(device)}/io`), loadModules()]))[0]);
    if (!d) return;
    data = d;
    rows = d.items.map((r) => ({ ...r }));
    base = JSON.stringify(rows);
    // Sprung aus dem Installieren-Dialog (Tabelle war nicht offen)
    const q = ioFocus.req;
    if (q && q.device === device) {
      ioFocus.req = null;
      void goTo(q.row, q.field);
    }
  }

  // ---- Vorgabenamen (TEMP1, RELAIS1 …) und Sprung zum fehlerhaften Feld (A15 M1)
  function prefix(type: string): string {
    const p: Record<string, string> = {
      relay: t('RELAY'),
      button: t('BUTTON'),
      input: t('INPUT'),
      output: t('OUTPUT'),
      pulse: t('COUNTER'),
      battery: t('BATTERY'),
      power: t('POWER'),
      gnss: 'GPS',
      st7735: 'DISPLAY',
      ssd1306: 'DISPLAY',
      pcf8574: 'EXP',
    };
    return p[type] ?? (SENSORS.includes(type) ? 'TEMP' : type.toUpperCase().replace(/[^A-Z0-9_]/g, ''));
  }
  /** Präfix mit Ziffer am Ende bekommt einen Trenner: LD2410_1 statt LD24101 */
  const stem = (type: string) => (/\d$/.test(prefix(type)) ? `${prefix(type)}_` : prefix(type));
  function uniqueName(type: string, self?: IoRow): string {
    const pre = stem(type);
    let n = 1;
    while (rows.some((r) => r !== self && r.name === `${pre}${n}`)) n++;
    return `${pre}${n}`;
  }
  const NAME_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
  let fieldErr = $state<{ row: number; field: 'name' | 'pin' } | null>(null);
  async function goTo(row: number, field: 'name' | 'pin') {
    if (row < 0 || row >= rows.length) {
      document.getElementById(`io-top-${device}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return;
    }
    open[row] = true;
    fieldErr = { row, field };
    await tick();
    const el = document.getElementById(`io-row-${device}-${row}`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.querySelector<HTMLElement>(field === 'name' ? 'input.name' : '.pin select')?.focus({ preventScroll: true });
  }
  type Problem = SaveProblem & { saved?: boolean };
  const prob = (row: number, field: 'name' | 'pin', text: string, saved = false): Problem => ({ text, saved, go: () => void goTo(row, field) });
  /** Was der Server sicher ablehnt, gleich hier prüfen (Name leer/ungültig/doppelt, Pin fehlt). */
  function localProblem(): Problem | null {
    for (const [i, r] of rows.entries()) {
      if (!r.name) return prob(i, 'name', t('Row {n}: name missing', { n: i + 1 }));
      if (!NAME_RE.test(r.name)) return prob(i, 'name', `${r.name}: ${t('name must start with a letter (A–Z, 0–9, _)')}`);
      if (rows.findIndex((x) => x.name === r.name) !== i) return prob(i, 'name', `${r.name}: ${t('name used twice')}`);
      if (r.pin === null && !isPinless(r.type)) return prob(i, 'pin', T.pinMissing(r.name));
    }
    return null;
  }
  /** Erster Fehler der Server-Prüfung (Pins, Adressen, Board) */
  function firstError(saved = false): Problem | null {
    const e = (data?.issues ?? []).find((x) => x.level === 'error');
    if (!e) return null;
    return prob(e.row, 'pin', e.row >= 0 ? `${rows[e.row]?.name ?? '?'}: ${e.text}` : e.text, saved);
  }
  void load();

  const pins = $derived(data?.board?.pins ?? []);
  const pinOf = (g: number | null) => pins.find((p) => p.gpio === g);
  function pinText(p: BoardPin, row: number): string {
    const used = rows.findIndex((r, i) => i !== row && rowUses(r, p.gpio));
    const adc2 = p.adc2 && data?.board?.family?.startsWith('esp32') && rows[row]?.type === 'analog' ? T.pinHint.adc2 : '';
    const tags = [p.adc, adc2, p.onboard ? `${T.pinHint.busy}: ${p.onboard}` : '', p.fixed ? `${t('built in')}: ${p.fixed}` : '', p.absent ?? '', used >= 0 ? `${T.pinHint.busy}: ${rows[used].name || '?'}` : '', p.strap ? T.pinHint.strap : '', p.error ?? ''].filter(Boolean);
    return `${p.label}${tags.length ? ` – ${tags.join(', ')}` : ''}`;
  }
  // ---- Port-Expander (PCF8574): Kanäle als weitere Pins für Ein-/Ausgang, Taster, Relais
  const expRows = $derived(rows.filter((x) => !!modOf(x.type)?.expander && NAME_RE.test(x.name)));
  const onExp = (ty: string) => !!modOf(ty)?.onExp;
  // ---- Erweiterungsboard (A34, sy_ext): Kanal = Arduino-Pin, Name D5/A0, Fähigkeit je Board
  const onExt = (ty: string) => !!modOf(ty)?.onExt || !!modOf(ty)?.extOnly;
  const extOnly = (ty: string) => !!modOf(ty)?.extOnly;
  const extBoard = (e: IoRow) => modOf(e.type)?.ext?.[String(param(e, 'board') ?? 'nano')] ?? modOf(e.type)?.ext?.nano;
  const isExtRow = (e: IoRow | undefined) => !!e && !!modOf(e.type)?.ext;
  /** Expander-Zeilen, die für diese Art Kanäle anbieten (PWM/Analog nur am Erweiterungsboard) */
  const expFor = (ty: string) => expRows.filter((e) => (isExtRow(e) ? onExp(ty) || onExt(ty) : onExp(ty)));
  /** Kanäle einer Expander-Zeile für eine Art: [Kanal, Anzeige] */
  function channels(e: IoRow, ty: string): [number, string][] {
    const b = isExtRow(e) ? extBoard(e) : undefined;
    if (!b) return Array.from({ length: modOf(e.type)?.expander ?? 0 }, (_, ch) => [ch, String(ch)]);
    const ok = ty === 'pwm' ? (p: ExtPin) => !!p.pwm : ty === 'analog' ? (p: ExtPin) => !!p.adc : (p: ExtPin) => !p.adcOnly;
    return b.pins.filter(ok).map((p) => [p.n, p.label]);
  }
  /** PWM am Erweiterungsboard ist immer aktiv high */
  function extFix(r: IoRow) {
    if (r.type === 'pwm' && isExtRow(rows.find((x) => x.name === r.exp))) r.active = 'high';
  }
  /** Wert der Pin-Auswahl: GPIO-Nummer oder „EXP.3“ */
  const pinValue = (r: IoRow) => (r.exp ? `${r.exp}.${r.pin}` : r.pin === null ? '' : String(r.pin));
  function expText(e: IoRow, ch: number, label: string, row: number): string {
    const used = rows.findIndex((x, i) => i !== row && x.exp === e.name && (x.pin === ch || x.pin2 === ch || Object.values(x.pins ?? {}).includes(ch)));
    return `${e.name}.${label}${used >= 0 ? ` – ${T.pinHint.busy}: ${rows[used].name || '?'}` : ''}`;
  }
  function setPin(r: IoRow, v: string) {
    const m = /^([A-Z][A-Z0-9_]*)\.(\d+)$/.exec(v);
    if (m) {
      r.exp = m[1];
      r.pin = Number(m[2]);
      if (r.pull === 'down') delete r.pull;
      extFix(r);
    } else {
      delete r.exp;
      r.pin = Number(v);
    }
  }
  /** Expander-Zeile umbenannt: Kanäle folgen */
  function rename(r: IoRow, v: string) {
    const old = r.name;
    r.name = v;
    if (old && modOf(r.type)?.expander) for (const x of rows) if (x.exp === old) x.exp = v;
  }
  function freePin(type: string, not?: number | null): number | null {
    const p = pins.find((x) => fits(x, type) && x.gpio !== not && !x.strap && !x.warn && !x.onboard && !x.fixed && !x.absent && !rows.some((r) => rowUses(r, x.gpio)));
    return p?.gpio ?? null;
  }
  /** Neue Zeile: erst die Art, dann der nächste freie passende Pin; HA-Haken an (B1), Zeile in Sicht (B5). */
  async function addRow(type: string) {
    rows.push({ name: uniqueName(type), pin: null, type, ha: true });
    const r = rows[rows.length - 1];
    setType(r, type);
    if (r.pin === null && !isPinless(type) && !extOnly(type)) r.pin = freePin(type);
    const i = rows.length - 1;
    open[i] = true;
    await tick();
    const el = document.getElementById(`io-row-${device}-${i}`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // Vorgabename markiert: gleich überschreiben (M1)
    const inp = el?.querySelector<HTMLInputElement>('input.name');
    inp?.focus({ preventScroll: true });
    inp?.select();
  }
  function removeRow(i: number) {
    const n = rows[i].name;
    rows.splice(i, 1);
    for (const r of rows) if (r.interlock === n) delete r.interlock;
    // Expander entfernt: seine Kanäle brauchen einen neuen Pin
    for (const r of rows)
      if (r.exp === n) {
        delete r.exp;
        r.pin = null;
      }
    open = {};
  }
  function setType(r: IoRow, t: string) {
    // Vorgabename der alten Art folgt der neuen Art (RELAIS1 → TASTER1); eigene Namen bleiben
    if (r.type !== t && new RegExp(`^(${prefix(r.type)}|${stem(r.type)})\\d+$`).test(r.name)) r.name = uniqueName(t, r);
    const wasExp = !!modOf(r.type)?.expander;
    r.type = t;
    // Kanal am Expander nur bei Arten, die das können; sonst wieder ein GPIO
    const target = r.exp ? rows.find((x) => x.name === r.exp) : undefined;
    if (r.exp && (!(onExp(t) || (onExt(t) && isExtRow(target))) || (target && !channels(target, t).some(([ch]) => ch === r.pin)))) {
      delete r.exp;
      r.pin = null;
    }
    extFix(r);
    // war Expander, ist es nicht mehr: seine Kanäle brauchen einen neuen Pin
    if (wasExp && !modOf(t)?.expander)
      for (const x of rows)
        if (x.exp === r.name) {
          delete x.exp;
          x.pin = freePin(x.type);
        }
    const p = pinOf(r.pin);
    // Netz-Module (Modbus TCP …): kein Pin
    if (isPinless(t)) {
      r.pin = null;
      delete r.pin2;
    } else if (r.exp) {
      // Kanal bleibt
    } else if (extOnly(t)) {
      // nur am Erweiterungsboard: erstes Board, erster freier Kanal
      const e = expRows.find((x) => isExtRow(x));
      const used = (ch: number) => rows.some((x) => x !== r && x.exp === e?.name && (x.pin === ch || x.pin2 === ch || Object.values(x.pins ?? {}).includes(ch)));
      const ch = e ? channels(e, t).find(([c]) => !used(c))?.[0] : undefined;
      if (e && ch !== undefined) {
        r.exp = e.name;
        r.pin = ch;
      } else r.pin = null;
    } else if (!p || !fits(p, t)) r.pin = freePin(t);
    if (!OUT.includes(t)) {
      delete r.interlock;
      delete r.max_on_s;
    }
    if (isI2c(t)) {
      // vorhandenen I2C-Bus der Tabelle mitbenutzen
      const bus = rows.find((x) => x !== r && isI2c(x.type) && x.pin2 !== undefined);
      if (bus) {
        r.pin = bus.pin;
        r.pin2 = bus.pin2;
      } else if (r.pin2 === undefined) r.pin2 = freePin(t, r.pin) ?? undefined;
      // freie Adresse am selben Bus vorschlagen
      const adr = i2cAddr(t);
      const taken = rows.filter((x) => x !== r && isI2c(x.type) && x.pin === r.pin && x.pin2 === r.pin2).map((x) => x.address ?? i2cAddr(x.type)[0]);
      const cur = r.address !== undefined && adr.includes(r.address) ? r.address : adr[0];
      const free = taken.includes(cur) ? adr.find((a) => !taken.includes(a)) : cur;
      if (free === undefined || free === adr[0]) delete r.address;
      else r.address = free;
    } else {
      // Zweit-Pin nur, wo das Manifest einen hat (Akku: Teiler, GPS: TX)
      if (!pinSpec(t, 'pin2')) delete r.pin2;
      delete r.address;
    }
    if (t !== 'ds18b20') {
      delete r.index;
      delete r.rom;
    }
    // Felder der neuen Arten nur, wo sie gelten
    const extra = extraPins(t);
    if (r.pins) for (const k of Object.keys(r.pins)) if (!extra.includes(k)) delete r.pins[k];
    if (!extra.length) delete r.pins;
    if (!DISPLAYS.includes(t)) for (const k of ['panel', 'rotation', 'text_size', 'width', 'height'] as const) delete r[k];
    const refs = refsOf(t);
    if (!refs.includes('power')) delete r.power;
    if (!refs.includes('button')) delete r.button;
    if (t !== 'battery') delete r.factor;
    if (t !== 'gnss') delete r.baud;
    if (t !== 'power') delete r.settle_ms;
    if (!hasHa(t)) delete r.ha;
    // eigene Felder (params) anderer Module entfernen
    const own = modOf(t)?.params ?? {};
    for (const m of modules.list) for (const k of Object.keys(m.params ?? {})) if (!(k in own)) delete bag(r)[k];
    // Display/GPS: vorhandene Versorgung und (Display) Taster gleich eintragen
    const pw = rows.find((x) => x.type === 'power' && x.name);
    if (refs.includes('power') && pw && !r.power) r.power = pw.name;
    const bt = rows.find((x) => x.type === 'button' && x.name);
    if (refs.includes('button') && bt && !r.button) r.button = bt.name;
  }
  /** Zusatz-Pin setzen/entfernen */
  function setExtra(r: IoRow, k: string, v: string) {
    const p = { ...(r.pins ?? {}) };
    if (v === '') delete p[k];
    else p[k] = Number(v);
    r.pins = Object.keys(p).length ? p : undefined;
  }
  /** Leere Zahlenfelder entfernen, Verriegelung beidseitig eintragen. */
  function cleaned(): IoRow[] {
    const out = rows.map((r) => {
      const c: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) if (v !== undefined && v !== null && v !== '' && !(typeof v === 'number' && Number.isNaN(v))) c[k] = v;
      return c as unknown as IoRow;
    });
    for (const r of out) if (r.interlock) {
      const p = out.find((x) => x.name === r.interlock);
      if (p && !p.interlock) p.interlock = r.name;
    }
    return out;
  }
  /** Speichern; liefert true oder das erste Problem (Text + Sprung zum Feld). */
  async function save(): Promise<SaveResult> {
    const lp = localProblem();
    if (lp) return lp;
    if (!dirty) return firstError(true) ?? true;
    let r: { issues: IoIssue[]; addedLibs?: string[]; removedLibs?: string[] };
    try {
      r = await put(`api/devices/${enc(device)}/io`, { io: cleaned() });
    } catch (e) {
      // Struktur-Prüfung des Servers: „io-Zeile N (NAME): …“ → Zeile N, Namensfeld
      const msg = (e as Error).message;
      const n = Number(msg.match(/\d+/)?.[0] ?? 0) - 1;
      return prob(n, 'name', msg);
    }
    const errs = r.issues.filter((i) => i.level === 'error').length;
    toast(errs ? T.savedIssues(errs) : r.addedLibs?.length ? T.savedLibs(r.addedLibs) : r.removedLibs?.length ? T.savedLibsRemoved(r.removedLibs) : T.saved, !!errs);
    await onchanged();
    await load();
    return firstError(true) ?? true;
  }
  /** Knopf „Speichern“: Problem als Meldung und gleich zum Feld */
  async function saveClick() {
    const r = await save();
    if (r === true) return;
    if (!(r as Problem).saved) toast(r.text, true);
    r.go();
  }
  const hasErr = $derived((data?.issues ?? []).some((x) => x.level === 'error'));
  // „Installieren“ speichert eine geänderte Pin-Tabelle vor dem Bau mit (A15) und hält bei Prüffehlern an (M1)
  $effect(() => {
    if (!dirty && !hasErr) return;
    const key = `io:${device}`;
    pendingSaves.set(key, save);
    return () => pendingSaves.delete(key);
  });
  // Reiter-/Seitenwechsel mit ungespeicherten Zeilen nur nach Rückfrage (M2)
  $effect(() => {
    if (!dirty) return;
    const key = `io:${device}`;
    unsaved.set(key, save);
    return () => unsaved.delete(key);
  });
  const issuesFor = (i: number) => (dirty ? [] : (data?.issues ?? []).filter((x) => x.row === i));
  const global = $derived((data?.issues ?? []).filter((x) => x.row < 0));

  // ---- Board-Bild: belegte Pins mit Namen und Prüfergebnis (Server-Prüfung + dieselben Regeln wie die Auswahl)
  let sel = $state<number | null>(null);
  let showImg = $state(localStorage.getItem('sketchyard.ioimg') !== '0');
  $effect(() => localStorage.setItem('sketchyard.ioimg', showImg ? '1' : '0'));
  const marks = $derived(pinMarks(rows, pins, dirty ? [] : (data?.issues ?? []), data?.board?.family, data?.ha ?? true));
  function onPin(g: number) {
    sel = g;
    const i = rows.findIndex((r) => rowUses(r, g));
    if (i >= 0) {
      open[i] = true;
      document.getElementById(`io-row-${device}-${i}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    const p = pinOf(g);
    const type = p && ['relay', 'input', 'analog', 'pwm'].find((x) => fits(p, x));
    if (!p || !type) return toast(`${p?.label ?? `GPIO${g}`}: ${p?.error ?? t('cannot be used here')}`, true);
    rows.push({ name: uniqueName(type), pin: g, type, ha: true });
    open[rows.length - 1] = true;
  }
  /** Code-Hinweis eines neuen Moduls aus seinen Aufrufen (Manifest calls) */
  const callsHint = (r: IoRow) => {
    const c = modOf(r.type)?.calls ?? [];
    return c.length ? `io.${r.name}${c.map((x) => x.code).join('  ')}` : `io.${r.name}`;
  };
  // eigene Felder (params) neuer Module
  const param = (r: IoRow, k: string) => bag(r)[k];
  const setParam = (r: IoRow, k: string, v: unknown) => {
    if (v === undefined || v === '') delete bag(r)[k];
    else bag(r)[k] = v;
  };
  const codeHint = (r: IoRow) =>
    r.type === 'pcf8574'
      ? `io.${r.name}.online()  .port()  –  ${T.colPin}: ${r.name}.0–${(modOf(r.type)?.expander ?? 8) - 1}`
      : !KNOWN.has(r.type)
      ? callsHint(r)
      : r.type === 'power'
      ? `io.${r.name}.on()  .off()  .ready()`
      : r.type === 'battery'
      ? `io.${r.name}.volts()  .percent()`
      : r.type === 'gnss'
      ? `io.${r.name}.valid()  .lat()  .lon()  .altitude()  .satellites()`
      : DISPLAYS.includes(r.type)
      ? `io.${r.name}.line(0, "Akku %.2f V", v)  .value(1, "Sat", n, 0)  .page()`
      : SENSORS.includes(r.type)
      ? `io.${r.name}.temperature()${['dht22', 'bme280', 'sht3x'].includes(r.type) ? '  .humidity()' : ''}${['bme280', 'bmp280'].includes(r.type) ? '  .pressure()' : ''}  .ok()`
      : r.type === 'button'
      ? `io.${r.name}.clicked()  .longPressed()  .isOn()`
      : r.type === 'input'
        ? `io.${r.name}.isOn()  .rose()  .fell()`
        : r.type === 'analog'
          ? `io.${r.name}.value()  .raw()`
          : r.type === 'pulse'
            ? `io.${r.name}.total()  .perHour()  .count()`
            : r.type === 'pwm'
              ? `io.${r.name}.set(50)  .on()  .off()  .value()`
              : `io.${r.name}.on()  .off()  .toggle()  .isOn()`;
  const numIn = (e: Event) => {
    const v = (e.target as HTMLInputElement).value.trim().replace(',', '.');
    return v === '' ? undefined : Number(v);
  };
</script>

{#if !data}
  <p class="muted small"><span class="spin"></span></p>
{:else}
  <p class="muted small" id="io-top-{device}">{T.intro} <code>io.NAME.on()</code>, <code>io.NAME.isOn()</code> … {T.introRaw} <code>digitalRead(NAME)</code>.</p>
  {#if !data.board}<div class="notice err small">{T.noBoard}</div>{/if}
  {#if data.board && !data.blocks && data.withLib && rows.length}<div class="notice info small">{T.noLib}</div>{/if}
  {#if !data.ha && rows.some((r) => r.ha)}<div class="notice small">{T.noHa}</div>{/if}
  {#each global as g, gi (gi)}<div class="notice small" class:err={g.level === 'error'}>{g.text}</div>{/each}

  {#if data.board}
    <details class="imgbox" bind:open={showImg}>
      <summary class="small">{t('Board picture')}{#if data.board.layouts.length}{' – '}{t('click a pin to select or add it')}{/if}</summary>
      <BoardImage board={data.board} {marks} {sel} onpin={onPin} pinoutHref="#/pinout?device={enc(device)}" />
    </details>
  {/if}
  {#if !rows.length}<p class="muted small">{T.empty}</p>{/if}
  <div class="io">
    {#each rows as r, i (i)}
      {@const p = r.exp ? undefined : pinOf(r.pin)}
      {@const iss = issuesFor(i)}
      {@const hov = () => (sel = r.exp ? null : (r.pin ?? null))}
      <!-- svelte-ignore a11y_no_static_element_interactions (Hover hebt nur den Pin im Bild hervor) -->
      <div class="iorow" id="io-row-{device}-{i}" class:bad={iss.some((x) => x.level === 'error')} class:sel={sel !== null && rowUses(r, sel)} onfocusin={hov} onmouseenter={hov}>
        <div class="line">
          <input class="mono name" class:ferr={fieldErr?.row === i && fieldErr.field === 'name'} value={r.name} placeholder={T.namePh} aria-label={T.colName} oninput={(e) => (rename(r, (e.target as HTMLInputElement).value.toUpperCase().replace(/[^A-Z0-9_]/g, '_')), fieldErr?.row === i && (fieldErr = null))} />
          {#if isPinless(r.type)}
            <div class="pin nopin muted small" title={t('Reads its values over the network – no pin')}>{t('network, no pin')}</div>
          {:else}
          <div class="pin" class:two={isI2c(r.type)}>
            <select class:ferr={fieldErr?.row === i && fieldErr.field === 'pin'} value={pinValue(r)} aria-label={isI2c(r.type) ? T.f.sda : T.colPin} title={isI2c(r.type) ? T.f.sda : undefined} onchange={(e) => (setPin(r, (e.target as HTMLSelectElement).value), fieldErr?.row === i && (fieldErr = null))}>
              <option value="" disabled>{isI2c(r.type) ? T.f.sdaChoose : T.pinChoose}</option>
              {#if !extOnly(r.type)}{#each pins as bp (bp.gpio)}<option value={String(bp.gpio)} disabled={!fits(bp, r.type)}>{isI2c(r.type) ? 'SDA ' : ''}{pinText(bp, i)}</option>{/each}{/if}
              {#each expFor(r.type) as e (e.name)}
                <optgroup label={`${isExtRow(e) ? t('Extension board') : t('Port expander')} ${e.name}`}>
                  {#each channels(e, r.type) as [ch, label] (ch)}<option value={`${e.name}.${ch}`}>{expText(e, ch, label, i)}</option>{/each}
                </optgroup>
              {/each}
            </select>
            {#if isI2c(r.type)}
              <select value={r.pin2 ?? ''} aria-label={T.f.scl} title={T.f.scl} onchange={(e) => (r.pin2 = Number((e.target as HTMLSelectElement).value))}>
                <option value="" disabled>{T.f.sclChoose}</option>
                {#each pins as bp (bp.gpio)}<option value={bp.gpio} disabled={!fits(bp, r.type)}>SCL {pinText(bp, i)}</option>{/each}
              </select>
            {/if}
          </div>
          {/if}
          <select class="type" value={r.type} aria-label={T.colType} title={typeHelp(r.type)} onchange={(e) => setType(r, (e.target as HTMLSelectElement).value)}>
            {#each groups.basic as t (t)}<option value={t}>{typeTitle(t)}</option>{/each}
            <optgroup label={T.sensorGroup}>
              {#each groups.sensor as t (t)}<option value={t}>{typeTitle(t)}</option>{/each}
            </optgroup>
            <optgroup label={T.hwGroup}>
              {#each groups.hardware as t (t)}<option value={t}>{typeTitle(t)}</option>{/each}
            </optgroup>
          </select>
          {#if !hasHa(r.type)}<span class="ha"></span>{:else}<label class="ha" title={T.colHa}><input type="checkbox" checked={!!r.ha} onchange={(e) => ((e.target as HTMLInputElement).checked ? (r.ha = true) : delete r.ha)} />{T.colHa}</label>{/if}
          <button class="flat small tog" aria-expanded={!!open[i]} title={T.options} onclick={() => (open[i] = !open[i])}>{open[i] ? '▾' : '▸'} {T.options}</button>
          <button class="x" title={T.remove} onclick={() => removeRow(i)}>×</button>
        </div>
        {#each iss as x, xi (xi)}<div class="small iss" class:err={x.level === 'error'}>{x.level === 'error' ? '✖' : '⚠'} {x.text}</div>{/each}
        <!-- Hardware-Profil: Pin der fest verbauten Hardware bewusst übersteuern -->
        {#if p?.fixed || p?.absent || r.override}
          <label class="switch small"><input type="checkbox" checked={!!r.override} onchange={(e) => ((e.target as HTMLInputElement).checked ? (r.override = true) : delete r.override)} />{p?.absent && !p?.fixed ? t('Use the pin anyway (only reachable by soldering to the chip)') : t('Use the pin anyway (built-in hardware {what} no longer works)', { what: p?.fixed ?? '' })}</label>
        {/if}
        {#if open[i]}
          <div class="opts">
            <p class="muted small">{typeHelp(r.type)}{p?.note ? ` · ${p.note}` : ''}</p>
            <label class="field">{T.f.label}<input bind:value={r.label} placeholder={T.f.labelPh} /></label>
            {#if r.type === 'input' || r.type === 'button' || r.type === 'pulse'}
              <label class="field">{T.f.pull}
                <select bind:value={r.pull}>
                  <option value={undefined}>{T.f.pullUp}</option>
                  {#if !r.exp}<option value="down">{T.f.pullDown}</option>{/if}
                  <option value="none">{T.f.pullNone}</option>
                </select>
              </label>
              <label class="switch small"><input type="checkbox" checked={r.invert ?? r.pull !== 'down'} onchange={(e) => (r.invert = (e.target as HTMLInputElement).checked)} />{T.f.invert}</label>
            {/if}
            {#if r.type === 'input' || r.type === 'button'}
              <div class="grid">
                <label class="field">{T.f.debounce}<input inputmode="numeric" value={r.debounce_ms ?? ''} placeholder="30" oninput={(e) => (r.debounce_ms = numIn(e))} /></label>
                {#if r.type === 'button'}
                  <label class="field">{T.f.longMs}<input inputmode="numeric" value={r.long_ms ?? ''} placeholder="500" oninput={(e) => (r.long_ms = numIn(e))} /></label>
                  <label class="field">{T.f.multiMs}<input inputmode="numeric" value={r.multi_ms ?? ''} placeholder="400" oninput={(e) => (r.multi_ms = numIn(e))} /></label>
                {/if}
              </div>
            {/if}
            {#if OUT.includes(r.type) || r.type === 'pwm'}
              <label class="field">{T.f.active}
                <select bind:value={r.active}>
                  <option value={undefined}>{T.f.activeLow}</option>
                  <option value="high">{T.f.activeHigh}</option>
                </select>
              </label>
              <label class="field">{T.f.start}
                <select bind:value={r.start}>
                  <option value={undefined}>{T.f.startOff}</option>
                  <option value="on">{T.f.startOn}</option>
                  <option value="restore">{T.f.startRestore}</option>
                </select>
              </label>
            {/if}
            {#if OUT.includes(r.type)}
              <div class="grid">
                <label class="field">{T.f.interlock}
                  <select bind:value={r.interlock}>
                    <option value={undefined}>{T.f.interlockNone}</option>
                    {#each rows.filter((x, k) => k !== i && OUT.includes(x.type) && x.name) as o (o.name)}<option value={o.name}>{o.name}</option>{/each}
                  </select>
                </label>
                {#if r.interlock}<label class="field">{T.f.pause}<input inputmode="numeric" value={r.pause_ms ?? ''} placeholder="500" oninput={(e) => (r.pause_ms = numIn(e))} /></label>{/if}
                <label class="field">{T.f.maxOn}<input inputmode="numeric" value={r.max_on_s ?? ''} placeholder="0" oninput={(e) => (r.max_on_s = numIn(e))} /></label>
              </div>
            {/if}
            {#if r.type === 'pwm'}
              <div class="grid">
                <label class="field">{T.f.freq}<input inputmode="numeric" value={r.freq ?? ''} placeholder="1000" oninput={(e) => (r.freq = numIn(e))} /></label>
                <label class="field">{T.f.haAs}
                  <select bind:value={r.ha_as}>
                    <option value={undefined}>{T.f.haNumber}</option>
                    <option value="light">{T.f.haLight}</option>
                  </select>
                </label>
              </div>
            {/if}
            {#if r.type === 'analog'}
              <div class="small muted">{T.f.scale}</div>
              <div class="grid four">
                {#each [T.f.rawMin, T.f.rawMax, T.f.valMin, T.f.valMax] as lbl, k (k)}
                  <label class="field">{lbl}<input
                      inputmode="decimal"
                      value={r.scale?.[k] ?? ''}
                      placeholder={String(k === 1 || k === 3 ? (data.board?.adcMax ?? 4095) : 0)}
                      oninput={(e) => {
                        const s = r.scale ?? [0, data!.board?.adcMax ?? 4095, 0, data!.board?.adcMax ?? 4095];
                        s[k] = numIn(e) ?? 0;
                        r.scale = [...s] as [number, number, number, number];
                      }} /></label>
                {/each}
              </div>
              <div class="row">
                {#if data.board?.family.startsWith('esp32') && (!r.exp || r.mv)}
                  <label class="switch small" title={mvOk ? '' : t('needs the device library {v} or newer', { v: ANALOG_MV_MIN_LIB })}><input type="checkbox" checked={!!r.mv} disabled={!mvOk && !r.mv} onchange={(e) => ((e.target as HTMLInputElement).checked ? (r.mv = true) : delete r.mv)} />{t('Read in mV (calibrated)')}</label>
                {/if}
                <span class="grow"></span>
                <button class="small flat" disabled={!data.board} onclick={() => (tplRow = i)}>{t('Template …')}</button>
              </div>
              {#if r.mv}<p class="muted small">{t('Raw value = millivolts at the pin (0–3300).')}</p>{/if}
              <div class="grid">
                <label class="field">{T.f.filter}<input inputmode="decimal" value={r.filter ?? ''} placeholder="0" oninput={(e) => (r.filter = numIn(e))} /></label>
                <label class="field">{T.f.interval}<input inputmode="numeric" value={r.interval_ms ?? ''} placeholder="200" oninput={(e) => (r.interval_ms = numIn(e))} /></label>
              </div>
            {/if}
            {#if r.type === 'pulse'}
              <div class="grid">
                <label class="field">{T.f.perUnit}<input inputmode="decimal" value={r.per_unit ?? ''} placeholder="1" oninput={(e) => (r.per_unit = numIn(e))} /></label>
                <label class="field">{T.f.lockout}<input inputmode="numeric" value={r.lockout_ms ?? ''} placeholder="30" oninput={(e) => (r.lockout_ms = numIn(e))} /></label>
              </div>
              <p class="muted small">{T.f.perUnitHelp}</p>
              <label class="switch small"><input type="checkbox" checked={r.keep !== false} onchange={(e) => ((e.target as HTMLInputElement).checked ? delete r.keep : (r.keep = false))} />{T.f.keep}</label>
              {#if r.keep !== false}
                <label class="field">{T.f.saveMin}<input inputmode="numeric" value={r.save_min ?? ''} placeholder="10" oninput={(e) => (r.save_min = numIn(e))} /></label>
              {/if}
            {/if}
            {#snippet levelSel(label: string, value: string | undefined, set: (v: string) => void)}
              <label class="field">{label}
                <select value={value ?? 'high'} onchange={(e) => set((e.target as HTMLSelectElement).value)}>
                  <option value="high">HIGH</option>
                  <option value="low">LOW</option>
                </select>
              </label>
            {/snippet}
            {#snippet pinSel(label: string, value: number | undefined, optional: boolean, set: (v: string) => void, kind = 'out')}
              <label class="field">{label}
                <select value={value ?? ''} onchange={(e) => set((e.target as HTMLSelectElement).value)}>
                  <option value="" disabled={!optional}>{optional ? T.f.noneRow : T.pinChoose}</option>
                  {#if r.exp && extOnly(r.type)}
                    {@const e = rows.find((x) => x.name === r.exp)}
                    {#if e}{#each channels(e, r.type) as [ch, lab] (ch)}<option value={ch}>{expText(e, ch, lab, i)}</option>{/each}{/if}
                  {:else}
                    {#each pins as bp (bp.gpio)}<option value={bp.gpio} disabled={!fits(bp, kind)}>{pinText(bp, i)}</option>{/each}
                  {/if}
                </select>
              </label>
            {/snippet}
            {#snippet rowSel(label: string, value: string | undefined, type: string, set: (v: string | undefined) => void)}
              <label class="field">{label}
                <select value={value ?? ''} onchange={(e) => set((e.target as HTMLSelectElement).value || undefined)}>
                  <option value="">{T.f.noneRow}</option>
                  {#each rows.filter((x) => x.type === type && x.name) as o (o.name)}<option value={o.name}>{o.name}</option>{/each}
                </select>
              </label>
            {/snippet}
            {#if r.type === 'power'}
              <div class="grid">
                {@render levelSel(T.f.powerOn, r.active, (v) => (r.active = v))}
                <label class="field">{T.f.start}
                  <select value={r.start ?? 'on'} onchange={(e) => (r.start = (e.target as HTMLSelectElement).value)}>
                    <option value="on">{T.f.startOn}</option>
                    <option value="off">{T.f.startOff}</option>
                  </select>
                </label>
                <label class="field">{T.f.settle}<input inputmode="numeric" value={r.settle_ms ?? ''} placeholder="500" oninput={(e) => (r.settle_ms = numIn(e))} /></label>
              </div>
            {/if}
            {#if r.type === 'battery'}
              <div class="grid">
                {@render pinSel(T.f.divider, r.pin2, true, (v) => (v === '' ? delete r.pin2 : (r.pin2 = Number(v))))}
                {#if r.pin2 !== undefined}{@render levelSel(T.f.dividerOn, r.active, (v) => (r.active = v))}{/if}
                <label class="field">{T.f.factor}<input inputmode="decimal" value={r.factor ?? ''} placeholder="2" oninput={(e) => (r.factor = numIn(e))} /></label>
                <label class="field">{T.f.interval}<input inputmode="numeric" value={r.interval_ms ?? ''} placeholder="60000" oninput={(e) => (r.interval_ms = numIn(e))} /></label>
              </div>
            {/if}
            {#if r.type === 'gnss'}
              <div class="grid">
                {@render pinSel(T.f.tx, r.pin2, true, (v) => (v === '' ? delete r.pin2 : (r.pin2 = Number(v))))}
                <label class="field">{T.f.baud}<input inputmode="numeric" value={r.baud ?? ''} placeholder="9600" oninput={(e) => (r.baud = numIn(e))} /></label>
                {@render pinSel(T.f.extra.rst, r.pins?.rst, true, (v) => setExtra(r, 'rst', v))}
                {#if r.pins?.rst !== undefined}{@render levelSel(T.f.resetRun, r.active, (v) => (r.active = v))}{/if}
                {@render rowSel(T.f.powerRow, r.power, 'power', (v) => (r.power = v))}
                <label class="field">{T.f.reportEvery}<input inputmode="numeric" value={r.interval_ms ?? ''} placeholder="10000" oninput={(e) => (r.interval_ms = numIn(e))} /></label>
              </div>
            {/if}
            {#if DISPLAYS.includes(r.type)}
              <div class="grid">
                {#if r.type === 'st7735'}
                  {#each extraPins('st7735') as k (k)}{@render pinSel(T.f.extra[k], r.pins?.[k], k === 'rst' || k === 'bl', (v) => setExtra(r, k, v))}{/each}
                  <label class="field">{T.f.panel}
                    <select value={r.panel ?? 'mini160x80_plugin'} onchange={(e) => (r.panel = (e.target as HTMLSelectElement).value)}>
                      {#each PANELS as pn (pn)}<option value={pn}>{pn}</option>{/each}
                    </select>
                  </label>
                {:else}
                  <label class="field">{T.f.address}
                    <select value={r.address ?? 0x3c} onchange={(e) => (r.address = Number((e.target as HTMLSelectElement).value))}>
                      {#each i2cAddr('ssd1306') as a (a)}<option value={a}>0x{a.toString(16)}</option>{/each}
                    </select>
                  </label>
                  {@render pinSel(T.f.extra.rst, r.pins?.rst, true, (v) => setExtra(r, 'rst', v))}
                  <label class="field">{T.f.width}<input inputmode="numeric" value={r.width ?? ''} placeholder="128" oninput={(e) => (r.width = numIn(e))} /></label>
                  <label class="field">{T.f.height}<input inputmode="numeric" value={r.height ?? ''} placeholder="64" oninput={(e) => (r.height = numIn(e))} /></label>
                {/if}
                <label class="field">{T.f.rotation}
                  <select value={r.rotation ?? (r.type === 'st7735' ? 1 : 0)} onchange={(e) => (r.rotation = Number((e.target as HTMLSelectElement).value))}>
                    {#each [0, 1, 2, 3] as ro (ro)}<option value={ro}>{ro * 90}°</option>{/each}
                  </select>
                </label>
                <label class="field">{T.f.textSize}
                  <select value={r.text_size ?? (r.type === 'st7735' ? 2 : 1)} onchange={(e) => (r.text_size = Number((e.target as HTMLSelectElement).value))}>
                    {#each [1, 2, 3, 4] as ts (ts)}<option value={ts}>{ts}</option>{/each}
                  </select>
                </label>
                {@render rowSel(T.f.powerRow, r.power, 'power', (v) => (r.power = v))}
                {@render rowSel(T.f.buttonRow, r.button, 'button', (v) => (r.button = v))}
              </div>
            {/if}
            {#if SENSORS.includes(r.type)}
              <p class="muted small">{T.sensorWiring[r.type]}</p>
              <div class="grid">
                {#if isI2c(r.type)}
                  <label class="field">{T.f.address}
                    <select value={r.address ?? i2cAddr(r.type)[0]} onchange={(e) => (r.address = Number((e.target as HTMLSelectElement).value))}>
                      {#each i2cAddr(r.type) as a (a)}<option value={a}>0x{a.toString(16)}</option>{/each}
                    </select>
                  </label>
                {/if}
                {#if r.type === 'ds18b20'}
                  <label class="field">{T.f.index}<input inputmode="numeric" value={r.index ?? ''} placeholder="0" disabled={!!r.rom} oninput={(e) => (r.index = numIn(e))} /></label>
                  <label class="field">{T.f.rom}<input class="mono" value={r.rom ?? ''} placeholder="28FF…" maxlength="16" oninput={(e) => (r.rom = (e.target as HTMLInputElement).value.toUpperCase().replace(/[^0-9A-F]/g, '') || undefined)} /></label>
                {/if}
                <label class="field">{T.f.offset}<input inputmode="decimal" value={r.offset ?? ''} placeholder="0" oninput={(e) => (r.offset = numIn(e))} /></label>
                <label class="field">{T.f.interval}<input inputmode="numeric" value={r.interval_ms ?? ''} placeholder="10000" oninput={(e) => (r.interval_ms = numIn(e))} /></label>
                <label class="field">{T.f.precision}<input inputmode="numeric" value={r.precision ?? ''} placeholder="1" oninput={(e) => (r.precision = numIn(e))} /></label>
              </div>
            {/if}
            {#if !KNOWN.has(r.type) && modOf(r.type)}
              <!-- Neues Modul (A23 ff.): Felder aus dem Manifest – Adresse, Zusatz-Pins, eigene Felder, Verweise -->
              {@const m = modOf(r.type)!}
              <div class="grid">
                {#if m.addresses}
                  <label class="field">{T.f.address}
                    <select value={r.address ?? m.addresses[0]} onchange={(e) => (r.address = Number((e.target as HTMLSelectElement).value))}>
                      {#each m.addresses as a (a)}<option value={a}>0x{a.toString(16)}</option>{/each}
                    </select>
                  </label>
                {/if}
                {#if pinSpec(r.type, 'pin2') && !isI2c(r.type)}
                  {@const s2 = pinSpec(r.type, 'pin2')!}
                  {@render pinSel(s2.role ?? 'Pin 2', r.pin2, !s2.required, (v) => (v === '' ? delete r.pin2 : (r.pin2 = Number(v))), s2.need === 'i2c' ? r.type : s2.need)}
                {/if}
                {#each m.pins.filter((ps) => ps.key.startsWith('pins.')) as ps (ps.key)}
                  {@render pinSel(ps.role ?? ps.key.slice(5).toUpperCase(), r.pins?.[ps.key.slice(5)], !ps.required, (v) => setExtra(r, ps.key.slice(5), v), ps.need === 'i2c' ? r.type : ps.need)}
                {/each}
                {#each Object.entries(m.params ?? {}) as [k, ps] (k)}
                  {#if ps.type === 'bool'}
                    <label class="switch small" title={txt(ps.help)}><input type="checkbox" checked={!!param(r, k)} onchange={(e) => setParam(r, k, (e.target as HTMLInputElement).checked || undefined)} />{txt(ps.title) || k}</label>
                  {:else if ps.type === 'enum'}
                    <label class="field" title={txt(ps.help)}>{txt(ps.title) || k}
                      <select value={param(r, k) ?? ''} onchange={(e) => setParam(r, k, (e.target as HTMLSelectElement).value)}>
                        <option value="">–</option>
                        {#each ps.values ?? [] as v (v)}<option value={v}>{v}</option>{/each}
                      </select>
                    </label>
                  {:else if ps.type === 'text' || ps.type === 'host'}
                    <label class="field" title={txt(ps.help)}>{txt(ps.title) || k}{ps.required ? ' *' : ''}<input class:mono={ps.type === 'host'} value={param(r, k) ?? ''} required={ps.required} placeholder={ps.type === 'host' ? '192.168.1.50' : ''} spellcheck="false" oninput={(e) => setParam(r, k, (e.target as HTMLInputElement).value.trim())} /></label>
                  {:else}
                    <label class="field" title={txt(ps.help)}>{txt(ps.title) || k}{ps.required ? ' *' : ''}<input inputmode={ps.type === 'int' ? 'numeric' : 'decimal'} value={param(r, k) ?? ''} placeholder={ps.default !== undefined ? String(ps.default) : ''} oninput={(e) => setParam(r, k, numIn(e))} /></label>
                  {/if}
                {/each}
                <!-- Grundfelder, die das Modul nutzt (Abfrage-Abstand, Einheit, Nachkommastellen) -->
                {#if m.core?.includes('interval_ms')}<label class="field">{T.f.interval}<input inputmode="numeric" value={r.interval_ms ?? ''} placeholder="1000" oninput={(e) => (r.interval_ms = numIn(e))} /></label>{/if}
                {#if m.core?.includes('unit')}<label class="field">{T.f.unit}<input bind:value={r.unit} placeholder="W" /></label>{/if}
                {#if m.core?.includes('precision')}<label class="field">{T.f.precision}<input inputmode="numeric" value={r.precision ?? ''} placeholder="1" oninput={(e) => (r.precision = numIn(e))} /></label>{/if}
                {#if refsOf(r.type).includes('power')}{@render rowSel(T.f.powerRow, r.power, 'power', (v) => (r.power = v))}{/if}
                {#if refsOf(r.type).includes('button')}{@render rowSel(T.f.buttonRow, r.button, 'button', (v) => (r.button = v))}{/if}
              </div>
            {/if}
            {#if r.type === 'analog' || r.type === 'pulse'}
              <div class="grid">
                <label class="field">{T.f.unit}<input bind:value={r.unit} placeholder={r.type === 'pulse' ? 'kWh' : 'bar'} /></label>
                <label class="field">{T.f.precision}<input inputmode="numeric" value={r.precision ?? ''} placeholder={r.type === 'pulse' ? '3' : '2'} oninput={(e) => (r.precision = numIn(e))} /></label>
              </div>
            {/if}
            {#if r.ha}
              <div class="grid">
                {#if !SENSORS.includes(r.type) && r.type !== 'battery' && r.type !== 'gnss'}<label class="field">{T.f.deviceClass}<input bind:value={r.device_class} placeholder={r.type === 'pulse' ? 'energy' : r.type === 'input' ? 'door' : ''} /></label>{/if}
                <label class="field">{T.f.icon}<input bind:value={r.icon} placeholder="mdi:…" /></label>
                {#if modOf(r.type)?.sensor}
                  <!-- A33: Sendezeit schonen; bei LoRa nur Vorschlag (grau), gesetzt wird nichts von selbst -->
                  <label class="field" title={T.f.sendLimitHelp}>{T.f.deadband}<input inputmode="decimal" value={r.deadband ?? ''} placeholder={data?.lora ? String(5 / 10 ** (r.precision ?? 1)) : ''} oninput={(e) => (r.deadband = numIn(e))} /></label>
                  <label class="field" title={T.f.sendLimitHelp}>{T.f.minInterval}<input inputmode="numeric" value={r.min_interval ?? ''} placeholder={data?.lora ? '300' : ''} oninput={(e) => (r.min_interval = numIn(e))} /></label>
                {/if}
              </div>
              {#if modOf(r.type)?.sensor && data?.lora}<p class="muted small">{T.f.sendLimitLora}</p>{/if}
            {/if}
            {#if r.name}<div class="small"><span class="muted">{T.inCode}:</span> <code>{codeHint(r)}</code></div>{/if}
          </div>
        {/if}
      </div>
    {/each}
  </div>
  <div class="row">
    <!-- häufige Arten mit einem Klick (A15-Neuling-Weg), alle übrigen in der Auswahl daneben -->
    {#each QUICK as q (q)}<button class="small flat quick" disabled={!data.board} onclick={() => addRow(q)}>+ {T.types[q]}</button>{/each}
    <select
      class="add small"
      disabled={!data.board}
      aria-label={T.add}
      onchange={(e) => {
        const s = e.target as HTMLSelectElement;
        if (s.value) void addRow(s.value);
        s.value = '';
      }}
    >
      <option value="">{T.add}</option>
      {#each groups.basic as t (t)}<option value={t} disabled={offBoard(t)}>{typeTitle(t)}</option>{/each}
      <optgroup label={T.sensorGroup}>
        {#each groups.sensor as t (t)}<option value={t} disabled={offBoard(t)}>{typeTitle(t)}</option>{/each}
      </optgroup>
      <optgroup label={T.hwGroup}>
        {#each groups.hardware as t (t)}<option value={t} disabled={offBoard(t)}>{typeTitle(t)}</option>{/each}
      </optgroup>
    </select>
    <span class="grow"></span>
    <!-- A35: Schaltplan der gespeicherten Tabelle in einem neuen Tab (eigene HTML-Seite, offline, druckbar) -->
    <button
      class="flat small"
      disabled={dirty || !data.items.length}
      title={dirty ? t('Save first – the wiring shows the saved pin table') : t('Wiring plan for these rows, to print or to plug in step by step')}
      onclick={() => window.open(wiringUrl(device), '_blank', 'noopener')}>{t('Wiring')}</button
    >
    <button class="flat small" disabled={!dirty} onclick={load}>{T.discard}</button>
    <button class="small" disabled={!dirty} onclick={saveClick}>{T.save}</button>
  </div>
  <p class="muted small">{T.bootNote}</p>
  {#if data.board}<p class="muted small">{T.source}: {data.board.title} – <span title={data.board.source}>{data.board.source.split(/[:;,(]/)[0].trim()}</span></p>{/if}
  {#if tplRow !== null && data.board}
    <AnalogTemplate family={data.board.family} adcMax={data.board.adcMax} a0Max={data.board.a0Max} libVersion={data.libVersion} onapply={applyTemplate} onclose={() => (tplRow = null)} />
  {/if}
{/if}

<style>
  .io {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 8px 0;
  }
  .iorow {
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 6px;
  }
  .iorow.bad {
    border-color: var(--err);
  }
  .ferr {
    border-color: var(--err) !important;
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--err) 35%, transparent);
    background: color-mix(in srgb, var(--err) 10%, var(--card));
  }
  .iorow.sel {
    box-shadow: 0 0 0 2px var(--primary);
  }
  .imgbox {
    margin: 6px 0;
  }
  .imgbox summary {
    cursor: pointer;
    margin-bottom: 6px;
  }
  .io {
    container-type: inline-size;
  }
  /* schmal (Panel, Handy): zwei Zeilen – Name/Art/Optionen/×, darunter Pin/HA */
  .line {
    display: grid;
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) auto auto;
    grid-template-areas:
      'name type tog x'
      'pin pin ha ha';
    gap: 6px;
    align-items: center;
  }
  .line .name {
    grid-area: name;
  }
  .line .type {
    grid-area: type;
  }
  .line .pin {
    grid-area: pin;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    min-width: 0;
  }
  /* SDA/SCL untereinander, damit die Pinnummer nie abgeschnitten wird (Handy) */
  .line .pin.nopin {
    align-self: center;
  }
  .line .pin.two {
    grid-template-columns: minmax(0, 1fr);
  }
  .line .ha {
    grid-area: ha;
  }
  .line .tog {
    grid-area: tog;
  }
  .line .x {
    grid-area: x;
  }
  .line input,
  .line select {
    min-width: 0;
    width: 100%;
    min-height: 34px;
  }
  @container (min-width: 620px) {
    .line {
      grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.4fr) minmax(0, 1fr) auto auto auto;
      grid-template-areas: 'name pin type ha tog x';
    }
  }
  .ha {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    min-height: 34px;
  }
  .ha input {
    min-height: 0;
    width: auto;
  }
  .tog {
    min-width: 34px;
    min-height: 34px;
  }
  .x {
    background: none;
    color: var(--text2);
    min-width: 34px;
    min-height: 34px;
  }
  .iss {
    margin-top: 4px;
    color: var(--warn-text);
  }
  .iss.err {
    color: var(--err);
  }
  .opts {
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
    gap: 6px;
  }
  .grid.four {
    grid-template-columns: repeat(auto-fit, minmax(80px, 1fr));
  }
  .grid input,
  .opts select {
    min-width: 0;
    width: 100%;
  }
  .switch {
    display: flex;
    gap: 6px;
    align-items: center;
  }
</style>
