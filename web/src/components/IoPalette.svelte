<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // Palette: Pins/Komponenten der Pin-Tabelle als Liste. Klick fügt den Aufruf an der Cursorstelle
  // ein, Ziehen legt ihn an der Drop-Stelle ab. Angelegt wird nur in der Tabelle (Gerät-Panel).
  import { get, enc } from '../lib/api';
  import { loadModules, modOf, isI2c, txt } from '../lib/modules.svelte';
  import { ioActions as ACTIONS, ioCalls as CALLS, ioText, paletteText as T } from '../lib/texts';

  interface Row {
    name: string;
    /** Port-Expander-Kanal: pin = Kanal am Expander dieses Namens */
    exp?: string;
    /** fehlt bei Zeilen ohne Pin (Netz-Module wie Modbus TCP) */
    pin?: number;
    pin2?: number;
    type: string;
    label?: string;
  }
  let { device, rev = 0, oninsert, onedit }: { device: string; rev?: unknown; oninsert: (code: string) => void; onedit: () => void } = $props();

  let rows = $state<Row[] | null>(null);
  let open = $state<Record<string, boolean>>({});
  $effect(() => {
    void rev;
    if (!device) return;
    Promise.all([get<{ items: Row[] }>(`api/devices/${enc(device)}/io`), loadModules()])
      .then(([d]) => (rows = d.items))
      .catch(() => (rows = []));
  });

  // Aufrufe je Art: ioCalls in lib/texts.ts (auch Quelle der Doku-Seiten); neue Module: calls im Manifest
  const I2C = ['bme280', 'bmp280', 'sht3x'];
  const calls = (r: Row) =>
    CALLS[r.type]
      ? CALLS[r.type].map(([c, k]) => ({ code: `io.${r.name}${c}${ACTIONS.has(k) ? ';' : ''}`, text: T.calls[k] ?? '' }))
      : (modOf(r.type)?.calls ?? []).map((c) => ({ code: `io.${r.name}${c.code}${c.action ? ';' : ''}`, text: txt(c.text) }));
  const typeText = (ty: string) => ioText.types[ty] ?? (txt(modOf(ty)?.title) || ty);
  /** Konstante = SDA-Pin bei I2C-Zeilen (eingebaute Sensoren wie bisher, neue Module nach Manifest) */
  const sda = (ty: string) => I2C.includes(ty) || (!(ty in ioText.types) && isI2c(ty));
  /** „4“, „21/22“ oder leer (Zeile ohne Pin) */
  const pinsOf = (r: Row) => (r.exp ? `${r.exp}.${chLabel(r)}` : r.pin === undefined ? '' : `${r.pin}${r.pin2 !== undefined ? `/${r.pin2}` : ''}`);
  /** Kanal am Erweiterungsboard als D5/A0 (A34), am Port-Expander als Zahl */
  function chLabel(r: Row): string {
    const e = rows?.find((x) => x.name === r.exp);
    const b = e && modOf(e.type)?.ext;
    const board = e ? String((e as unknown as Record<string, unknown>).board ?? 'nano') : 'nano';
    return (b && (b[board] ?? b.nano)?.pins.find((p) => p.n === r.pin)?.label) || String(r.pin);
  }
  const main = (r: Row) => calls(r)[0]?.code ?? `io.${r.name}`;
  const drag = (e: DragEvent, code: string) => {
    e.dataTransfer?.setData('text/plain', code);
    e.dataTransfer?.setData('application/x-sketchyard-code', code);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
  };
</script>

<div class="pal">
  {#if !device}
    <p class="muted small pad">{T.noDevice}</p>
  {:else if rows === null}
    <p class="muted small pad"><span class="spin"></span></p>
  {:else}
    {#if !rows.length}
      <p class="muted small pad">{T.empty}</p>
      <button class="pad add" onclick={onedit}>+ {T.add}</button>
    {:else}<p class="muted small pad">{T.hint}</p>{/if}
    {#each rows as r (r.name)}
      <div class="it">
        <div class="head">
          <button class="caret" aria-expanded={!!open[r.name]} aria-label={r.name} onclick={() => (open[r.name] = !open[r.name])}>{open[r.name] ? '▾' : '▸'}</button>
          <button class="name mono" draggable="true" ondragstart={(e) => drag(e, main(r))} onclick={() => oninsert(main(r))} title={`${main(r)} – ${typeText(r.type)}${pinsOf(r) ? `, ${r.exp ? '' : 'GPIO'}${pinsOf(r)}` : ''}${r.label ? ` · ${r.label}` : ''}`}>
            {r.name}
          </button>
          <span class="muted small meta">{typeText(r.type)}{pinsOf(r) ? ` · ${pinsOf(r)}` : ''}</span>
        </div>
        {#if open[r.name]}
          <div class="calls">
            {#each calls(r) as c (c.code)}
              <button class="call" draggable="true" ondragstart={(e) => drag(e, c.code)} onclick={() => oninsert(c.code)} title={c.code}>
                <code>{c.code.slice(`io.${r.name}`.length)}</code><span class="muted">{c.text}</span>
              </button>
            {/each}
            <button class="call" draggable="true" ondragstart={(e) => drag(e, r.name)} onclick={() => oninsert(r.name)} title={sda(r.type) ? T.constantSda : T.constant}>
              <code>{r.name}</code><span class="muted">{sda(r.type) ? T.constantSda : T.constant}</span>
            </button>
          </div>
        {/if}
      </div>
    {/each}
    {#if rows.length}<button class="icon edit" onclick={onedit}>{T.edit}</button>{/if}
  {/if}
</div>

<style>
  .pal {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
  }
  .pad {
    padding: 2px 6px;
    margin: 4px 0;
  }
  button.add {
    align-self: flex-start;
    margin: 4px 6px;
    padding: 6px 12px;
  }
  .head {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) minmax(0, auto);
    align-items: center;
    gap: 2px;
    min-width: 0;
  }
  .caret,
  .name,
  .call,
  .icon {
    background: none;
    color: var(--text);
    border-radius: 6px;
  }
  .caret {
    padding: 4px 6px;
    color: var(--text2);
    min-height: 30px;
  }
  .name {
    padding: 4px 6px;
    font-weight: 600;
    cursor: grab;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    min-height: 30px;
  }
  .meta {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    padding-right: 4px;
    text-align: right;
  }
  .name {
    text-align: left;
    justify-content: flex-start;
    white-space: nowrap;
  }
  .caret:hover,
  .name:hover,
  .call:hover,
  .icon:hover {
    background: var(--hover);
  }
  .calls {
    display: flex;
    flex-direction: column;
    padding-left: 22px;
    margin-bottom: 4px;
  }
  .call {
    display: flex;
    gap: 8px;
    align-items: baseline;
    justify-content: flex-start;
    text-align: left;
    padding: 4px 6px;
    cursor: grab;
    font-size: 12px;
    min-height: 30px;
    flex-wrap: wrap;
    white-space: normal;
    min-width: 0;
  }
  .call span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .icon {
    color: var(--primary);
    font-size: 12px;
    align-self: flex-start;
    margin-top: 6px;
    padding: 4px 6px;
  }
</style>
