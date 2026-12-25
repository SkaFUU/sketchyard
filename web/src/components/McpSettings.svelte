<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Einstellungen der KI-Schnittstelle (MCP, A25): Schalter, Schlüssel, Adresse, Aktivität -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { get, put, post, del } from '../lib/api';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { confirmBox } from '../lib/dialog.svelte';
  import { live, type McpState } from '../lib/live.svelte';
  import { t, locale } from '../lib/i18n.svelte';

  let { info }: { info: { port: number; ha: boolean; docker?: boolean } | null } = $props();

  let loaded = $state<McpState | null>(null);
  const m = $derived(live.mcp ?? loaded);
  /** Neuer Schlüssel – nur bis zum Verlassen der Seite sichtbar, der Server speichert ihn nicht */
  let token = $state('');
  let showAll = $state(false);

  onMount(async () => {
    loaded = await get<McpState>('api/mcp').catch(() => null);
  });

  async function setSwitch(key: 'enabled' | 'write' | 'flash' | 'create', v: boolean) {
    const r = await tryDo(() => put<McpState>('api/mcp', { [key]: v }), t('Saved'));
    if (r) loaded = r;
  }
  async function newToken() {
    if (m?.hasToken && !(await confirmBox(t('New key'), t('The old key stops working immediately. AI clients that use it must get the new one.'), t('Create new key')))) return;
    const r = await tryDo(() => post<{ token: string }>('api/mcp/token'));
    if (r) token = r.token;
  }
  async function deleteToken() {
    if (!(await confirmBox(t('Delete key'), t('AI clients can then no longer connect.'), t('Delete'), true))) return;
    if (await tryDo(() => del('api/mcp/token'), t('Deleted'))) token = '';
  }
  async function clearActivity() {
    await tryDo(() => del('api/mcp/activity'));
  }
  async function copy(s: string) {
    try {
      await navigator.clipboard.writeText(s);
      toast(t('Copied'));
    } catch {
      toast(t('Copying is not possible here - select the text and copy it by hand'), true);
    }
  }

  /** Adresse für den KI-Client: eigener Port (HA: Pflicht für das LAN), sonst der App-Port (Docker) */
  const url = $derived.by(() => {
    if (!m) return '';
    const host = location.hostname || '<server>';
    if (m.listening) return `http://${host}:${m.listening}/mcp`;
    if (info && !info.ha) return `${location.protocol}//${location.host}${location.pathname.replace(/[^/]*$/, '')}mcp`;
    return '';
  });
  const cmd = $derived(url ? `claude mcp add --transport http sketchyard ${url} --header "Authorization: Bearer ${token || '<key>'}"` : '');
  /** Alternative ohne `claude`-Befehl: Eintrag für .mcp.json im Projektordner */
  const json = $derived(
    url ? JSON.stringify({ mcpServers: { sketchyard: { type: 'http', url, headers: { Authorization: `Bearer ${token || '<key>'}` } } } }, null, 2) : ''
  );
  const fmt = (s: string) => new Date(s).toLocaleString(locale());
</script>

