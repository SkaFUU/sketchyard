<script lang="ts">
  import { confirmBox } from '../lib/dialog.svelte';
  import { onMount } from 'svelte';
  import { get, post, put, del, enc, fmtBytes } from '../lib/api';
  import { onJobFinished } from '../lib/live.svelte';
  import { toast, tryDo } from '../lib/toast.svelte';

  interface Overview {
    cores: { core: string; dir: string; size: number; devices: string[]; tools: string[]; knownBad?: string; newest?: string }[];
    tools: { tool: string; dir: string; size: number; usedBy: string[] }[];
    other: { dir: string; size: number }[];
    downloads: number;
  }
  interface Group {
    id: string;
    name: string;
    maintainer?: string;
    indexUrl: string;
    versions: { version: string; boards: number; size: number }[];
  }

  let ov = $state<Overview | null>(null);
  let groups = $state<Group[]>([]);
  let errors = $state<string[]>([]);
  let filter = $state('');
  let urls = $state('');
  let urlsSaved = $state('');

  async function load() {
    // parallel: die Größen der Toolchains zu zählen dauert beim ersten Mal ein paar Sekunden
    void get<Overview>('api/toolchain').then((r) => (ov = r));
    void get<{ cores: Group[]; errors: string[] }>('api/cores').then((c) => {
      groups = c.cores;
      errors = c.errors;
    });
    urls = urlsSaved = (await get<{ indexUrls: string[] }>('api/settings')).indexUrls.join('\n');
  }
  onMount(() => {
    void load();
    return onJobFinished((j) => (j.kind === 'index' || j.kind === 'build' || j.kind === 'core') && void load());
  });

  const total = $derived(ov ? ov.cores.reduce((s, c) => s + c.size, 0) + ov.tools.reduce((s, t) => s + t.size, 0) + ov.other.reduce((s, t) => s + t.size, 0) : 0);
  const shown = $derived(groups.filter((g) => !filter || `${g.name} ${g.id} ${g.maintainer ?? ''}`.toLowerCase().includes(filter.toLowerCase())));
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

  async function remove(core: string) {
    if (!(await confirmBox('Core entfernen', `${core} entfernen? Werkzeuge, die dann niemand mehr braucht, werden mit entfernt.`, 'Entfernen', true))) return;
    if (await tryDo(() => del(`api/toolchain/${enc(core)}`), `${core} entfernt`)) await load();
  }
  async function cleanup() {
    const r = await tryDo(() => post<{ freed: number }>('api/toolchain/cleanup'));
    if (r) {
      toast(`${fmtBytes(r.freed)} freigegeben`);
      await load();
    }
  }
  async function refresh() {
    await tryDo(() => post('api/cores/refresh'), 'Indizes werden aktualisiert …');
  }
  async function saveUrls() {
    if (await tryDo(() => put('api/settings', { indexUrls: urls.split(/\s+/).filter(Boolean) }), 'Gespeichert')) {
      urlsSaved = urls;
      await refresh();
    }
  }
</script>

<h1>Boards und Cores</h1>
<div class="stack">
  <div class="card">
    <div class="row"><h2 class="grow">Installiert</h2>{#if ov}<span class="muted small">gesamt {fmtBytes(total)} · Download-Cache {fmtBytes(ov.downloads)}</span>{/if}</div>
    <p class="muted small">Jede Core-Version liegt einmal da und wird von allen Geräten mit dieser Version geteilt. Geladen werden nur die Werkzeuge, die die verwendeten Boards zum Kompilieren brauchen.</p>
    {#if !ov}<p class="muted"><span class="spin"></span> Größen werden gezählt – beim ersten Öffnen ein paar Sekunden …</p>{/if}
    {#if ov && !ov.cores.length}<p class="muted">Noch nichts – wird beim ersten Build eines Geräts automatisch geladen.</p>{/if}
    {#if ov?.cores.length}
      <table>
        <thead><tr><th>Core</th><th>Größe</th><th>Geräte</th><th>Werkzeuge</th><th>Hinweis</th><th></th></tr></thead>
        <tbody>
          {#each ov.cores as c (c.dir)}
            <tr>
              <td class="mono">{c.core}</td>
              <td>{fmtBytes(c.size)}</td>
              <td>{#each c.devices as d, i (d)}{i ? ', ' : ''}<a href="#/device/{enc(d)}">{d}</a>{:else}<span class="muted">keins</span>{/each}</td>
              <td class="small">{c.tools.map((t) => t.split(':')[1].split('@')[0]).join(', ')}</td>
              <td class="small">
                {#if c.knownBad}<span class="badge warn" title={c.knownBad}>⚠ bekanntes Problem</span>{/if}
                {#if c.newest && cmp(c.newest, c.core.split('@')[1]) > 0}<span class="badge info">{c.newest} verfügbar</span>{/if}
              </td>
              <td>{#if !c.devices.length}<button class="small danger" onclick={() => remove(c.core)}>Entfernen</button>{/if}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      <div class="row">
        <h3 class="grow">Werkzeuge</h3>
        {#if ov.tools.some((t) => !t.usedBy.length)}<button class="small flat" onclick={cleanup}>Nicht zugeordnete entfernen</button>{/if}
      </div>
      <table>
        <tbody>
          {#each ov.tools as t (t.dir)}
            <tr><td class="mono">{t.tool}</td><td>{fmtBytes(t.size)}</td><td class="muted small">{t.usedBy.join(', ') || 'nicht zugeordnet'}</td></tr>
          {/each}
          {#each ov.other as o (o.dir)}
            <tr><td class="mono">{o.dir}</td><td>{fmtBytes(o.size)}</td><td class="muted small">Bibliothek aus der Registry</td></tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>

  <div class="card stack">
    <div class="row"><h2 class="grow">Verfügbare Cores</h2><button class="flat" onclick={refresh}>Indizes aktualisieren</button></div>
    {#each errors as e (e)}<div class="notice err small">{e}</div>{/each}
    <input class="search" bind:value={filter} placeholder="suchen, z. B. esp32, rp2040, avr …" />
    <div class="scroll">
      <table>
        <thead><tr><th>Name</th><th>ID</th><th>neueste</th><th>Versionen</th><th>Boards</th></tr></thead>
        <tbody>
          {#each shown as g (g.id)}
            <tr>
              <td>{g.name}<div class="muted small">{g.maintainer ?? ''}</div></td>
              <td class="mono">{g.id}</td>
              <td>{g.versions[0]?.version}</td>
              <td>{g.versions.length}</td>
              <td>{g.versions[0]?.boards}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <p class="muted small">Core-Version wählt man pro Gerät (Gerät anlegen / Definition → Board ändern).</p>
  </div>

  <div class="card stack">
    <h2>Paket-Index-URLs</h2>
    <p class="muted small">Wie „Zusätzliche Boardverwalter-URLs“ in der IDE, eine pro Zeile.</p>
    <textarea rows="6" class="mono" bind:value={urls}></textarea>
    <div class="row"><span class="grow"></span><button disabled={urls === urlsSaved} onclick={saveUrls}>Speichern und neu laden</button></div>
  </div>
</div>

<style>
  .scroll {
    max-height: 420px;
    overflow: auto;
  }
  textarea,
  .search {
    width: 100%;
  }
  .search {
    max-width: 420px;
  }
</style>
