<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, enc } from '../lib/api';
  import { tryDo } from '../lib/toast.svelte';
  import { go, route } from '../lib/router.svelte';
  import BoardPicker from '../components/BoardPicker.svelte';
  import ExamplePicker from '../components/ExamplePicker.svelte';
  import type { BoardValue } from '../lib/types';

  // Vorbelegung aus „Im Netzwerk gefunden“: ?from=1&name=…&host=…&port=…&board=…&auth=yes&method=http
  const q = route.query;
  const fromScan = q.from === '1';
  const groupFor = (port: string, board: string) =>
    port === '3232' || /^esp32/.test(board) ? 'esp32:esp32' : port === '8266' ? 'esp8266:esp8266' : port === '2040' ? 'rp2040:rp2040' : port === '65280' ? 'arduino:avr' : '';
  const g = groupFor(q.port ?? '', q.board ?? '');
  const boardId = q.board && q.board !== 'arduino' ? q.board : '';

  let name = $state(q.name ?? '');
  let projects = $state<{ name: string; devices: string[] }[]>([]);
  let project = $state(q.project ?? (fromScan ? '' : '__new'));
  let template = $state<'modules' | 'empty' | 'example'>(q.example ? 'example' : 'modules');
  let example = $state(q.example ?? '');
  let host = $state(q.host ?? '');
  let port = $state(q.port && !['3232', '8266', '2040', '65280'].includes(q.port) ? q.port : '');
  let method = $state(q.method ?? '');
  let pw = $state('');
  let showPw = $state(false);
  let prot = $state(false);
  let board = $state<BoardValue>({ core: g ? `${g}@` : '', fqbn: g && boardId ? `${g}:${boardId}` : '', options: {} });
  let saving = $state(false);

  onMount(async () => {
    projects = await get('api/projects');
  });

  const nameOk = $derived(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(name));
  /** Was zum Anlegen noch fehlt – steht sichtbar neben „Anlegen“ */
  const missing = $derived(
    [
      !nameOk ? 'Name' : '',
      !project ? 'Projekt' : '',
      !board.core ? 'Board-Paket' : !board.fqbn ? 'Board' : '',
      project === '__new' && template === 'example' && !example ? 'Beispiel' : '',
    ].filter(Boolean),
  );
  const ready = $derived(nameOk && !!board.fqbn && !!board.core && !!project && (project !== '__new' || template !== 'example' || !!example));

  async function create() {
    saving = true;
    const newProject = project === '__new';
    const r = await tryDo(
      () =>
        post('api/devices', {
          name,
          project: newProject ? name : project,
          newProject,
          template: template === 'example' ? 'modules' : template,
          example: template === 'example' ? example : undefined,
          core: board.core,
          fqbn: board.fqbn,
          options: board.options,
          protected: prot,
          ota: { host, port: port ? Number(port) : null, method, password: pw || undefined },
        }),
      `Gerät „${name}“ angelegt`,
    );
    saving = false;
    if (r) go(`/device/${enc(name)}`);
  }
</script>

