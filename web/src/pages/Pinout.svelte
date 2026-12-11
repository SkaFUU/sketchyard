<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { get, enc } from '../lib/api';
  import { t } from '../lib/i18n.svelte';
  import BoardImage, { type BoardData } from '../components/BoardImage.svelte';
  import { pinFunctions, type LayoutPin } from '../lib/pinsvg';
  import { pinMarks } from '../lib/iomarks';
  import { loadModules } from '../lib/modules.svelte';

  let { query }: { query: Record<string, string> } = $props();

  interface Resp {
    board: BoardData | null;
    fqbn: string;
    title?: string;
    items?: { name: string; pin?: number | null; pin2?: number; type: string }[];
    issues?: { row: number; level: 'error' | 'warn'; text: string }[];
  }
  let data = $state<Resp | null>(null);
  let err = $state('');

  const url = $derived(query.device ? `api/pinout?device=${enc(query.device)}` : `api/pinout?core=${enc(query.core ?? '')}&fqbn=${enc(query.fqbn ?? '')}`);
  $effect(() => {
    // Modul-Manifeste mit laden: Pin-Regeln der Markierung (iomarks)
    Promise.all([get<Resp>(url), loadModules()])
      .then(([r]) => (data = r))
      .catch((e) => (err = (e as Error).message));
  });

  // dieselben Regeln und Server-Hinweise wie der E/A-Reiter
  const marks = $derived(data?.board ? pinMarks(data.items ?? [], data.board.pins, data.issues ?? [], data.board.family) : {});
  const layout = $derived(data?.board?.layouts[0]);
  /** Stiftleiste in Reihenfolge: links oben → unten, dann rechts */
  const rows = $derived(
    layout
      ? [
          ...layout.left.filter((p) => p.kind !== 'gap').map((p, i) => ({ p, side: 'L', n: i + 1 })),
          // doppelte Leiste (D1 Mini ESP32): innere Reihen Li/Ri
          ...(layout.leftIn ?? []).filter((p) => p.kind !== 'gap').map((p, i) => ({ p, side: 'Li', n: i + 1 })),
          ...(layout.rightIn ?? []).filter((p) => p.kind !== 'gap').map((p, i) => ({ p, side: 'Ri', n: i + 1 })),
          ...layout.right.filter((p) => p.kind !== 'gap').map((p, i) => ({ p, side: 'R', n: i + 1 })),
        ]
      : [],
  );
  const facts = (lp: LayoutPin) => data?.board?.pins.find((x) => x.gpio === lp.gpio);
</script>

<div class="pinout">
  <div class="row noprint">
    <a href="#/" class="small">← {t('To the overview')}</a>
    <span class="grow"></span>
    <button onclick={() => print()}>{t('Print')}</button>
  </div>
  {#if err}<div class="notice err">{err}</div>{/if}
  {#if data && !data.board}<div class="notice">{t('No pin data for this board.')}</div>{/if}
  {#if data?.board}
    <h1>{t('Pinout')}: {layout?.title ?? data.board.title}{#if data.title}{' – '}{data.title}{/if}</h1>
    <p class="muted small">{t('L = left, R = right header, counted from the top')}{#if layout?.leftIn} · {t('double header: L/R = outer row, Li/Ri = inner row')}{/if} · FQBN <code>{data.fqbn}</code> · {t('Chip')}: {data.board.title} · {t('top view')}</p>
    <div class="img">
      <BoardImage board={data.board} {marks} big />
    </div>
    {#each data.issues ?? [] as x, i (i)}
      <div class="small iss" class:err={x.level === 'error'}>{x.level === 'error' ? '✖' : '⚠'} {x.row >= 0 ? `${data.items?.[x.row]?.name ?? '?'}: ` : ''}{x.text}</div>
    {/each}
    {#if layout}
      <table class="small tab">
        <thead><tr><th title={t('L = left, R = right header, counted from the top')}>#</th><th>{t('Print on board')}</th><th>GPIO</th><th>{t('Functions')}</th><th>{t('Note')}</th>{#if data.items}<th>{t('Used by')}</th>{/if}</tr></thead>
        <tbody>
          {#each rows as r (r.side + r.n)}
            {@const f = facts(r.p)}
            <tr class:pw={r.p.kind !== 'gpio'}>
              <td class="nw">{r.side}{r.n}</td>
              <td class="mono nw">{r.p.silk}</td>
              <td class="mono">{r.p.gpio ?? ''}</td>
              <td>{f ? pinFunctions(f) : ''}</td>
              <td>{f ? (f.error ?? f.onboard ?? f.strap ?? f.warn ?? f.note ?? '') : ''}</td>
              {#if data.items}<td>{r.p.gpio !== undefined ? (marks[r.p.gpio]?.name ?? '') : ''}</td>{/if}
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
    <p class="muted small">{t('Source')}: {layout?.source ?? ''}{layout ? ' · ' : ''}{data.board.source}.{#if layout?.checked === 'wokwi'}{' '}<em>{t('Orientation from the manufacturer documents, cross-checked with Wokwi data; not checked on a real board.')}</em>{:else if layout && layout.checked !== 'real'}{' '}<em>{t('Orientation from the manufacturer documents, not checked on a real board.')}</em>{/if} {t('Sketchyard draws the board itself from its pin file – check the print on your board.')}</p>
  {/if}
</div>

<style>
  .pinout {
    max-width: 900px;
  }
  .img {
    max-width: 640px;
  }
  .tab {
    width: 100%;
    margin-top: 12px;
  }
  .tab td,
  .tab th {
    padding: 3px 6px;
    text-align: left;
  }
  .nw {
    white-space: nowrap;
  }
  .iss {
    color: var(--warn-text);
    margin-top: 4px;
  }
  .iss.err {
    color: var(--err);
  }
  tr.pw {
    color: var(--text2);
  }
  @media print {
    :global(body) {
      background: #fff !important;
      color: #000 !important;
    }
    :global(aside),
    :global(.toasts),
    .noprint {
      display: none !important;
    }
    :global(.layout) {
      display: block !important;
    }
    :global(main) {
      width: auto !important;
      overflow: visible !important;
      padding: 0 !important;
      margin: 0 !important;
    }
    .pinout {
      max-width: none;
      color: #000;
    }
    .img {
      max-width: 120mm;
    }
    .img :global(svg) {
      max-height: 150mm !important;
    }
    .tab {
      font-size: 9pt;
      page-break-inside: auto;
    }
    .tab tr {
      page-break-inside: avoid;
    }
  }
  @page {
    size: A4;
    margin: 12mm;
  }
</style>
