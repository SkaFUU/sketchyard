<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, put, patch, del, enc, fmtBytes, fmtTime, fwDate } from '../lib/api';
  import { live, onJobFinished } from '../lib/live.svelte';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { route, go } from '../lib/router.svelte';
  import JobLog from '../components/JobLog.svelte';
  import CodeBox from '../components/CodeBox.svelte';
  import BoardPicker from '../components/BoardPicker.svelte';
  import { specLabel, type BoardValue, type DeviceSummary, type LibSpec } from '../lib/types';

  let { name }: { name: string } = $props();

  type Detail = DeviceSummary & { yaml: string; libraries: LibSpec[]; options: Record<string, string> };
  interface Fw {
    id: string;
    version?: string;
    core: string;
    fqbn: string;
    flashBytes?: number;
    flashMax?: number;
    ramBytes?: number;
    files: string[];
    flashed?: boolean;
    problems: string[];
  }
  let dev = $state<Detail | null>(null);
  let fws = $state<Fw[]>([]);
  let yaml = $state('');
  let yamlDirty = $derived(dev !== null && yaml !== dev.yaml);
  let loadErr = $state('');
  let showBoard = $state(false);
  let board = $state<BoardValue>({ core: '', fqbn: '', options: {} });

  const tab = $derived(route.query.tab ?? 'overview');

  async function load() {
    try {
      const dirty = yamlDirty; // ungespeicherte Änderungen nicht überschreiben
      dev = await get<Detail>(`api/devices/${enc(name)}`);
      if (!dirty) yaml = dev.yaml;
      fws = dev.error ? [] : await get<Fw[]>(`api/devices/${enc(name)}/firmware`);
    } catch (e) {
      loadErr = (e as Error).message;
    }
  }
  onMount(() => {
    void load();
    return onJobFinished((j) => j.device === name && void load());
  });

  const jobsHere = $derived(live.jobs.filter((j) => j.device === name));
  let pinnedJob = $state<string | null>(null);
  const shownJob = $derived(pinnedJob ?? jobsHere[0]?.id ?? null);
  const lastBuild = $derived(live.jobs.find((j) => j.device === name && j.kind === 'build' && (j.state === 'done' || j.state === 'failed')));
  const diags = $derived(((lastBuild?.result as { diags?: { file: string; line: number; col?: number; severity: string; message: string }[] })?.diags ?? []).filter((d) => d.severity !== 'note'));
  const busy = (kind: string) => jobsHere.some((j) => j.kind === kind && (j.state === 'running' || j.state === 'queued'));
  const st = $derived(live.status[name] ?? dev?.status);

  async function build() {
    const r = await tryDo(() => post<{ job: string }>(`api/devices/${enc(name)}/build`));
    if (r) pinnedJob = r.job;
  }
  async function flash(fw?: Fw) {
    const what = fw ? `Firmware vom ${fwDate(fw.id)}${fw.version ? ` (v${fw.version})` : ''}` : 'die neueste Firmware';
    if (!confirm(`${what} per OTA auf „${name}“ (${dev?.host}) flashen?`)) return;
    const r = await tryDo(() => post<{ job: string }>(`api/devices/${enc(name)}/flash`, { firmware: fw?.id }));
    if (r) pinnedJob = r.job;
  }
  // ---------- USB (lokal) ----------
  interface SerialPort {
    address: string;
    label: string;
    board?: string;
    chip?: string;
  }
  let showUsb = $state(false);
  let ports = $state<SerialPort[] | null>(null);
  let usbPort = $state('');
  async function loadPorts() {
    ports = null;
    ports = (await tryDo(() => get<SerialPort[]>('api/serial-ports'))) ?? [];
    // nichts raten: nur die zuletzt für dieses Gerät benutzte Schnittstelle vorwählen
    const last = localStorage.getItem(`sketchyard.usb.${name}`) ?? '';
    if (!ports.some((p) => p.address === usbPort)) usbPort = ports.some((p) => p.address === last) ? last : '';
  }
  function toggleUsb() {
    showUsb = !showUsb;
    if (showUsb) void loadPorts();
  }
  async function usbFlash(fw?: Fw) {
    const what = fw ? `Firmware vom ${fwDate(fw.id)}${fw.version ? ` (v${fw.version})` : ''}` : 'die neueste Firmware';
    if (!confirm(`${what} per USB (${usbPort}) auf „${name}“ flashen?`)) return;
    localStorage.setItem(`sketchyard.usb.${name}`, usbPort);
    const r = await tryDo(() => post<{ job: string }>(`api/devices/${enc(name)}/usb-flash`, { port: usbPort, firmware: fw?.id }));
    if (r) pinnedJob = r.job;
  }
  async function saveYaml() {
    if (await tryDo(() => put(`api/devices/${enc(name)}`, { yaml }), 'Gespeichert')) {
      dev!.yaml = yaml;
      await load();
    }
  }
  function openBoard() {
    if (!showBoard && dev?.core && dev.board) {
      const [pk, arch] = dev.core.split('@')[0].split(':');
      board = { core: dev.core, fqbn: `${pk}:${arch}:${dev.board}`, options: { ...dev.options } };
    }
    showBoard = !showBoard;
  }
  async function saveBoard() {
    if (await tryDo(() => patch(`api/devices/${enc(name)}/board`, board), 'Board geändert')) {
      showBoard = false;
      yaml = '';
      dev!.yaml = '';
      await load();
    }
  }
  async function remove() {
    if (!confirm(`Gerät „${name}“ löschen? Projekt-Code und Firmware-Stände bleiben erhalten.`)) return;
    if (await tryDo(() => del(`api/devices/${enc(name)}`), 'Gerät gelöscht')) go('/');
  }

  // ---------- Bibliotheken ----------
  interface RegLib {
    name: string;
    latest: string;
    versions: string[];
    sentence?: string;
    author?: string;
    dependencies?: { name: string }[];
  }
  interface OwnLib {
    kind: string;
    id: string;
    name: string;
    version: string;
    sentence?: string;
    spec: LibSpec;
  }
  let q = $state('');
  let results = $state<RegLib[] | null>(null);
  let searching = $state(false);
  let pickVer = $state<Record<string, string>>({});
  let own = $state<OwnLib[]>([]);
  let gitUrl = $state('');
  let gitRef = $state('');

  async function search() {
    searching = true;
    results = (await tryDo(() => get<RegLib[]>(`api/libraries/search?q=${enc(q)}`))) ?? [];
    searching = false;
  }
  async function addLib(spec: LibSpec) {
    const r = await tryDo(() => post<{ added: string[] }>(`api/devices/${enc(name)}/libraries`, { spec }));
    if (r) {
      toast(`Eingetragen: ${r.added.join(', ')}`);
      yaml = '';
      dev!.yaml = '';
      await load();
    }
  }
  async function addGit() {
    const ok = await tryDo(() => post('api/libraries/git', { url: gitUrl, ref: gitRef || undefined }));
    if (ok) await addLib({ git: gitRef ? `${gitUrl}#${gitRef}` : gitUrl });
  }
  async function removeLib(i: number) {
    if (await tryDo(() => del(`api/devices/${enc(name)}/libraries/${i}`))) {
      yaml = '';
      dev!.yaml = '';
      await load();
    }
  }
  $effect(() => {
    if (tab === 'libs' && !own.length) void get<OwnLib[]>('api/libraries/own').then((r) => (own = r));
  });
