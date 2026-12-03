<script lang="ts">
  import { confirmBox } from '../lib/dialog.svelte';
  import { onMount } from 'svelte';
  import { get, post, del, enc } from '../lib/api';
  import { tryDo, toast } from '../lib/toast.svelte';

  interface OwnLib {
    kind: 'git' | 'local';
    id: string;
    name: string;
    version: string;
    sentence?: string;
    path: string;
  }
  interface RegLib {
    name: string;
    latest: string;
    versions: string[];
    sentence?: string;
    author?: string;
  }

  let own = $state<OwnLib[]>([]);
  let usage = $state<{ lib: string; devices: string[]; blocks?: boolean }[]>([]);
  let folder = $state('');
  let gitUrl = $state('');
  let gitRef = $state('');
  let q = $state('');
  let results = $state<RegLib[] | null>(null);
  let busy = $state(false);

  async function load() {
    own = await get('api/libraries/own');
    usage = await get('api/libraries/usage');
  }
  onMount(load);

  const usesOf = (o: OwnLib) => usage.filter((u) => (o.kind === 'local' ? u.lib === `local: ${o.id}` : u.lib.startsWith('git: ') && u.lib.includes(o.id.split('@')[0])));
  const usedBy = (o: OwnLib) => [...new Set(usesOf(o).flatMap((u) => u.devices))];
  const viaBlocks = (o: OwnLib) => usesOf(o).some((u) => u.blocks);

  async function addFolder() {
    busy = true;
    const r = await tryDo(() => post<OwnLib>('api/libraries/local', { path: folder.trim().replace(/^"|"$/g, '') }));
    busy = false;
    if (r) {
      toast(`Übernommen: ${r.id}`);
      folder = '';
      await load();
    }
  }
  async function addZip(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    busy = true;
    const r = await tryDo(() => post<OwnLib>('api/libraries/zip', fd));
    busy = false;
    (e.target as HTMLInputElement).value = '';
    if (r) {
      toast(`Übernommen: ${r.id}`);
      await load();
    }
  }
  async function addGit() {
    busy = true;
    const r = await tryDo(() => post('api/libraries/git', { url: gitUrl.trim(), ref: gitRef.trim() || undefined }), 'Git-Bibliothek geholt');
    busy = false;
    if (r) await load();
  }
  async function remove(o: OwnLib) {
    if (!(await confirmBox('Bibliothek löschen', `${o.id} löschen?`, 'Löschen', true))) return;
    if (await tryDo(() => del(`api/libraries/own/${o.kind}/${enc(o.id)}`), 'Gelöscht')) await load();
  }
  async function search() {
    busy = true;
    results = (await tryDo(() => get<RegLib[]>(`api/libraries/search?q=${enc(q)}`))) ?? [];
    busy = false;
  }
</script>

<h1>Bibliotheken</h1>
<div class="stack">
  <div class="card">
    <h2>Eigene Bibliotheken <span class="muted small">(Forks, eigene Libs – jede Version eine eigene Kopie)</span></h2>
    {#if !own.length}<p class="muted">Noch keine.</p>{/if}
    <table>
      <tbody>
        {#each own as o (o.kind + o.id)}
          {@const users = usedBy(o)}
          <tr>
            <td><span class="badge">{o.kind}</span></td>
            <td><span class="mono">{o.id}</span><div class="muted small">{o.name}{o.sentence ? ' – ' + o.sentence : ''}</div></td>
            <td class="small">{#if users.length && viaBlocks(o)}<span class="muted">Bausteine: </span>{/if}{#each users as d, i (d)}{i ? ', ' : ''}<a href="#/device/{enc(d)}">{d}</a>{:else}<span class="muted">nicht verwendet</span>{/each}</td>
            <td style="width:1%">{#if !users.length}<button class="small danger" onclick={() => remove(o)}>Löschen</button>{/if}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="card stack">
    <h2>Eigene Bibliothek hinzufügen</h2>
    <div class="row">
      <input class="grow" bind:value={folder} placeholder="Ordner, z. B. C:\Users\…\Documents\Arduino\libraries\MeineLib" />
      <button disabled={!folder || busy} onclick={addFolder}>Ordner übernehmen</button>
    </div>
    <div class="row">
      <input class="grow" bind:value={gitUrl} placeholder="Git-URL https://github.com/…/lib.git" />
      <input bind:value={gitRef} placeholder="Tag/Branch (leer = aktuell)" />
      <button disabled={!gitUrl || busy} onclick={addGit}>Aus Git holen</button>
    </div>
    <label class="field">ZIP hochladen
      <input type="file" accept=".zip" onchange={addZip} disabled={busy} />
    </label>
    <p class="muted small">Zu einem Gerät hinzufügen: Gerät → Bibliotheken.</p>
  </div>

  <div class="card">
    <h2>Verwendung</h2>
    {#if !usage.length}<p class="muted">Kein Gerät nutzt Bibliotheken.</p>{/if}
    <table>
      <tbody>
        {#each usage as u (u.lib)}
          <tr><td class="mono">{u.lib}{#if u.blocks}<span class="muted small"> (Bausteine)</span>{/if}</td><td>{#each u.devices as d, i (d)}{i ? ', ' : ''}<a href="#/device/{enc(d)}">{d}</a>{/each}</td></tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="card stack">
    <h2>Arduino-Registry durchsuchen</h2>
    <form class="row" onsubmit={(e) => (e.preventDefault(), search())}>
      <input class="grow" bind:value={q} placeholder="Name oder Stichwort" />
      <button disabled={busy}>Suchen</button>
    </form>
    {#if results}
      <table>
        <tbody>
          {#each results as r (r.name)}
            <tr><td><strong>{r.name}</strong> <span class="muted small">{r.latest}</span><div class="muted small">{r.sentence ?? ''}</div></td><td class="small muted">{r.versions.length} Versionen</td></tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>
</div>
