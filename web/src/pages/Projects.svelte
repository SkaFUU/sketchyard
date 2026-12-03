<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, enc } from '../lib/api';
  import { tryDo, toast } from '../lib/toast.svelte';
  import { go } from '../lib/router.svelte';
  import ExamplePicker from '../components/ExamplePicker.svelte';

  let projects = $state<{ name: string; devices: string[] }[]>([]);
  let newName = $state('');
  let newTpl = $state<'modules' | 'empty' | 'example'>('modules');
  let newExample = $state('');
  let path = $state('');
  let busy = $state(false);
  let result = $state<{ project: string; device?: string; notes: string[] } | null>(null);
  let platform = $state('');
  let ha = $state(false);

  async function load() {
    projects = await get('api/projects');
  }
  onMount(async () => {
    await load();
    const info = await get<{ platform: string; ha: boolean }>('api/info');
    platform = info.platform;
    ha = info.ha;
  });

  async function create() {
    if (await tryDo(() => post('api/projects', newTpl === 'example' ? { name: newName, example: newExample } : { name: newName, template: newTpl }), `Projekt „${newName}“ angelegt`)) go(`/editor/${enc(newName)}`);
  }
  // ---------- Import in zwei Schritten: Vorschau, dann übernehmen ----------
  interface OtaField<T> {
    value?: T;
    sources: string[];
    ambiguous: boolean;
  }
  interface Scan {
    folder: string;
    files: { path: string; size: number; sketch: boolean }[];
    hasSketchYaml: boolean;
    ota: { host: OtaField<string>; port: OtaField<number>; password: OtaField<string>; method?: 'http'; notes: string[] };
    upload?: string;
  }
  let scan = $state<Scan | null>(null);
  let scanPath = '';
  let take = $state<Record<string, boolean>>({});
  let impName = $state('');
  let otaHost = $state('');
  let otaPort = $state('');
  let otaPw = $state('');
  let showPw = $state(false);

  function showScan(s: Scan, p = '') {
    scan = s;
    scanPath = p;
    take = Object.fromEntries(s.files.map((f) => [f.path, f.sketch]));
    impName = s.folder.replace(/[^A-Za-z0-9_-]/g, '_');
    otaHost = s.ota.host.value ?? '';
    otaPort = s.ota.port.value ? String(s.ota.port.value) : '';
    otaPw = s.ota.password.value ?? '';
    showPw = false;
    result = null;
  }
  async function previewFolder() {
    busy = true;
    const p = path.trim().replace(/^"|"$/g, '');
    const s = await tryDo(() => post<Scan>('api/projects/import/preview', { path: p }));
    busy = false;
    if (s) showScan(s, p);
  }
  async function previewZip(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    busy = true;
    const s = await tryDo(() => post<Scan>('api/projects/import-zip/preview', fd));
    busy = false;
    (e.target as HTMLInputElement).value = '';
    if (s) showScan(s);
  }
  async function doImport() {
    if (!scan) return;
    busy = true;
    const body = {
      path: scan.upload ? undefined : scanPath,
      upload: scan.upload,
      name: impName,
      exclude: scan.files.filter((f) => !take[f.path]).map((f) => f.path),
      ota: { host: otaHost.trim() || undefined, port: otaPort ? Number(otaPort) : undefined, password: otaPw || undefined, method: scan?.ota.method },
    };
    result = (await tryDo(() => post<{ project: string; device?: string; notes: string[] }>('api/projects/import', body))) ?? null;
    busy = false;
    if (result) {
      toast(`Projekt „${result.project}“ importiert`);
      scan = null;
      await load();
    }
  }
  const mainIno = $derived(scan ? `${scan.folder}.ino` : '');
  const srcText = (f: OtaField<unknown>) => (f.ambiguous ? `unterschiedlich in ${f.sources.join(', ')} – bitte prüfen` : f.sources.length ? `gefunden in ${f.sources.join(', ')}` : 'nicht gefunden');
  const fmtSize = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);</script>

