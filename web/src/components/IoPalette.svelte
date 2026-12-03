<script lang="ts">
  // Palette: Pins/Komponenten der Pin-Tabelle als Liste. Klick fügt den Aufruf an der Cursorstelle
  // ein, Ziehen legt ihn an der Drop-Stelle ab. Angelegt wird nur in der Tabelle (Gerät-Panel).
  import { get, enc } from '../lib/api';
  import { ioText, paletteText as T } from '../lib/texts';

  interface Row {
    name: string;
    pin: number;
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
    get<{ items: Row[] }>(`api/devices/${enc(device)}/io`)
      .then((d) => (rows = d.items))
      .catch(() => (rows = []));
  });

  /** Aufrufe je Art: [Code-Endung, Text-Schlüssel] – Code wird zu io.NAME<Endung> */
  const OUT: [string, string][] = [['.on()', 'on'], ['.off()', 'off'], ['.toggle()', 'toggle'], ['.set(true)', 'set'], ['.isOn()', 'isOn'], ['.onTime()', 'onTime'], ['.timedOut()', 'timedOut']];
  const IN: [string, string][] = [['.isOn()', 'isOn'], ['.rose()', 'rose'], ['.fell()', 'fell'], ['.stateTime()', 'stateTime']];
  const CALLS: Record<string, [string, string][]> = {
    output: OUT,
    relay: OUT,
    pwm: [['.set(50)', 'setPct'], ['.on()', 'on'], ['.off()', 'off'], ['.value()', 'value']],
    input: IN,
    button: [['.clicked()', 'clicked'], ['.doubleClicked()', 'doubleClicked'], ['.longPressed()', 'longPressed'], ['.isLong()', 'isLong'], ...IN],
    analog: [['.value()', 'value'], ['.raw()', 'raw']],
    pulse: [['.total()', 'total'], ['.perHour()', 'perHour'], ['.count()', 'count'], ['.setTotal(0)', 'setTotal']],
    ds18b20: [['.temperature()', 'temperature'], ['.ok()', 'ok']],
    dht22: [['.temperature()', 'temperature'], ['.humidity()', 'humidity'], ['.ok()', 'ok']],
    bme280: [['.temperature()', 'temperature'], ['.humidity()', 'humidity'], ['.pressure()', 'pressure'], ['.ok()', 'ok']],
    bmp280: [['.temperature()', 'temperature'], ['.pressure()', 'pressure'], ['.ok()', 'ok']],
    sht3x: [['.temperature()', 'temperature'], ['.humidity()', 'humidity'], ['.ok()', 'ok']],
  };
  /** Aufrufe, die etwas tun (Anweisung) – mit ; eingefügt; Abfragen ohne (stehen meist in if (…)) */
  const ACTIONS = new Set(['on', 'off', 'toggle', 'set', 'setPct', 'setTotal']);
  const I2C = ['bme280', 'bmp280', 'sht3x'];
  const calls = (r: Row) => (CALLS[r.type] ?? []).map(([c, k]) => ({ code: `io.${r.name}${c}${ACTIONS.has(k) ? ';' : ''}`, text: T.calls[k] ?? '' }));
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
    {#if !rows.length}<p class="muted small pad">{T.empty}</p>{:else}<p class="muted small pad">{T.hint}</p>{/if}
    {#each rows as r (r.name)}
      <div class="it">
        <div class="head">
          <button class="caret" aria-expanded={!!open[r.name]} aria-label={r.name} onclick={() => (open[r.name] = !open[r.name])}>{open[r.name] ? '▾' : '▸'}</button>
          <button class="name mono" draggable="true" ondragstart={(e) => drag(e, main(r))} onclick={() => oninsert(main(r))} title={`${main(r)} – ${ioText.types[r.type] ?? r.type}, GPIO${r.pin}${r.pin2 !== undefined ? `/${r.pin2}` : ''}${r.label ? ` · ${r.label}` : ''}`}>
            {r.name}
          </button>
          <span class="muted small meta">{ioText.types[r.type] ?? r.type} · {r.pin}{r.pin2 !== undefined ? `/${r.pin2}` : ''}</span>
        </div>
        {#if open[r.name]}
          <div class="calls">
            {#each calls(r) as c (c.code)}
              <button class="call" draggable="true" ondragstart={(e) => drag(e, c.code)} onclick={() => oninsert(c.code)} title={c.code}>
                <code>{c.code.slice(`io.${r.name}`.length)}</code><span class="muted">{c.text}</span>
              </button>
            {/each}
            <button class="call" draggable="true" ondragstart={(e) => drag(e, r.name)} onclick={() => oninsert(r.name)} title={I2C.includes(r.type) ? T.constantSda : T.constant}>
              <code>{r.name}</code><span class="muted">{I2C.includes(r.type) ? T.constantSda : T.constant}</span>
            </button>
          </div>
        {/if}
      </div>
    {/each}
    <button class="icon edit" onclick={onedit}>{T.edit}</button>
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
