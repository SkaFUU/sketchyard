<!-- SPDX-FileCopyrightText: 2026 SkaFUU -->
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
    filter?: number;
    interval_ms?: number;
    unit?: string;
    precision?: number;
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
    board: (BoardData & { adcMax: number; pins: BoardPin[] }) | null;
    issues: IoIssue[];
    ha: boolean;
    withLib: boolean;
    blocks: boolean;
  }
</script>

<script lang="ts">
  import { get, put, enc } from '../lib/api';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { ioText as T } from '../lib/texts';
  import BoardImage from './BoardImage.svelte';
  import { pinState, type PinMark } from '../lib/pinsvg';
  import { t } from '../lib/i18n.svelte';

  let { device, onchanged }: { device: string; onchanged: () => Promise<void> | void } = $props();

  const TYPES = ['input', 'button', 'output', 'relay', 'pwm', 'analog', 'pulse'];
  const SENSORS = ['ds18b20', 'dht22', 'bme280', 'bmp280', 'sht3x'];
  const I2C = ['bme280', 'bmp280', 'sht3x'];
  const I2C_ADDR: Record<string, number[]> = { bme280: [0x76, 0x77], bmp280: [0x76, 0x77], sht3x: [0x44, 0x45] };
  const OUT = ['output', 'relay'];
  let data = $state<IoData | null>(null);
  let rows = $state<IoRow[]>([]);
  let base = $state('[]');
  let open = $state<Record<number, boolean>>({});
  const dirty = $derived(JSON.stringify(rows) !== base);

  async function load() {
    const d = await tryDo(() => get<IoData>(`api/devices/${enc(device)}/io`));
    if (!d) return;
    data = d;
    rows = d.items.map((r) => ({ ...r }));
    base = JSON.stringify(rows);
  }
  void load();

  const pins = $derived(data?.board?.pins ?? []);
  const pinOf = (g: number | null) => pins.find((p) => p.gpio === g);
  /** Kann der Pin diese Art? (sonst in der Auswahl gesperrt) */
  function fits(p: BoardPin, type: string): boolean {
    if (p.error) return false;
    if (SENSORS.includes(type)) return p.caps.includes('in') && p.caps.includes('out') && p.caps.includes('pu');
    if (type === 'analog') return !!p.adc;
    if (type === 'pwm') return p.caps.includes('pwm');
    if (OUT.includes(type)) return p.caps.includes('out');
    if (type === 'pulse') return p.caps.includes('in') && p.caps.includes('irq');
    return p.caps.includes('in');
  }
  function pinText(p: BoardPin, row: number): string {
    const used = rows.findIndex((r, i) => i !== row && (r.pin === p.gpio || r.pin2 === p.gpio));
    const adc2 = p.adc2 && data?.board?.family?.startsWith('esp32') && rows[row]?.type === 'analog' ? T.pinHint.adc2 : '';
    const tags = [p.adc, adc2, p.onboard ? `${T.pinHint.busy}: ${p.onboard}` : '', used >= 0 ? `${T.pinHint.busy}: ${rows[used].name || '?'}` : '', p.strap ? T.pinHint.strap : '', p.error ?? ''].filter(Boolean);
    return `${p.label}${tags.length ? ` – ${tags.join(', ')}` : ''}`;
  }
  function freePin(type: string, not?: number | null): number | null {
    const p = pins.find((x) => fits(x, type) && x.gpio !== not && !x.strap && !x.warn && !x.onboard && !rows.some((r) => r.pin === x.gpio || r.pin2 === x.gpio));
    return p?.gpio ?? null;
  }
  function addRow() {
    const type = 'relay';
    rows.push({ name: '', pin: freePin(type), type, ha: !!data?.ha });
    open[rows.length - 1] = true;
  }
  function removeRow(i: number) {
    const n = rows[i].name;
    rows.splice(i, 1);
    for (const r of rows) if (r.interlock === n) delete r.interlock;
    open = {};
  }
  function setType(r: IoRow, t: string) {
    r.type = t;
    const p = pinOf(r.pin);
    if (!p || !fits(p, t)) r.pin = freePin(t);
    if (!OUT.includes(t)) {
      delete r.interlock;
      delete r.max_on_s;
    }
    if (I2C.includes(t)) {
      // vorhandenen I2C-Bus der Tabelle mitbenutzen
      const bus = rows.find((x) => x !== r && I2C.includes(x.type) && x.pin2 !== undefined);
      if (bus) {
        r.pin = bus.pin;
        r.pin2 = bus.pin2;
      } else if (r.pin2 === undefined) r.pin2 = freePin(t, r.pin) ?? undefined;
      // freie Adresse am selben Bus vorschlagen
      const taken = rows.filter((x) => x !== r && I2C.includes(x.type) && x.pin === r.pin && x.pin2 === r.pin2).map((x) => x.address ?? I2C_ADDR[x.type][0]);
      const cur = r.address !== undefined && I2C_ADDR[t].includes(r.address) ? r.address : I2C_ADDR[t][0];
      const free = taken.includes(cur) ? I2C_ADDR[t].find((a) => !taken.includes(a)) : cur;
      if (free === undefined || free === I2C_ADDR[t][0]) delete r.address;
      else r.address = free;
    } else {
      delete r.pin2;
      delete r.address;
    }
    if (t !== 'ds18b20') {
      delete r.index;
      delete r.rom;
    }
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
  async function save() {
    const bad = rows.find((r) => r.pin === null);
    if (bad) return toast(T.pinMissing(bad.name || '?'), true);
    const r = await tryDo(() => put<{ issues: IoIssue[]; addedLibs?: string[]; removedLibs?: string[] }>(`api/devices/${enc(device)}/io`, { io: cleaned() }));
    if (!r) return;
    const errs = r.issues.filter((i) => i.level === 'error').length;
    toast(errs ? T.savedIssues(errs) : r.addedLibs?.length ? T.savedLibs(r.addedLibs) : r.removedLibs?.length ? T.savedLibsRemoved(r.removedLibs) : T.saved, !!errs);
    await onchanged();
    await load();
  }
  const issuesFor = (i: number) => (dirty ? [] : (data?.issues ?? []).filter((x) => x.row === i));
  const global = $derived((data?.issues ?? []).filter((x) => x.row < 0));

  // ---- Board-Bild: belegte Pins mit Namen und Prüfergebnis (Server-Prüfung + dieselben Regeln wie die Auswahl)
  let sel = $state<number | null>(null);
  let showImg = $state(localStorage.getItem('sketchyard.ioimg') !== '0');
  $effect(() => localStorage.setItem('sketchyard.ioimg', showImg ? '1' : '0'));
  const rank = { ok: 0, warn: 1, error: 2 } as const;
  const marks = $derived.by(() => {
    const m: Record<number, PinMark> = {};
    const put = (g: number | null | undefined, name: string, level: PinMark['level']) => {
      if (g === null || g === undefined) return;
      const old = m[g];
      if (old) {
        // zwei Zeilen am selben Pin: nur ein gemeinsamer I2C-Bus ist erlaubt
        m[g] = { name: old.name === name ? name : `${old.name}+`, level: rank[level] > rank[old.level] ? level : old.level };
      } else m[g] = { name, level };
    };
    rows.forEach((r, i) => {
      const iss = issuesFor(i);
      const level: PinMark['level'] = iss.some((x) => x.level === 'error') ? 'error' : iss.length ? 'warn' : 'ok';
      for (const g of [r.pin, r.pin2]) {
        const p = pinOf(g ?? null);
        let lv = level;
        if (g !== null && g !== undefined && (!p || !fits(p, r.type))) lv = 'error';
        else if ((pinState(p) === 'care' || (r.type === 'analog' && p?.adc2 && data?.board?.family?.startsWith('esp32'))) && lv === 'ok') lv = 'warn';
        // gemeinsamer Bus ist erlaubt: I2C (SDA+SCL gleich) oder mehrere DS18B20 an einem 1-Wire-Pin
        const i2c = I2C.includes(r.type) && rows.some((x, k) => k !== i && I2C.includes(x.type) && x.pin === r.pin && x.pin2 === r.pin2);
        const ow = r.type === 'ds18b20' && rows.some((x, k) => k !== i && x.type === 'ds18b20' && x.pin === r.pin);
        const shared = i2c || ow;
        if (!shared && rows.some((x, k) => k !== i && (x.pin === g || x.pin2 === g))) lv = 'error';
        const nm = r.name || '?';
        put(g, I2C.includes(r.type) ? `${i2c ? 'I2C' : nm} ${g === r.pin ? 'SDA' : 'SCL'}` : ow ? '1-Wire' : nm, lv);
      }
    });
    return m;
  });
  function onPin(g: number) {
    sel = g;
    const i = rows.findIndex((r) => r.pin === g || r.pin2 === g);
    if (i >= 0) {
      open[i] = true;
      document.getElementById(`io-row-${device}-${i}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    const p = pinOf(g);
    const type = p && ['relay', 'input', 'analog', 'pwm'].find((x) => fits(p, x));
    if (!p || !type) return toast(`${p?.label ?? `GPIO${g}`}: ${p?.error ?? t('cannot be used here')}`, true);
    rows.push({ name: '', pin: g, type, ha: !!data?.ha });
    open[rows.length - 1] = true;
  }
  const codeHint = (r: IoRow) =>
    SENSORS.includes(r.type)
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
  <p class="muted small">{T.intro} <code>io.NAME.on()</code>, <code>io.NAME.isOn()</code> … {T.introRaw} <code>digitalRead(NAME)</code>.</p>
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
      {@const p = pinOf(r.pin)}
      {@const iss = issuesFor(i)}
      <!-- svelte-ignore a11y_no_static_element_interactions (Hover hebt nur den Pin im Bild hervor) -->
      <div class="iorow" id="io-row-{device}-{i}" class:bad={iss.some((x) => x.level === 'error')} class:sel={sel !== null && (r.pin === sel || r.pin2 === sel)} onfocusin={() => (sel = r.pin)} onmouseenter={() => (sel = r.pin)}>
        <div class="line">
          <input class="mono name" bind:value={r.name} placeholder={T.namePh} aria-label={T.colName} oninput={() => (r.name = r.name.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))} />
          <div class="pin" class:two={I2C.includes(r.type)}>
            <select value={r.pin ?? ''} aria-label={I2C.includes(r.type) ? T.f.sda : T.colPin} title={I2C.includes(r.type) ? T.f.sda : undefined} onchange={(e) => (r.pin = Number((e.target as HTMLSelectElement).value))}>
              <option value="" disabled>{I2C.includes(r.type) ? T.f.sdaChoose : T.pinChoose}</option>
              {#each pins as bp (bp.gpio)}<option value={bp.gpio} disabled={!fits(bp, r.type)}>{I2C.includes(r.type) ? 'SDA ' : ''}{pinText(bp, i)}</option>{/each}
            </select>
            {#if I2C.includes(r.type)}
              <select value={r.pin2 ?? ''} aria-label={T.f.scl} title={T.f.scl} onchange={(e) => (r.pin2 = Number((e.target as HTMLSelectElement).value))}>
                <option value="" disabled>{T.f.sclChoose}</option>
                {#each pins as bp (bp.gpio)}<option value={bp.gpio} disabled={!fits(bp, r.type)}>SCL {pinText(bp, i)}</option>{/each}
              </select>
            {/if}
          </div>
          <select class="type" value={r.type} aria-label={T.colType} title={T.typeHelp[r.type]} onchange={(e) => setType(r, (e.target as HTMLSelectElement).value)}>
            {#each TYPES as t (t)}<option value={t}>{T.types[t]}</option>{/each}
            <optgroup label={T.sensorGroup}>
              {#each SENSORS as t (t)}<option value={t}>{T.types[t]}</option>{/each}
            </optgroup>
          </select>
          <label class="ha" title={T.colHa}><input type="checkbox" bind:checked={r.ha} />{T.colHa}</label>
          <button class="flat small tog" aria-expanded={!!open[i]} title={T.options} onclick={() => (open[i] = !open[i])}>{open[i] ? '▾' : '▸'} {T.options}</button>
          <button class="x" title={T.remove} onclick={() => removeRow(i)}>×</button>
        </div>
        {#each iss as x, xi (xi)}<div class="small iss" class:err={x.level === 'error'}>{x.level === 'error' ? '✖' : '⚠'} {x.text}</div>{/each}
        {#if open[i]}
          <div class="opts">
            <p class="muted small">{T.typeHelp[r.type]}{p?.note ? ` · ${p.note}` : ''}</p>
            <label class="field">{T.f.label}<input bind:value={r.label} placeholder={T.f.labelPh} /></label>
            {#if r.type === 'input' || r.type === 'button' || r.type === 'pulse'}
              <label class="field">{T.f.pull}
                <select bind:value={r.pull}>
                  <option value={undefined}>{T.f.pullUp}</option>
                  <option value="down">{T.f.pullDown}</option>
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
            {#if SENSORS.includes(r.type)}
              <p class="muted small">{T.sensorWiring[r.type]}</p>
              <div class="grid">
                {#if I2C.includes(r.type)}
                  <label class="field">{T.f.address}
                    <select value={r.address ?? I2C_ADDR[r.type][0]} onchange={(e) => (r.address = Number((e.target as HTMLSelectElement).value))}>
                      {#each I2C_ADDR[r.type] as a (a)}<option value={a}>0x{a.toString(16)}</option>{/each}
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
            {#if r.type === 'analog' || r.type === 'pulse'}
              <div class="grid">
                <label class="field">{T.f.unit}<input bind:value={r.unit} placeholder={r.type === 'pulse' ? 'kWh' : 'bar'} /></label>
                <label class="field">{T.f.precision}<input inputmode="numeric" value={r.precision ?? ''} placeholder={r.type === 'pulse' ? '3' : '2'} oninput={(e) => (r.precision = numIn(e))} /></label>
              </div>
            {/if}
            {#if r.ha}
              <div class="grid">
                {#if !SENSORS.includes(r.type)}<label class="field">{T.f.deviceClass}<input bind:value={r.device_class} placeholder={r.type === 'pulse' ? 'energy' : r.type === 'input' ? 'door' : ''} /></label>{/if}
                <label class="field">{T.f.icon}<input bind:value={r.icon} placeholder="mdi:…" /></label>
              </div>
            {/if}
            {#if r.name}<div class="small"><span class="muted">{T.inCode}:</span> <code>{codeHint(r)}</code></div>{/if}
          </div>
        {/if}
      </div>
    {/each}
  </div>
  <div class="row">
    <button class="flat small" onclick={addRow} disabled={!data.board}>{T.add}</button>
    <span class="grow"></span>
    <button class="flat small" disabled={!dirty} onclick={load}>{T.discard}</button>
    <button class="small" disabled={!dirty} onclick={save}>{T.save}</button>
  </div>
  <p class="muted small">{T.bootNote}</p>
  {#if data.board}<p class="muted small">{T.source}: {data.board.title} – {data.board.source}</p>{/if}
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