<h1>Neues Gerät</h1>
{#if fromScan}
  <div class="notice info small form">
    Aus der Gerätesuche übernommen: <strong>{q.name}</strong> ({q.host || q.ip}{q.port ? `:${q.port}` : ''}{q.board ? `, Board ${q.board}` : ''}). Es wird nur die Definition angelegt – geflasht wird nichts. Wähle noch Projekt, Core-Version und Board-Optionen.
  </div>
{/if}
<div class="card stack form">
  <div class="grid">
    <label class="field">Name (Buchstaben, Ziffern, - und _)
      <input bind:value={name} placeholder="z. B. heizung-keller" />
    </label>
    <label class="field">Projekt (Code)
      <select bind:value={project}>
        {#if fromScan}<option value="" disabled>– wählen –</option>{/if}
        <option value="__new">{name ? `Neues Projekt „${name}“` : 'Neues Projekt (heißt wie das Gerät)'}</option>
        {#each projects as p (p.name)}<option value={p.name}>{p.name}{p.devices.length ? ` (genutzt von ${p.devices.join(', ')})` : ''}</option>{/each}
      </select>
    </label>
  </div>
  {#if name && !nameOk}<div class="notice small">Name: nur Buchstaben, Ziffern, - und _</div>{/if}
  {#if project === '__new'}
    <div class="tpl">
      <label class:on={template === 'modules'}>
        <input type="radio" bind:group={template} value="modules" />
        <span><strong>Mit Vorlage (empfohlen)</strong><br /><span class="muted small">Schlanke .ino, Module unter src/ (Netzwerk + OTA, Beispiel-Blinker), config.h – Aufbau wie in der Embedded-Praxis.</span></span>
      </label>
      <label class:on={template === 'empty'}>
        <input type="radio" bind:group={template} value="empty" />
        <span><strong>Leer</strong><br /><span class="muted small">Nur eine .ino mit setup() und loop().</span></span>
      </label>
      <label class:on={template === 'example'}>
        <input type="radio" bind:group={template} value="example" />
        <span><strong>Aus Beispiel</strong><br /><span class="muted small">Fertiges, lauffähiges Projekt: Relais, Taster, Rollladen, S0-Zähler, Schrittkette … – danach frei änderbar.</span></span>
      </label>
    </div>
    {#if template === 'empty'}<div class="notice small">Ohne OTA im Code kann das Gerät nach dem ersten Flash nur noch per USB aktualisiert werden.</div>{/if}
    {#if template === 'example'}<p class="muted small">Das Beispiel wählst du unten, nach dem Board – dann siehst du nur passende.</p>{/if}
  {/if}
  {#if fromScan && project === ''}<p class="muted small">Code des Geräts noch nicht in Sketchyard? Zuerst unter <a href="#/projects">Projekte</a> importieren, dann hier auswählen.</p>{/if}

  <h2>Board</h2>
  <BoardPicker bind:value={board} />

  {#if project === '__new' && template === 'example'}
    <h2>Beispiel</h2>
    {#if board.fqbn}<ExamplePicker bind:selected={example} fqbn={board.fqbn} />{:else}<p class="muted small">Zuerst oben das Board wählen – dann erscheinen die passenden Beispiele.</p>{/if}
  {/if}

  <h2>OTA <span class="muted small">(Flashen übers Netzwerk – kann auch später eingetragen werden)</span></h2>
  <div class="grid">
    <label class="field">Adresse (IP oder name.local)
      <input bind:value={host} placeholder="z. B. 192.168.1.50 oder geraet.local" />
    </label>
    <label class="field">Port (leer = Standard des Boards)
      <input bind:value={port} inputmode="numeric" />
    </label>
    <label class="field">Passwort {#if q.auth === 'yes'}<span class="warn-text">– das Gerät verlangt eins</span>{/if}
      <span class="row">
        {#if showPw}<input class="grow" bind:value={pw} autocomplete="off" />{:else}<input class="grow" type="password" bind:value={pw} autocomplete="new-password" />{/if}
        <button class="flat small" onclick={() => (showPw = !showPw)}>{showPw ? 'verbergen' : 'zeigen'}</button>
      </span>
    </label>
  </div>
  <p class="muted small">Das Passwort wird in <code>secrets.yaml</code> abgelegt, die Definition verweist nur mit <code>!secret</code> darauf.{method === 'http' ? ' OTA-Verfahren: ArduinoOTA von JAndrassy (HTTP).' : ''}</p>
  <label class="switch">
    <input type="checkbox" bind:checked={prot} />
    <span><strong>Geschützt</strong> – Gerät bewegt oder heizt etwas (Rollläden, Dach, Heizung): Flashen nur nach Eintippen des Namens, kein „Installieren“ aus Home Assistant.</span>
  </label>

  <div class="row">
    <span class="muted small grow" style="overflow-wrap:anywhere">
      {#if missing.length}<span class="warn-text">Zum Anlegen fehlt noch: {missing.join(', ')}</span>
      {:else if board.fqbn}Wird gebaut mit <code>{board.fqbn}{Object.keys(board.options).length ? ':' + Object.entries(board.options).map(([k, v]) => `${k}=${v}`).join(',') : ''}</code>, Core {board.core}.{/if}
    </span>
    <a class="btn flat" href="#/">Abbrechen</a>
    <button disabled={!ready || saving} onclick={create} title={missing.length ? `Es fehlt: ${missing.join(', ')}` : ''}>Anlegen</button>
  </div>
</div>

<style>
  .form {
    max-width: 1000px;
  }
  .notice.form {
    margin-bottom: 12px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
  }
  .tpl {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .tpl label {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 10px;
    cursor: pointer;
  }
  .tpl label.on {
    border-color: var(--primary);
    background: color-mix(in srgb, var(--primary) 6%, transparent);
  }
  .switch {
    display: flex;
    gap: 10px;
    align-items: flex-start;
  }
  .switch input {
    margin-top: 3px;
    width: 16px;
    height: 16px;
    accent-color: var(--warn);
  }
  @media (max-width: 700px) {
    .tpl {
      grid-template-columns: 1fr;
    }
  }
</style>
