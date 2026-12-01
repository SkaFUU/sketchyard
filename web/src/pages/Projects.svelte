<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, enc } from '../lib/api';
  import { tryDo, toast } from '../lib/toast.svelte';
  import { go } from '../lib/router.svelte';

  let projects = $state<{ name: string; devices: string[] }[]>([]);
  let newName = $state('');
  let path = $state('');
  let busy = $state(false);
  let result = $state<{ project: string; device?: string; notes: string[] } | null>(null);
  let platform = $state('');

  async function load() {
    projects = await get('api/projects');
  }
  onMount(async () => {
    await load();
    platform = (await get<{ platform: string }>('api/info')).platform;
  });

  async function create() {
    if (await tryDo(() => post('api/projects', { name: newName }), `Projekt „${newName}“ angelegt`)) go(`/editor/${enc(newName)}`);
  }
  async function importFolder() {
    busy = true;
    result = (await tryDo(() => post('api/projects/import', { path: path.trim().replace(/^"|"$/g, '') }))) ?? null;
    busy = false;
    if (result) {
      toast(`Projekt „${result.project}“ importiert`);
      await load();
    }
  }
  async function importZip(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    busy = true;
    result = (await tryDo(() => post('api/projects/import-zip', fd))) ?? null;
    busy = false;
    (e.target as HTMLInputElement).value = '';
    if (result) await load();
  }
</script>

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
      {#if platform === 'win32' || platform === 'linux'}
        <label class="field">Ordner auf diesem Rechner (wo Sketchyard läuft)
          <input bind:value={path} placeholder="C:\Users\…\Documents\Arduino\MeinSketch" />
        </label>
        <div class="row"><span class="grow"></span><button disabled={!path || busy} onclick={importFolder}>{#if busy}<span class="spin"></span>{/if}Ordner importieren</button></div>
      {/if}
      <label class="field">oder ZIP-Datei hochladen (Sketch-Ordner gezippt)
        <input type="file" accept=".zip" onchange={importZip} disabled={busy} />
      </label>
      {#if result}
        <div class="notice info small">
          Projekt <a href="#/editor/{enc(result.project)}">{result.project}</a> importiert.{#if result.device} Gerät <a href="#/device/{enc(result.device)}">{result.device}</a> angelegt.{/if}
          {#each result.notes as n, i (i)}<div>• {n}</div>{/each}
        </div>
      {/if}
    </div>

    <div class="card stack">
      <h2>Neues, leeres Projekt</h2>
      <div class="row">
        <input class="grow" bind:value={newName} placeholder="Name (Buchstaben, Ziffern, - und _)" />
        <button disabled={!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(newName)} onclick={create}>Anlegen</button>
      </div>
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
  @media (max-width: 1000px) {
    .cols {
      grid-template-columns: 1fr;
    }
  }
</style>
