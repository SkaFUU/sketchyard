<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- „⋯“-Menü für seltenere Aktionen (Gerätekopf, Karten der Übersicht). -->
<script module lang="ts">
  import type { IconName } from './Icon.svelte';
  export type MenuItem = { label: string; run: () => unknown; disabled?: boolean; title?: string; danger?: boolean; icon?: IconName } | null;
</script>

<script lang="ts">
  import { t } from '../lib/i18n.svelte';
  import Icon from './Icon.svelte';

  let { items, label }: { items: MenuItem[]; label?: string } = $props();
  let open = $state(false);
  let root = $state<HTMLElement>();
  $effect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root?.contains(e.target as Node)) open = false;
    };
    addEventListener('pointerdown', close, true);
    addEventListener('keydown', close, true);
    return () => {
      removeEventListener('pointerdown', close, true);
      removeEventListener('keydown', close, true);
    };
  });
</script>

<span class="more" bind:this={root}>
  <button class="flat icon" onclick={() => (open = !open)} aria-haspopup="menu" aria-expanded={open} title={label ?? t('More actions')} aria-label={label ?? t('More actions')}>⋯</button>
  {#if open}
    <div class="pop card" role="menu">
      {#each items as it, i (i)}
        {#if it}
          <button role="menuitem" class="flat" class:danger={it.danger} disabled={it.disabled} title={it.title} onclick={() => ((open = false), it.run())}>{#if it.icon}<Icon name={it.icon} />{/if}<span>{it.label}</span></button>
        {:else}
          <hr />
        {/if}
      {/each}
    </div>
  {/if}
</span>

<style>
  .more {
    position: relative;
    display: inline-flex;
  }
  .icon {
    padding: 6px 10px;
    font-size: 16px;
    line-height: 1;
  }
  .pop {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 120;
    min-width: 200px;
    max-width: min(320px, 90vw);
    padding: 4px;
    display: flex;
    flex-direction: column;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  }
  .pop button {
    justify-content: flex-start;
    text-align: left;
    min-height: 34px;
    color: var(--text);
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .pop button :global(.ic) {
    color: var(--text2);
  }
  .pop button.danger :global(.ic) {
    color: var(--err);
  }
  .pop button.danger {
    color: var(--err);
  }
  .pop button:disabled {
    color: var(--text2);
  }
  hr {
    border: none;
    border-top: 1px solid var(--divider);
    margin: 4px 0;
  }
</style>