<div class="card stack">
  <h2>{t('AI interface (MCP)')}</h2>
  <p class="muted small">{t('Lets an AI client such as Claude Code read your devices and projects, change files and build. Flashing only after you allow it here. Secret values never leave Sketchyard.')}</p>
  {#if m}
    <label class="check"><input type="checkbox" checked={m.enabled} onchange={(e) => setSwitch('enabled', (e.target as HTMLInputElement).checked)} /> {t('AI interface on')}</label>
    {#if m.enabled}
      <label class="check"><input type="checkbox" checked={m.write} onchange={(e) => setSwitch('write', (e.target as HTMLInputElement).checked)} /> {t('Allow changing files and building')}</label>
      <label class="check"><input type="checkbox" checked={m.flash} onchange={(e) => setSwitch('flash', (e.target as HTMLInputElement).checked)} /> {t('Allow flash requests (you allow each one here; protected devices never)')}</label>
      <label class="check"><input type="checkbox" checked={m.create} onchange={(e) => setSwitch('create', (e.target as HTMLInputElement).checked)} /> {t('Allow creating devices (import projects, set device definitions, assign found devices - no deleting)')}</label>

      <h3>{t('Key')}</h3>
      {#if token}
        <div class="notice small">{t('Copy the key now - it is shown only once. Sketchyard stores only a fingerprint of it.')}</div>
        <div class="row"><code class="grow tok">{token}</code><button class="flat small" onclick={() => copy(token)}>{t('Copy')}</button></div>
      {:else if m.hasToken}
        <p class="muted small">{t('Key created {date}.', { date: m.tokenAt ? fmt(m.tokenAt) : '?' })}</p>
      {:else}
        <p class="muted small">{t('No key yet - without a key the interface stays closed.')}</p>
      {/if}
      <div class="row">
        <span class="grow"></span>
        {#if m.hasToken}<button class="flat small" onclick={deleteToken}>{t('Delete key')}</button>{/if}
        <button onclick={newToken}>{m.hasToken ? t('New key') : t('Create key')}</button>
      </div>

      <h3>{t('Address')}</h3>
      {#if m.portError || m.listenError}<div class="notice small err">{m.listenError ?? m.portError}</div>{/if}
      {#if url}
        <div class="row"><code class="grow tok">{url}</code><button class="flat small" onclick={() => copy(url)}>{t('Copy')}</button></div>
        {#if m.hasToken}
          <p class="muted small">{t('Claude Code:')}</p>
          <div class="row"><code class="grow tok">{cmd}</code><button class="flat small" onclick={() => copy(cmd)}>{t('Copy')}</button></div>
          <p class="muted small">{t('Or paste key and address directly into the Claude Code session - the session sets it up. Or as .mcp.json in the project folder:')}</p>
          <div class="row"><pre class="grow tok">{json}</pre><button class="flat small" onclick={() => copy(json)}>{t('Copy')}</button></div>
        {/if}
      {:else if info?.ha}
        <p class="muted small">{t('Reachable from your network only with its own port: Home Assistant → Settings → Apps → Sketchyard → Configuration → mcp_port (e.g. 6063), then restart the app.')}</p>
      {/if}
      <p class="muted small">{t('Only in the home network or via VPN - the connection is not encrypted (http).')}</p>

      <div class="row">
        <h3 class="grow">{t('Activity')}</h3>
        {#if m.activity.length}<button class="flat small" onclick={clearActivity}>{t('Clear')}</button>{/if}
      </div>
      {#if m.activity.length}
        <table class="small act">
          <tbody>
            {#each showAll ? m.activity : m.activity.slice(0, 8) as a (a.at + a.tool + (a.target ?? ''))}
              <tr>
                <td class="muted">{fmt(a.at)}</td>
                <td><code>{a.tool}</code></td>
                <td class="target">{a.target ?? ''}</td>
                <td>{#if a.ok}<span class="ok">✓</span>{:else}<span class="bad" title={t('failed')}>✗</span>{/if}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        {#if m.activity.length > 8 && !showAll}<button class="flat small" onclick={() => (showAll = true)}>{t('Show all ({n})', { n: m.activity.length })}</button>{/if}
      {:else}
        <p class="muted small">{t('No calls yet.')}</p>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .tok {
    word-break: break-all;
    font-size: 12px;
    padding: 6px 8px;
    border-radius: 6px;
    background: var(--bg);
  }
  .act {
    width: 100%;
    border-collapse: collapse;
  }
  .act td {
    padding: 3px 6px 3px 0;
    vertical-align: top;
  }
  .target {
    word-break: break-all;
  }
  .ok {
    color: var(--ok, #2a2);
  }
  .bad {
    color: var(--err, #c33);
  }
</style>
