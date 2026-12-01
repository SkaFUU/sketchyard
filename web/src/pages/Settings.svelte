<script lang="ts">
  import { onMount } from 'svelte';
  import { get, put } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import CodeBox from '../components/CodeBox.svelte';

  let secrets = $state('');
  let saved = $state('');
  let info = $state<{ version: string; data: string; port: number } | null>(null);

  onMount(async () => {
    secrets = saved = (await get<{ text: string }>('api/secrets')).text;
    info = await get('api/info');
  });
  async function save() {
    if (await tryDo(() => put('api/secrets', { text: secrets }), 'secrets.yaml gespeichert')) saved = secrets;
  }
</script>

<h1>Einstellungen</h1>
<div class="stack">
  <div class="card stack">
    <div class="row"><h2 class="grow">secrets.yaml</h2><button disabled={secrets === saved} onclick={save}>Speichern</button></div>
    <p class="muted small">Passwörter und Zugangsdaten. In Gerätedefinitionen mit <code>!secret name</code> verwenden, z. B. <code>password: !secret ota_passwort</code>. Liegt nur im Datenordner, nie im Projekt-Code.</p>
    <CodeBox bind:value={secrets} language="yaml" height="260px" onsave={save} />
  </div>
  {#if info}
    <div class="card">
      <h2>Über</h2>
      <table>
        <tbody>
          <tr><td class="muted">Version</td><td>{info.version}</td></tr>
          <tr><td class="muted">Datenordner</td><td class="mono">{info.data}</td></tr>
          <tr><td class="muted">Port</td><td>{info.port}</td></tr>
          <tr><td class="muted">Build</td><td>arduino-cli (GPL-3.0, wird als eigenes Programm aufgerufen) – <a href="https://github.com/arduino/arduino-cli" target="_blank" rel="noreferrer">Quellcode</a></td></tr>
        </tbody>
      </table>
      <p class="muted small">Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not affiliated with Arduino.</p>
    </div>
  {/if}
</div>