<h1>Projekte</h1>
<div class="cols">
  <div class="card">
    <h2>Vorhandene Projekte</h2>
    {#if !projects.length}<p class="muted">Noch keine.</p>{/if}
    <table>
      <tbody>
        {#each projects as p (p.name)}
          <tr>
            <td><a href="#/editor/{enc(p.name)}"><strong>{p.name}</strong></a></td>
            <td class="muted small">
              {#if p.devices.length}Geräte: {#each p.devices as d, i (d)}{i ? ', ' : ''}<a href="#/device/{enc(d)}">{d}</a>{/each}{:else}kein Gerät{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="stack">
    <div class="card stack">
      <h2>Bestehenden Sketch importieren</h2>
      <p class="muted small">Es wird eine <strong>Kopie</strong> angelegt, das Original bleibt unverändert. Liegt eine <code>sketch.yaml</code> (arduino-cli-Profil) bei, wird daraus gleich das Gerät mit Core-Version und Bibliotheken.</p>
      {#if !scan}
        {#if (platform === 'win32' || platform === 'linux') && !ha}
          <label class="field">Ordner auf diesem Rechner (wo Sketchyard läuft)
            <input bind:value={path} placeholder="C:\Users\…\Documents\Arduino\MeinSketch" />
          </label>
          <div class="row"><span class="grow"></span><button disabled={!path || busy} onclick={previewFolder}>{#if busy}<span class="spin"></span>{/if}Ordner prüfen</button></div>
        {/if}
        <label class="field">oder ZIP-Datei hochladen (Sketch-Ordner gezippt)
          <input type="file" accept=".zip" onchange={previewZip} disabled={busy} />
        </label>
      {:else}
        <label class="field">Projektname <input bind:value={impName} /></label>
        <div>
          <h3>Dateien</h3>
          <p class="muted small">Sketch-Dateien sind ausgewählt. Skripte, Notizen usw. nur bei Bedarf mitnehmen.</p>
          <div class="files">
            {#each scan.files as f (f.path)}
              <label class="file" class:off={!take[f.path]}>
                <input type="checkbox" bind:checked={take[f.path]} disabled={f.path === mainIno || f.path === 'sketch.yaml'} />
                <span class="mono grow">{f.path}</span><span class="muted small">{f.path === 'sketch.yaml' ? 'wird zur Gerätedefinition' : fmtSize(f.size)}</span>
              </label>
            {/each}
          </div>
        </div>
        {#if scan.hasSketchYaml}
          <div class="stack">
            <h3>OTA für das Gerät</h3>
            <label class="field">Adresse (IP oder Name.local) <span class="muted small">{srcText(scan.ota.host)}</span>
              <input bind:value={otaHost} placeholder="z. B. 192.168.1.50 oder geraet.local" />
            </label>
            <label class="field">Port <span class="muted small">{srcText(scan.ota.port)}</span>
              <input bind:value={otaPort} placeholder="leer = Standard des Boards" inputmode="numeric" />
            </label>
            <label class="field">Passwort <span class="muted small">{srcText(scan.ota.password)}</span>
              <div class="row">
                {#if showPw}<input class="grow" bind:value={otaPw} />{:else}<input class="grow" type="password" bind:value={otaPw} />{/if}
                <button class="flat small" onclick={() => (showPw = !showPw)}>{showPw ? 'verbergen' : 'zeigen'}</button>
              </div>
            </label>
            <p class="muted small">Das Passwort landet in <code>secrets.yaml</code>, die Gerätedefinition verweist nur mit <code>!secret</code> darauf.</p>
            {#each scan.ota.notes as n, i (i)}<div class="muted small">• {n}</div>{/each}
          </div>
        {:else}
          <p class="muted small">Keine <code>sketch.yaml</code> – das Gerät (Board, OTA) legst du nach dem Import an.</p>
        {/if}
        <div class="row">
          <button class="flat" onclick={() => (scan = null)}>Abbrechen</button><span class="grow"></span>
          <button disabled={busy || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(impName)} onclick={doImport}>{#if busy}<span class="spin"></span>{/if}Importieren</button>
        </div>
      {/if}
      {#if result}
        <div class="notice info small">
          Projekt <a href="#/editor/{enc(result.project)}">{result.project}</a> importiert.{#if result.device} Gerät <a href="#/device/{enc(result.device)}">{result.device}</a> angelegt.{/if}
          {#each result.notes as n, i (i)}<div>• {n}</div>{/each}
        </div>
      {/if}
    </div>
    <div class="card stack">
      <h2>Neues Projekt</h2>
      <div class="row">
        <input class="grow" bind:value={newName} placeholder="Name (Buchstaben, Ziffern, - und _)" />
        <select bind:value={newTpl} title="Aufbau des neuen Projekts">
          <option value="modules">mit Vorlage (Module, Netzwerk + OTA)</option>
          <option value="empty">leer (nur .ino)</option>
          <option value="example">aus Beispiel …</option>
        </select>
        <button disabled={!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(newName) || (newTpl === 'example' && !newExample)} onclick={create}>Anlegen</button>
      </div>
      {#if newTpl === 'example'}
        <p class="muted small">Tipp: Beispiel lieber beim <a href="#/new">Anlegen eines Geräts</a> wählen – dann sind Board-Filter und die nötigen Bausteine (z. B. Home Assistant) gleich dabei.</p>
        <ExamplePicker bind:selected={newExample} />
      {/if}
    </div>
  </div>
</div>

<style>
  .cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
    align-items: start;
  }
  .files {
    max-height: 260px;
    overflow: auto;
    border: 1px solid var(--divider, #8884);
    border-radius: 6px;
    padding: 4px 8px;
  }
  .file {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 2px 0;
  }
  .file.off .mono {
    opacity: 0.55;
  }
  @media (max-width: 1000px) {
    .cols {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
