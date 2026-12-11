<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // Projekt-Assistent (A35): Module ankreuzen, der Server schlägt Pins vor (dieselbe Zuteilung wie beim Anlegen)
  import { post } from '../lib/api';
  import { t } from '../lib/i18n.svelte';
  import { ioText as T } from '../lib/texts';
  import type { BoardValue } from '../lib/types';

  interface Row {
    name: string;
    type: string;
    pin?: number;
    pin2?: number;
    pins?: Record<string, number>;
    address?: number;
    index?: number;
  }
  interface Result {
    offered: { id: string; title: string; group: 'basic' | 'sensor' | 'hardware' }[];
    existing?: number;
    io: Row[];
    skipped: { type: string; name: string; reason: string }[];
  }
  let { board, profile, picks = $bindable() }: { board: BoardValue; profile?: string; picks: Record<string, number> } = $props();

  let res = $state<Result | null>(null);
  let err = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const list = $derived(Object.entries(picks).filter(([, n]) => n > 0).map(([type, count]) => ({ type, count })));

  $effect(() => {
    const body = { core: board.core, fqbn: board.fqbn, options: board.options, profile, modules: list };
    clearTimeout(timer);
    if (!board.fqbn || !board.core) return;
    timer = setTimeout(async () => {
      try {
        res = await post<Result>('api/assist/pins', body);
        err = '';
        // Module, die das Board nicht kann (Board gewechselt), fallen aus der Auswahl
        const ok = new Set(res.offered.map((m) => m.id));
        for (const k of Object.keys(picks)) if (!ok.has(k)) delete picks[k];
      } catch (e) {
        err = String((e as Error).message ?? e);
      }
    }, 250);
  });

  const groups = $derived([
    { id: 'basic', title: t('Inputs and outputs') },
    { id: 'sensor', title: T.sensorGroup },
    { id: 'hardware', title: T.hwGroup },
  ]);
  const title = (id: string) => res?.offered.find((m) => m.id === id)?.title ?? id;
  function setCount(id: string, v: number) {
    const n = Math.max(0, Math.min(8, Math.floor(v) || 0));
    if (n) picks[id] = n;
    else delete picks[id];
  }
  /** Pins einer Zeile als Text: GPIO21/22, CS 5, DC 2 … */
  function pinsText(r: Row): string {
    if (r.pin === undefined) return t('no pin (network)');
    const p = [`GPIO${r.pin}${r.pin2 !== undefined ? `/${r.pin2}` : ''}`];
    for (const [k, g] of Object.entries(r.pins ?? {})) p.push(`${k.toUpperCase()} GPIO${g}`);
    if (r.address !== undefined) p.push(`0x${r.address.toString(16)}`);
    if (r.index) p.push(t('sensor {n}', { n: r.index + 1 }));
    return p.join(', ');
  }
  const added = $derived(res ? res.io.slice(res.existing ?? 0) : []);
</script>

{#if res && res.offered.length}
  <h2>{t('Modules (optional)')}</h2>
  <p class="muted small">{t('Tick what you connect – Sketchyard suggests free pins that pass the pin check and fills the pin table. Everything stays changeable afterwards.')}</p>
  {#each groups as g (g.id)}
    {@const mods = res.offered.filter((m) => m.group === g.id)}
    {#if mods.length}
      <fieldset class="grp">
        <legend class="small">{g.title}</legend>
        <div class="mods">
          {#each mods as m (m.id)}
            <label class="mod" class:on={(picks[m.id] ?? 0) > 0}>
              <input type="checkbox" checked={(picks[m.id] ?? 0) > 0} onchange={(e) => setCount(m.id, (e.target as HTMLInputElement).checked ? 1 : 0)} />
              <span class="grow">{m.title}</span>
              {#if (picks[m.id] ?? 0) > 0}
                <input class="cnt" type="number" min="1" max="8" value={picks[m.id]} aria-label={t('Number of {name}', { name: m.title })} onchange={(e) => setCount(m.id, Number((e.target as HTMLInputElement).value))} />
              {/if}
            </label>
          {/each}
        </div>
      </fieldset>
    {/if}
  {/each}
  {#if added.length || res.skipped.length}
    <div class="card inner small">
      {#if added.length}
        <strong>{t('Suggested pins:')}</strong>
        <ul>{#each added as r (r.name)}<li><code>{r.name}</code> – {title(r.type)}: {pinsText(r)}</li>{/each}</ul>
      {/if}
      {#if res.skipped.length}
        <div class="warn-text"><strong>{t('Not placed – add by hand in the pin table if needed:')}</strong></div>
        <ul>{#each res.skipped as s, i (i)}<li>{title(s.type)}: {s.reason}</li>{/each}</ul>
      {/if}
    </div>
  {/if}
{/if}
{#if err}<div class="notice small">{err}</div>{/if}

<style>
  .grp {
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 6px 10px 10px;
    margin: 0 0 8px;
  }
  .mods {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 6px;
  }
  .mod {
    display: flex;
    gap: 8px;
    align-items: center;
    cursor: pointer;
    min-height: 32px;
  }
  .mod.on {
    font-weight: 600;
  }
  .mod input[type='checkbox'] {
    width: 18px;
    height: 18px;
    flex: none;
  }
  .cnt {
    width: 56px;
  }
  .inner {
    padding: 8px 12px;
  }
  ul {
    margin: 4px 0 6px;
    padding-left: 18px;
  }
</style>
