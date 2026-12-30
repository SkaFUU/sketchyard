<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { t } from '../lib/i18n.svelte';
  import { dialog } from '../lib/dialog.svelte';

  let text = $state('');
  let secret = $state('');
  let checked = $state(false);
  let inputEl = $state<HTMLInputElement>();
  const d = $derived(dialog.cur);
  $effect(() => {
    if (d) {
      text = d.input?.value ?? '';
      secret = '';
      checked = false;
      queueMicrotask(() => inputEl?.focus());
    }
  });
  const okEnabled = $derived(!d?.input?.expect || text.trim() === d.input.expect);
  function close(v: string | null) {
    const c = dialog.cur;
    dialog.cur = null;
    c?.resolve(v);
  }
  function take() {
    if (d?.secret && secret) d.secret.set(secret);
    d?.check?.set(checked);
    secret = '';
  }
  function submit(e: Event) {
    e.preventDefault();
    if (!okEnabled) return;
    take();
    close(d?.input ? text.trim() : 'ok');
  }
</script>

{#if d}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="backdrop" onclick={() => close(null)} onkeydown={(e) => e.key === 'Escape' && close(null)}>
    <div class="dlg card" onclick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={d.title} tabindex="-1">
    <form class="inner" onsubmit={submit}>
      <h2>{d.title}</h2>
      {#if d.message}<p class="msg">{d.message}</p>{/if}
      {#if d.input}
        <label class="field">{d.input.label}
          <input bind:this={inputEl} bind:value={text} placeholder={d.input.placeholder ?? ''} autocomplete="off" spellcheck="false" />
        </label>
      {/if}
      {#if d.check}
        <label class="check"><input type="checkbox" bind:checked /><span>{d.check.label}</span></label>
        {#if checked && d.check.hint}<p class="msg">{d.check.hint}</p>{/if}
      {/if}
      {#if d.secret}
        <label class="field">{(checked && d.check?.secretLabel) || d.secret.label}
          <input type="password" bind:value={secret} autocomplete="new-password" spellcheck="false" maxlength="256" />
        </label>
      {/if}
      <div class="row actions">
        <span class="grow"></span>
        <button type="button" class="flat" onclick={() => close(null)}>{t('Cancel')}</button>
        {#if d.alt}<button type="button" class="flat" onclick={() => { take(); close('alt'); }}>{d.alt}</button>{/if}
        <button type="submit" class:warnbtn={d.danger} disabled={!okEnabled}>{d.ok ?? 'OK'}</button>
      </div>
    </form>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: grid;
    place-items: center;
    z-index: 200;
    padding: 16px;
  }
  .dlg {
    width: min(460px, 100%);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .inner {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .dlg h2 {
    margin: 0;
  }
  .msg {
    margin: 0;
    color: var(--text2);
    line-height: 1.45;
    white-space: pre-wrap;
    max-height: 60vh;
    overflow: auto;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .warnbtn {
    background: var(--err);
  }
  .warnbtn:hover:not(:disabled) {
    background: color-mix(in srgb, var(--err) 85%, black);
  }
</style>
