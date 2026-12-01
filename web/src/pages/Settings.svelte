<script lang="ts">
  import { onMount } from 'svelte';
  import { get, put } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import CodeBox from '../components/CodeBox.svelte';

  let secrets = $state('');
  let saved = $state('');
  let info = $state<{ version: string; data: string; port: number; ha: boolean } | null>(null);

  interface MqttStatus {
    connected: boolean;
    source?: string;
    error?: string;
  }
  let mq = $state<MqttStatus | null>(null);
  let mqUrl = $state('');
  let mqUser = $state('');
  let mqSecret = $state('');
  let mqSaved = $state('');

  async function loadMqtt() {
    mq = await get<MqttStatus>('api/mqtt');
  }
  onMount(async () => {
    secrets = saved = (await get<{ text: string }>('api/secrets')).text;
    info = await get('api/info');
    const s = await get<{ mqtt?: { url: string; username?: string; passwordSecret?: string } }>('api/settings');
    mqUrl = s.mqtt?.url ?? '';
    mqUser = s.mqtt?.username ?? '';
    mqSecret = s.mqtt?.passwordSecret ?? '';
    mqSaved = `${mqUrl}|${mqUser}|${mqSecret}`;
    await loadMqtt();
  });
  async function save() {
    if (await tryDo(() => put('api/secrets', { text: secrets }), 'secrets.yaml gespeichert')) saved = secrets;
  }
  async function saveMqtt() {
    if (await tryDo(() => put('api/settings', { mqtt: { url: mqUrl, username: mqUser, passwordSecret: mqSecret } }), 'MQTT gespeichert')) {
      mqSaved = `${mqUrl}|${mqUser}|${mqSecret}`;
      setTimeout(loadMqtt, 1500);
    }
  }
</script>

<h1>Einstellungen</h1>
<div class="stack">
  <div class="card stack">
    <div class="row"><h2 class="grow">secrets.yaml</h2><button disabled={secrets === saved} onclick={save}>Speichern</button></div>
    <p class="muted small">Passwörter und Zugangsdaten. In Gerätedefinitionen mit <code>!secret name</code> verwenden, z. B. <code>password: !secret ota_passwort</code>. Liegt nur im Datenordner, nie im Projekt-Code.</p>
    <CodeBox bind:value={secrets} language="yaml" height="260px" onsave={save} />
  </div>

  <div class="card stack">
    <div class="row">
      <h2 class="grow">MQTT (Home Assistant)</h2>
      {#if mq}
        {#if mq.connected}<span class="badge ok">verbunden · {mq.source}</span>
        {:else if mq.source}<span class="badge err" title={mq.error ?? ''}>nicht verbunden{mq.error ? ` – ${mq.error}` : ''}</span>
        {:else}<span class="badge">aus</span>{/if}
      {/if}
    </div>
    <p class="muted small">Pro Gerät erscheinen in Home Assistant: <strong>Online</strong>, <strong>Firmware</strong> (Update – „Installieren“ flasht per OTA) und ein Knopf <strong>Bauen</strong>.</p>
    {#if info?.ha && mq?.source === 'Home Assistant (Mosquitto)'}
      <p class="small">Läuft als Home-Assistant-App: Die Zugangsdaten kommen automatisch von der Mosquitto-App.</p>
    {:else}
      <div class="grid2">
        <label class="field">Broker <input bind:value={mqUrl} placeholder="mqtt://192.168.1.10:1883 – leer = aus" /></label>
        <label class="field">Benutzer <input bind:value={mqUser} /></label>
        <label class="field">Passwort aus secrets.yaml (Name) <input bind:value={mqSecret} placeholder="z. B. mqtt_passwort" /></label>
      </div>
      <div class="row"><span class="grow"></span><button disabled={`${mqUrl}|${mqUser}|${mqSecret}` === mqSaved} onclick={saveMqtt}>Speichern und verbinden</button></div>
    {/if}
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

<style>
  .grid2 {
    display: grid;
    grid-template-columns: 2fr 1fr 1fr;
    gap: 12px;
  }
  @media (max-width: 900px) {
    .grid2 {
      grid-template-columns: 1fr;
    }
  }
</style>
