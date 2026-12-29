<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Was die neuere Geräte-Bibliothek diesem Gerät bringt (Übersicht, Installieren, Bausteine). -->
<script lang="ts">
  import type { LibUpdate } from '../lib/types';
  import { t } from '../lib/i18n.svelte';

  let { u, max = 3 }: { u: LibUpdate; max?: number } = $props();
  let all = $state(false);
  const list = $derived(all ? u.changes : u.changes.slice(0, max));
</script>

{#if list.length}
  <ul class="news">
    {#each list as c (c)}<li>{c}</li>{/each}
    {#if u.changes.length > list.length}<li class="more"><button class="linkish" onclick={() => (all = true)}>{t('{n} more', { n: u.changes.length - list.length })}</button></li>{/if}
  </ul>
{/if}

<style>
  .news {
    margin: 4px 0 0;
    padding-left: 18px;
    color: var(--text2);
    overflow-wrap: anywhere;
  }
  .more {
    list-style: none;
  }
  .linkish {
    background: none;
    border: 0;
    padding: 4px 0;
    min-height: 0;
    color: var(--primary);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
</style>
