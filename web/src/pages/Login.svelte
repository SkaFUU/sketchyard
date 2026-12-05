<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Anmeldung ohne Home Assistant (Docker). Erster Start: Passwort mit Einrichtungscode aus dem Container-Log festlegen. -->
<script lang="ts">
  import { post } from '../lib/api';
  import { t } from '../lib/i18n.svelte';

  let { setup }: { setup: boolean } = $props();
  let code = $state('');
  let pw = $state('');
  let pw2 = $state('');
  let err = $state('');
  let busy = $state(false);

  async function go(e: Event) {
    e.preventDefault();
    err = '';
    if (setup && pw !== pw2) {
      err = t('The two passwords differ');
      return;
    }
    busy = true;
    try {
      if (setup) await post('api/auth/setup', { code, password: pw });
      else await post('api/auth/login', { password: pw });
      location.reload();
    } catch (x) {
      err = (x as Error).message;
      busy = false;
    }
  }
</script>

<div class="wrap">
  <form class="card stack" onsubmit={go}>
    <h1>Sketchyard</h1>
    {#if setup}
      <p class="small">{t('First start: choose a password for the app. The setup code is in the log of the container:')}</p>
      <pre class="mono small">docker logs sketchyard</pre>
      <label class="field">{t('Setup code')}<input bind:value={code} autocomplete="off" autocapitalize="characters" required /></label>
      <label class="field">{t('New password (at least 8 characters)')}<input type="password" bind:value={pw} autocomplete="new-password" minlength="8" required /></label>
      <label class="field">{t('Repeat password')}<input type="password" bind:value={pw2} autocomplete="new-password" minlength="8" required /></label>
    {:else}
      <label class="field">{t('Password')}<input type="password" bind:value={pw} autocomplete="current-password" required /></label>
    {/if}
    {#if err}<div class="notice small err">{err}</div>{/if}
    <button type="submit" disabled={busy}>{setup ? t('Set password and sign in') : t('Sign in')}</button>
    {#if location.protocol !== 'https:'}<p class="muted small">{t('Without HTTPS use only in the home network; from outside only via a reverse proxy with HTTPS or a VPN.')}</p>{/if}
  </form>
</div>

<style>
  .wrap {
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  form {
    width: 100%;
    max-width: 360px;
  }
  h1 {
    margin: 0;
  }
  pre {
    margin: 0;
    padding: 6px 8px;
    border-radius: 6px;
    background: var(--bg2, rgba(127, 127, 127, 0.12));
  }
</style>