</script>

{#if loadErr}
  <div class="notice err">{loadErr}</div>
{:else if dev}
  <div class="row head">
    <span class="dot" class:on={st?.online} title={st?.online ? `online (${st.via})` : 'offline'}></span>
    <h1 class="grow">{name}</h1>
    {#if dev.project}<a class="btn flat" href="#/editor/{enc(dev.project)}">Code bearbeiten</a>{/if}
    <button onclick={build} disabled={!!dev.error || busy('build')}>{#if busy('build')}<span class="spin"></span>{/if}Bauen</button>
    {#if dev.ota}
      <button onclick={() => flash()} disabled={!!dev.error || !fws.length || !dev.host || busy('flash')} title={!dev.host ? 'OTA-Adresse fehlt (Definition → ota: host)' : ''}>{#if busy('flash')}<span class="spin"></span>{/if}Flashen</button>
    {/if}
    <button class="flat" onclick={toggleUsb} disabled={!!dev.error}>Per USB …</button>
  </div>
  {#if !dev.ota && !dev.error}<div class="notice small" style="margin:8px 0">OTA nicht möglich – dieses Board wird nur per USB geflasht.</div>{/if}
  {#if showUsb}
    <div class="card stack" style="margin:8px 0">
      <div class="row">
        <h2 class="grow">Per USB flashen (lokal)</h2>
        <button class="flat small" onclick={loadPorts}>Neu suchen</button>
      </div>
      <p class="muted small">Board per USB an den Rechner stecken, auf dem Sketchyard läuft. Nutzt das Upload-Werkzeug des Cores (esptool, avrdude, picotool …).</p>
      {#if ports === null}<p class="muted"><span class="spin"></span> Suche Schnittstellen …</p>
      {:else if !ports.length}<p class="muted">Keine serielle Schnittstelle gefunden. Kabel (Daten, nicht nur Strom) und Treiber prüfen, dann „Neu suchen“.</p>
      {:else}
        <div class="row">
          <select bind:value={usbPort}>
            <option value="" disabled>– Schnittstelle wählen –</option>
            {#each ports as p (p.address)}<option value={p.address}>{p.label} – {p.board ?? p.chip ?? 'ohne USB-Kennung'}</option>{/each}
          </select>
          <span class="grow"></span>
          <button disabled={!usbPort || !fws.length || busy('flash')} onclick={() => usbFlash()}>{#if busy('flash')}<span class="spin"></span>{/if}Neueste Firmware flashen</button>
        </div>
      {/if}
    </div>
  {/if}
  <div class="muted sub">
    {#if dev.error}<span class="notice err">{dev.error}</span>{:else}
      Projekt <a href="#/editor/{enc(dev.project ?? '')}">{dev.project}</a> · {dev.fqbn} · Core {dev.core}
      · OTA {dev.host || '–'}{dev.port ? `:${dev.port}` : ''}{st?.ip && st.ip !== dev.host ? ` (${st.ip})` : ''}
      · {st?.online ? 'online' : 'offline'}
    {/if}
  </div>
  {#if dev.knownBad}<div class="notice" style="margin:8px 0">⚠ {dev.core}: {dev.knownBad}</div>{/if}

  <div class="tabs">
    <a href="#/device/{enc(name)}" class:active={tab === 'overview'}>Übersicht</a>
    <a href="#/device/{enc(name)}?tab=def" class:active={tab === 'def'}>Definition{yamlDirty ? ' •' : ''}</a>
    <a href="#/device/{enc(name)}?tab=libs" class:active={tab === 'libs'}>Bibliotheken ({dev.libraries.length})</a>
  </div>

  {#if tab === 'overview'}
    <div class="stack">
      {#if diags.length}
        <div class="card">
          <h2>Meldungen aus dem letzten Build</h2>
          <table>
            <tbody>
              {#each diags as d, i (i)}
                <tr>
                  <td><span class="badge {d.severity === 'warning' ? 'warn' : 'err'}">{d.severity === 'warning' ? 'Warnung' : 'Fehler'}</span></td>
                  <td class="mono">
                    {#if !d.file.includes(':') && dev.project}<a href="#/editor/{enc(dev.project)}?file={enc(d.file)}&line={d.line}">{d.file}:{d.line}</a>{:else}{d.file}:{d.line}{/if}
                  </td>
                  <td>{d.message}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}

      {#if shownJob}
        <div>
          <div class="row small" style="margin-bottom:6px">
            <span class="muted">Aufgabe:</span>
            {#each jobsHere.slice(0, 6) as j (j.id)}
              <button class="small {shownJob === j.id ? '' : 'flat'}" onclick={() => (pinnedJob = j.id)}>{j.kind === 'build' ? 'Build' : j.kind === 'flash' ? 'Flash' : j.kind} {fmtTime(j.createdAt)}{j.state === 'failed' ? ' ✗' : ''}</button>
            {/each}
          </div>
          <JobLog jobId={shownJob} project={dev.project} height="340px" />
        </div>
      {:else}
        <div class="card muted">Noch kein Build in dieser Sitzung. „Bauen“ startet arduino-cli mit dem Profil dieses Geräts; fehlende Cores und Werkzeuge werden dabei automatisch geladen.</div>
      {/if}

      <div class="card">
        <h2>Firmware-Stände <span class="muted small">(die letzten 5 bleiben, der zuletzt geflashte immer)</span></h2>
        {#if !fws.length}
          <p class="muted">Noch keine.</p>
        {:else}
          <table>
            <thead><tr><th>Gebaut</th><th>Version</th><th>Größe</th><th>Core</th><th>Dateien</th><th></th></tr></thead>
            <tbody>
              {#each fws as f (f.id)}
                <tr>
                  <td>{fwDate(f.id)} {#if f.flashed}<span class="badge ok">geflasht</span>{/if}</td>
                  <td>{f.version ?? '–'}</td>
                  <td title="RAM {fmtBytes(f.ramBytes)}">{fmtBytes(f.flashBytes)}{f.flashMax ? ` (${Math.round((100 * (f.flashBytes ?? 0)) / f.flashMax)} %)` : ''}</td>
                  <td class="small">{f.core.split('@')[1]}</td>
                  <td class="small">
                    {#each f.files.filter((x) => !x.endsWith('.elf')) as file (file)}
                      <a href="api/devices/{enc(name)}/firmware/{f.id}/{file}" download>{file.replace('firmware', '')}</a>{' '}
                    {/each}
                  </td>
                  <td>
                    {#if showUsb}<button class="small flat" onclick={() => usbFlash(f)} disabled={!usbPort || busy('flash')}>USB</button>{/if}
                    {#if dev.ota}
                      {#if f.problems.length}<span class="badge warn" title={f.problems.join('\n')}>⚠ nicht per OTA</span>
                      {:else}<button class="small flat" onclick={() => flash(f)} disabled={!dev.host || busy('flash')}>Flashen</button>{/if}
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </div>
    </div>
  {:else if tab === 'def'}
    <div class="stack">
      <div class="row">
        <span class="muted small grow">Gerätedefinition (YAML). Passwörter mit <code>!secret name</code> aus <a href="#/settings">secrets.yaml</a>. <code>defines:</code> landen in <code>sketchyard_config.h</code>.</span>
        <button class="flat" onclick={openBoard}>Board ändern …</button>
        <button class="flat" disabled={!yamlDirty} onclick={() => (yaml = dev!.yaml)}>Verwerfen</button>
        <button disabled={!yamlDirty} onclick={saveYaml}>Speichern</button>
      </div>
      {#if showBoard}
        <div class="card stack">
          <BoardPicker bind:value={board} />
          <div class="row"><span class="grow"></span><button class="flat" onclick={() => (showBoard = false)}>Abbrechen</button><button disabled={!board.fqbn} onclick={saveBoard}>Übernehmen</button></div>
        </div>
      {/if}
      <CodeBox bind:value={yaml} language="yaml" height="460px" onsave={saveYaml} />
      <div class="row"><span class="grow"></span><button class="danger" onclick={remove}>Gerät löschen</button></div>
    </div>
  {:else if tab === 'libs'}
    <div class="stack">
      <div class="card">
        <h2>Verwendet (feste Versionen)</h2>
        {#if !dev.libraries.length}<p class="muted">Keine. Bibliotheken des Cores (z. B. WiFi, Ethernet) sind automatisch dabei.</p>{/if}
        <table>
          <tbody>
            {#each dev.libraries as l, i (i)}
              <tr>
                <td class="mono">{specLabel(l)}</td>
                <td style="width:1%"><button class="small danger" onclick={() => removeLib(i)}>Entfernen</button></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>

      <div class="card stack">
        <h2>Aus der Arduino-Registry</h2>
        <form class="row" onsubmit={(e) => (e.preventDefault(), search())}>
          <input class="grow" bind:value={q} placeholder="Name oder Stichwort, z. B. PubSubClient" />
          <button disabled={searching}>{#if searching}<span class="spin"></span>{/if}Suchen</button>
        </form>
        {#if results}
          {#if !results.length}<p class="muted">Nichts gefunden.</p>{/if}
          <table>
            <tbody>
              {#each results as r (r.name)}
                <tr>
                  <td><strong>{r.name}</strong><div class="muted small">{r.sentence ?? ''}{r.dependencies?.length ? ` · braucht: ${r.dependencies.map((d) => d.name).join(', ')}` : ''}</div></td>
                  <td style="width:1%">
                    <select bind:value={pickVer[r.name]}>
                      {#each r.versions as v, i (v)}<option value={v} selected={i === 0}>{v}</option>{/each}
                    </select>
                  </td>
                  <td style="width:1%"><button class="small" onclick={() => addLib(`${r.name}@${pickVer[r.name] ?? r.latest}`)}>Hinzufügen</button></td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </div>

      <div class="card stack">
        <h2>Eigene Bibliotheken</h2>
        <p class="muted small">Ordner, ZIP oder Git unter <a href="#/libraries">Bibliotheken</a> hinzufügen – jede Version bleibt als eigene Kopie erhalten.</p>
        <table>
          <tbody>
            {#each own as o (o.kind + o.id)}
              <tr>
                <td><span class="badge">{o.kind}</span> <span class="mono">{o.id}</span><div class="muted small">{o.name}{o.sentence ? ' – ' + o.sentence : ''}</div></td>
                <td style="width:1%"><button class="small" onclick={() => addLib(o.spec)}>Hinzufügen</button></td>
              </tr>
            {/each}
          </tbody>
        </table>
        <h3>Direkt aus Git</h3>
        <div class="row">
          <input class="grow" bind:value={gitUrl} placeholder="https://github.com/…/lib.git" />
          <input bind:value={gitRef} placeholder="Tag/Branch, z. B. v1.2.0" />
          <button disabled={!gitUrl} onclick={addGit}>Holen + hinzufügen</button>
        </div>
      </div>
    </div>
  {/if}
{:else}
  <p class="muted">Lade …</p>
{/if}

<style>
  .head h1 {
    margin: 0;
  }
  .sub {
    margin: 4px 0 12px 20px;
  }
</style>
