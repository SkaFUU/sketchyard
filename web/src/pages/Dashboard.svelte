<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, enc, fmtTime, fwDate } from '../lib/api';
  import { live, onJobFinished } from '../lib/live.svelte';
  import { tryDo } from '../lib/toast.svelte';
  import { go } from '../lib/router.svelte';
  import type { DeviceSummary } from '../lib/types';

  let devices = $state<DeviceSummary[] | null>(null);
  let discovered = $state<{ instance: string; host?: string; ip?: string; port?: number; txt: Record<string, string>; device?: string }[]>([]);

  async function load() {
    devices = await get<DeviceSummary[]>('api/devices');
    discovered = await get('api/discovered');
  }
  onMount(() => {
    void load();
    const off = onJobFinished(() => void load());
    const t = setInterval(() => void load(), 30000);
    return () => {
      off();
      clearInterval(t);
    };
  });

  const busy = (d: DeviceSummary, kind: string) => live.jobs.some((j) => j.device === d.name && j.kind === kind && (j.state === 'running' || j.state === 'queued'));
  const st = (d: DeviceSummary) => live.status[d.name] ?? d.status;

  async function build(d: DeviceSummary) {
    const r = await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/build`));
    if (r) go(`/device/${enc(d.name)}`);
  }
  async function flash(d: DeviceSummary) {
    if (!confirm(`Neueste Firmware von „${d.name}“ per OTA flashen?`)) return;
    const r = await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/flash`));
    if (r) go(`/device/${enc(d.name)}`);
  }
  async function refresh() {
    await tryDo(() => post('api/status/refresh'), 'Status aktualisiert');
    await load();
  }
  const unknown = $derived(discovered.filter((f) => !f.device));
</script>

<div class="row head">
  <h1 class="grow">Geräte</h1>
  <button class="flat" onclick={refresh}>Status prüfen</button>
  <a class="btn" href="#/projects">Sketch importieren</a>
  <a class="btn" href="#/new">+ Gerät</a>
</div>

{#if devices === null}
  <p class="muted">Lade …</p>
{:else if devices.length === 0}
  <div class="card empty stack">
    <h2>Noch keine Geräte</h2>
    <p class="muted">Ein Gerät ist ein Board mit festgelegtem Core, Bibliotheken und OTA-Adresse, das ein Projekt (Sketch) verwendet. Vorhandene Sketches mit <code>sketch.yaml</code> werden beim Import gleich als Gerät angelegt.</p>
    <div class="row"><a class="btn" href="#/projects">Sketch importieren</a><a class="btn" href="#/new">Gerät anlegen</a></div>
  </div>
{:else}
  <div class="grid">
    {#each devices as d (d.name)}
      {@const s = st(d)}
      <div class="card dev">
        <div class="row top">
          <span class="dot" class:on={s?.online} title={s?.online ? `online (${s.via})` : 'offline'}></span>
          <a class="name" href="#/device/{enc(d.name)}">{d.name}</a>
          <span class="grow"></span>
          {#if d.updateDue && d.latestFirmware}<span class="badge info" title="Neuere Firmware gebaut als zuletzt geflasht">Update bereit (Stand {fwDate(d.latestFirmware.id)})</span>{/if}
        </div>
        {#if d.error}
          <div class="notice err small">{d.error}</div>
        {:else}
          <dl>
            <dt>Adresse</dt>
            <dd>{#if d.host}{d.host}{#if s?.ip && s.ip !== d.host} <span class="muted">({s.ip})</span>{/if}{:else}<span class="muted">nicht eingetragen</span>{/if}</dd>
            <dt>Board</dt>
            <dd title={d.fqbn}>{d.board}</dd>
            <dt>Core</dt>
            <dd>{d.core}{#if d.knownBad} <span class="badge warn" title={d.knownBad}>⚠ bekanntes Problem</span>{/if}</dd>
            <dt>Gebaut</dt>
            <dd>
              {#if d.latestFirmware}{fwDate(d.latestFirmware.id)}{d.latestFirmware.version ? ` · v${d.latestFirmware.version}` : ''}
              {:else}<span class="muted">noch nie</span>{/if}
              {#if d.lastBuild && !d.lastBuild.ok}<div><span class="badge err">letzter Build fehlgeschlagen</span> <span class="muted small">{fmtTime(d.lastBuild.at)}</span></div>{/if}
            </dd>
            <dt>Geflasht</dt>
            <dd>
              {#if d.lastFlash}{#if !d.lastFlash.ok}<span class="badge err">Fehler</span> {/if}{fmtTime(d.lastFlash.at)}{d.lastFlash.version ? ` · v${d.lastFlash.version}` : ''}
              {:else}<span class="muted">noch nie (über Sketchyard)</span>{/if}
            </dd>
          </dl>
        {/if}
        <div class="row actions">
          <button onclick={() => build(d)} disabled={!!d.error || busy(d, 'build')}>{#if busy(d, 'build')}<span class="spin"></span>{/if}Bauen</button>
          {#if d.ota || d.error}
            <button onclick={() => flash(d)} disabled={!!d.error || !d.latestFirmware || !d.host || busy(d, 'flash')}>{#if busy(d, 'flash')}<span class="spin"></span>{/if}Flashen</button>
          {:else}
            <a class="btn flat" href="#/device/{enc(d.name)}" title="Dieses Board kann kein OTA (z. B. zu wenig Flash). Flashen per USB auf der Geräteseite.">OTA nicht möglich – nur USB</a>
          {/if}
          <span class="grow"></span>
          {#if d.project}<a class="btn flat" href="#/editor/{enc(d.project)}">Code</a>{/if}
          <a class="btn flat" href="#/device/{enc(d.name)}">Details</a>
        </div>
      </div>
    {/each}
  </div>
{/if}

{#if unknown.length}
  <h2 style="margin-top:28px">Im Netzwerk gefunden <span class="muted small">(ArduinoOTA per mDNS, noch keinem Gerät zugeordnet)</span></h2>
  <div class="card">
    <table>
      <thead><tr><th>Name</th><th>IP</th><th>Port</th><th>Board</th><th>Passwort</th></tr></thead>
      <tbody>
        {#each unknown as f (f.instance)}
          <tr>
            <td>{f.instance.replace('._arduino._tcp.local', '')}</td>
            <td>{f.ip ?? '–'}</td>
            <td>{f.port ?? '–'}</td>
            <td>{f.txt.board ?? '–'}</td>
            <td>{f.txt.auth_upload === 'yes' ? 'ja' : 'nein'}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}

<style>
  .head {
    margin-bottom: 8px;
  }
  .head h1 {
    margin: 0;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
    gap: 16px;
    margin-top: 8px;
  }
  .dev {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .name {
    font-size: 16px;
    font-weight: 500;
    color: var(--text);
    word-break: break-all;
  }
  dl {
    display: grid;
    grid-template-columns: 80px 1fr;
    gap: 4px 10px;
    margin: 0;
  }
  dt {
    color: var(--text2);
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .actions {
    margin-top: auto;
    border-top: 1px solid var(--divider);
    padding-top: 10px;
  }
  .empty {
    max-width: 640px;
  }
</style>
