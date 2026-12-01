<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, enc } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import { go } from '../lib/router.svelte';
  import BoardPicker from '../components/BoardPicker.svelte';
  import type { BoardValue } from '../lib/types';

  let name = $state('');
  let projects = $state<{ name: string; devices: string[] }[]>([]);
  let project = $state('__new');
  let host = $state('');
  let board = $state<BoardValue>({ core: '', fqbn: '', options: {} });
  let saving = $state(false);

  onMount(async () => {
    projects = await get('api/projects');
  });

  const nameOk = $derived(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(name));
  const ready = $derived(nameOk && !!board.fqbn && !!board.core);

  async function create() {
    saving = true;
    const newProject = project === '__new';
    const r = await tryDo(
      () => post('api/devices', { name, project: newProject ? name : project, newProject, core: board.core, fqbn: board.fqbn, options: board.options, host }),
      `Gerät „${name}“ angelegt`,
    );
    saving = false;
    if (r) go(`/device/${enc(name)}`);
  }
</script>

<h1>Neues Gerät</h1>
<div class="card stack form">
  <div class="row">
    <label class="field grow">Name (Buchstaben, Ziffern, - und _)
      <input bind:value={name} placeholder="z. B. heizung-keller" />
    </label>
    <label class="field grow">Projekt (Code)
      <select bind:value={project}>
        <option value="__new">Neues Projekt „{name || '…'}“</option>
        {#each projects as p (p.name)}<option value={p.name}>{p.name}{p.devices.length ? ` (genutzt von ${p.devices.join(', ')})` : ''}</option>{/each}
      </select>
    </label>
    <label class="field grow">OTA-Adresse (IP oder Name, optional)
      <input bind:value={host} placeholder="192.168.x.y" />
    </label>
  </div>
  {#if name && !nameOk}<div class="notice small">Name: nur Buchstaben, Ziffern, - und _</div>{/if}

  <h2>Board</h2>
  <BoardPicker bind:value={board} />

  <div class="row">
    <span class="muted small grow" style="overflow-wrap:anywhere">
      {#if board.fqbn}Wird gebaut mit <code>{board.fqbn}{Object.keys(board.options).length ? ':' + Object.entries(board.options).map(([k, v]) => `${k}=${v}`).join(',') : ''}</code>, Core {board.core}. Bibliotheken und OTA-Passwort danach in der Gerätedefinition.{/if}
    </span>
    <a class="btn flat" href="#/">Abbrechen</a>
    <button disabled={!ready || saving} onclick={create}>Anlegen</button>
  </div>
</div>

<style>
  .form {
    max-width: 1000px;
  }
</style>
