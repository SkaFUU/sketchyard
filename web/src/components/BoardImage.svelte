<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script module lang="ts">
  import type { BoardLayout, PinFacts } from '../lib/pinsvg';
  export interface BoardData {
    family: string;
    title: string;
    pins: PinFacts[];
    source: string;
    layouts: BoardLayout[];
    suggest: { board: string; name: string }[];
  }
</script>

<script lang="ts">
  import { boardSvg, pinFunctions, pinState, type PinMark } from '../lib/pinsvg';
  import { t } from '../lib/i18n.svelte';

  let {
    board,
    marks = {},
    sel = null,
    onpin,
    pinoutHref,
    onsuggest,
    big = false,
  }: {
    board: BoardData;
    marks?: Record<number, PinMark>;
    sel?: number | null;
    /** Klick auf einen GPIO-Pin im Bild */
    onpin?: (gpio: number) => void;
    /** Link zur druckbaren Pinout-Seite */
    pinoutHref?: string;
    /** Vorschlag „Board genauer wählen“ anklickbar (Board-Auswahl) */
    onsuggest?: (board: string) => void;
    big?: boolean;
  } = $props();

  let which = $state(0);
  let width = $state(600);
  const layout = $derived(board.layouts[Math.min(which, board.layouts.length - 1)]);
  const titles = $derived(
    Object.fromEntries(
      board.pins.map((p) => {
        const m = marks[p.gpio];
        const bits = [p.label, pinFunctions(p), m ? (/^[←→]/.test(m.name) ? m.name : `→ ${m.name}`) : '', p.onboard ? `${t('used by')}: ${p.onboard}` : '', p.fixed ? `${t('built in')}: ${p.fixed}` : '', p.error ?? p.strap ?? p.warn ?? ''].filter(Boolean);
        return [p.gpio, bits.join(' · ')];
      }),
    ),
  );
  let zoom = $state(false);
  const svg = $derived(layout ? boardSvg(layout, board.pins, { marks, sel, titles, interactive: !!onpin, compact: !big && !zoom && width < 520 }) : '');
  /** Quelle kurz: nur der Dokumentname (Eigenname); die englischen Einzelheiten stehen im Tooltip und auf der Pinout-Seite (O3) */
  const shortSource = (s: string) => s.split(/[:;,(]/)[0].trim();
  const absent = $derived(layout ? Object.entries(layout.absent).filter(([g]) => pinState(board.pins.find((p) => p.gpio === Number(g))) !== 'off') : []);

  function pick(e: Event) {
    const g = (e.target as Element).closest?.('[data-gpio]')?.getAttribute('data-gpio');
    if (g !== null && g !== undefined && onpin) onpin(Number(g));
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(e);
    }
  }
</script>

<div class="bimg" bind:clientWidth={width}>
  {#if layout}
    {#if board.layouts.length > 1}
      <div class="row small">
        <span class="muted">{t('Board layout:')}</span>
        {#each board.layouts as l, i (l.id)}<button class="small chip" class:on={i === which} onclick={() => (which = i)}>{l.title}</button>{/each}
      </div>
    {/if}
    {#if !big}
      <!-- O3: im schmalen Panel sind die Beschriftungen klein – vergrößern (dann seitlich schiebbar) -->
      <div class="row small zoomrow"><span class="grow"></span><button class="small flat" onclick={() => (zoom = !zoom)} aria-pressed={zoom}>{zoom ? t('Smaller') : `🔍 ${t('Enlarge')}`}</button></div>
    {/if}
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="svg" class:big class:zoom={zoom && !big} class:click={!!onpin} onclick={pick} onkeydown={key}>{@html svg}</div>
    <div class="legend small muted">
      {#if Object.keys(marks).length}
        <span><i style="background:#2e7d32"></i>{t('used')}</span>
        <span><i style="background:#e65100"></i>{t('used – note')}</span>
        <span><i style="background:#c62828"></i>{t('used – error')}</span>
      {/if}
      <span><i class="ring"></i>{t('take care (boot/serial/onboard)')}</span>
      <span><i style="background:#c4c4c4"></i>{t('not usable')}</span>
      <span><i style="background:#4f6d8a"></i>{t('supply (+)')}</span>
      <span><i style="background:#3a3a3a"></i>GND</span>
    </div>
    {#each absent as [g, why] (g)}<div class="small muted">GPIO{g}: {why}</div>{/each}
    <!-- Pinout-Seite (big) nennt Quelle und Prüfstufe selbst unter der Tabelle -->
    {#if !big}<div class="small muted">{layout.title} · {t('own drawing, top view')} · {t('Source')}: <span title={layout.source}>{shortSource(layout.source)}</span>{#if layout.checked === 'wokwi'} · <em>{t('Orientation from the manufacturer documents, cross-checked with Wokwi data; not checked on a real board.')}</em>{:else if layout.checked !== 'real'} · <em>{t('Orientation from the manufacturer documents, not checked on a real board.')}</em>{/if}{#if pinoutHref} · <a href={pinoutHref} target="_blank" rel="noreferrer">{t('Pinout to print')}</a>{/if}</div>{/if}
  {:else}
    <div class="notice info small">
      {t('No picture for this board – the list shows the pins of the chip ({chip}).', { chip: board.title })}
      {#if board.suggest.length}
        <div style="margin-top:4px">
          {t('Choose the board more exactly:')}
          {#each board.suggest as s, i (s.board)}{i ? ', ' : ' '}{#if onsuggest}<button class="link" onclick={() => onsuggest(s.board)}>{s.name}</button>{:else}<b>{s.name}</b>{/if}{/each}
        </div>
      {/if}
    </div>
    <details open={big}>
      <summary class="small">{t('Pins of the chip ({n})', { n: board.pins.length })}</summary>
      <table class="small plist">
        <tbody>
          {#each board.pins as p (p.gpio)}
            <tr class:off={pinState(p) === 'off'}>
              <td class="mono">{p.label}</td>
              <td>{pinFunctions(p)}</td>
              <td>{#if marks[p.gpio]}<b>{marks[p.gpio].name}</b> {/if}{p.error ?? p.onboard ?? p.strap ?? p.warn ?? p.note ?? ''}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </details>
  {/if}
</div>

<style>
  .bimg {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .svg :global(svg) {
    width: 100%;
    height: auto;
    display: block;
  }
  /* Maus: kompakt; Finger (Handy/Tablet): volle Größe, damit jeder Pin gut zu treffen ist */
  @media (pointer: fine) {
    .svg :global(svg) {
      max-height: 440px;
    }
  }
  .svg.big :global(svg) {
    max-height: none;
  }
  .svg.zoom {
    overflow: auto;
    max-height: 70vh;
  }
  .svg.zoom :global(svg) {
    width: 200%;
    max-height: none;
  }
  .zoomrow {
    margin-bottom: -4px;
  }
  .svg.click :global([data-gpio]) {
    cursor: pointer;
  }
  .svg :global([data-gpio]:focus-visible) {
    outline: 2px solid var(--primary);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
  }
  .legend i {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    margin-right: 4px;
    vertical-align: -1px;
  }
  .legend i.ring {
    border: 2.5px solid #e08a00;
    width: 6px;
    height: 6px;
  }
  .chip {
    background: transparent;
    color: inherit;
    border: 1px solid var(--divider);
    border-radius: 999px;
    font-weight: 400;
  }
  .chip.on {
    border-color: var(--primary);
    color: var(--primary);
  }
  .plist td {
    padding: 3px 6px;
  }
  tr.off {
    opacity: 0.55;
  }
</style>
