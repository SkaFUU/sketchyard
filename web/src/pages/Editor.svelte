<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, put, del, enc } from '../lib/api';
  import { live, onJobFinished } from '../lib/live.svelte';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { route } from '../lib/router.svelte';
  import { monaco, themeName, baseOptions, langFor } from '../lib/monaco';
  import JobLog from '../components/JobLog.svelte';

  let { project }: { project: string } = $props();

  let files = $state<{ path: string; size: number }[]>([]);
  let current = $state<string | null>(null);
  let dirty = $state<Record<string, boolean>>({});
  let devices = $state<string[]>([]);
  let device = $state('');
  let buildJob = $state<string | null>(null);
  let el: HTMLDivElement;
  let ed: monaco.editor.IStandaloneCodeEditor | undefined;
  const models = new Map<string, { model: monaco.editor.ITextModel; saved: string }>();

  async function loadFiles() {
    files = await get(`api/projects/${enc(project)}/files`);
  }

  async function open(path: string, line?: number) {
    if (!ed) return;
    let m = models.get(path);
    if (!m) {
      const { content } = await get<{ content: string }>(`api/projects/${enc(project)}/file?path=${enc(path)}`);
      const model = monaco.editor.createModel(content, langFor(path), monaco.Uri.parse(`file:///${project}/${path}`));
      m = { model, saved: content };
      models.set(path, m);
      model.onDidChangeContent(() => (dirty[path] = model.getValue() !== m!.saved));
    }
    ed.setModel(m.model);
    current = path;
    applyMarkers();
    if (line) {
      ed.revealLineInCenter(line);
      ed.setPosition({ lineNumber: line, column: 1 });
      ed.focus();
    }
  }

  async function save(path = current) {
    if (!path) return;
    const m = models.get(path);
    if (!m) return;
    const content = m.model.getValue();
    if (await tryDo(() => put(`api/projects/${enc(project)}/file?path=${enc(path)}`, { content }))) {
      m.saved = content;
      dirty[path] = false;
      await loadFiles();
    }
  }
  async function saveAll() {
    for (const p of Object.keys(dirty)) if (dirty[p]) await save(p);
  }

  async function newFile() {
    const p = prompt('Neue Datei (z. B. sensor.h oder src/util.cpp):');
    if (!p) return;
    if (await tryDo(() => put(`api/projects/${enc(project)}/file?path=${enc(p)}`, { content: '' }))) {
      await loadFiles();
      await open(p);
    }
  }
  async function removeFile(p: string) {
    if (!confirm(`„${p}“ löschen?`)) return;
    if (await tryDo(() => del(`api/projects/${enc(project)}/file?path=${enc(p)}`))) {
      models.get(p)?.model.dispose();
      models.delete(p);
      if (current === p) current = null;
      await loadFiles();
      if (!current && files[0]) await open(files[0].path);
    }
  }

  async function build() {
    if (Object.values(dirty).some(Boolean)) await saveAll();
    const r = await tryDo(() => post<{ job: string }>(`api/devices/${enc(device)}/build`));
    if (r) buildJob = r.job;
  }

  // Fehler/Warnungen aus dem Build in den Editor eintragen
  type Diag = { file: string; line: number; col?: number; severity: string; message: string };
  const job = $derived(live.jobs.find((j) => j.id === buildJob));
  let diags = $state<Diag[]>([]);
  function applyMarkers() {
    for (const [path, m] of models) {
      const list = diags.filter((d) => d.file === path);
      monaco.editor.setModelMarkers(
        m.model,
        'build',
        list.map((d) => ({
          startLineNumber: d.line,
          endLineNumber: d.line,
          startColumn: d.col ?? 1,
          endColumn: d.col ? d.col + 1 : 1000,
          message: d.message,
          severity: d.severity === 'warning' ? monaco.MarkerSeverity.Warning : d.severity === 'note' ? monaco.MarkerSeverity.Info : monaco.MarkerSeverity.Error,
        })),
      );
    }
  }

  onMount(() => {
    ed = monaco.editor.create(el, { ...baseOptions, theme: themeName(), model: null });
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB, () => device && void build());
    void (async () => {
      await loadFiles();
      const ps = await get<{ name: string; devices: string[] }[]>('api/projects');
      devices = ps.find((p) => p.name === project)?.devices ?? [];
      device = devices[0] ?? '';
      // Meldungen des letzten Builds (egal wo gestartet) im Code markieren
      const last = live.jobs.find((j) => j.kind === 'build' && j.device && devices.includes(j.device) && (j.state === 'done' || j.state === 'failed'));
      if (last) {
        diags = ((last.result as { diags?: Diag[] })?.diags ?? []) as Diag[];
        device = last.device!;
      }
      const f = route.query.file && files.some((x) => x.path === route.query.file) ? route.query.file : files[0]?.path;
      if (f) await open(f, Number(route.query.line) || undefined);
    })();
    const off = onJobFinished((j) => {
      if (j.id === buildJob) {
        diags = ((j.result as { diags?: Diag[] })?.diags ?? []) as Diag[];
        applyMarkers();
        const errs = diags.filter((d) => d.severity === 'error');
        if (j.state === 'done') toast('Build erfolgreich');
        else if (errs[0] && errs[0].file !== current && files.some((f) => f.path === errs[0].file)) void open(errs[0].file, errs[0].line);
        else if (errs[0]) ed?.revealLineInCenter(errs[0].line);
      }
    });
    const warn = (e: BeforeUnloadEvent) => {
      if (Object.values(dirty).some(Boolean)) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      off();
      window.removeEventListener('beforeunload', warn);
      for (const m of models.values()) m.model.dispose();
      ed?.dispose();
    };
  });

  // Sprung aus dem Build-Log (#/editor/x?file=…&line=…)
  $effect(() => {
    const f = route.query.file;
    const l = Number(route.query.line) || undefined;
    if (ed && f && files.some((x) => x.path === f)) void open(f, l);
  });
</script>

<div class="row head">
  <h1 class="grow">{project}</h1>
  {#if devices.length}
    <select bind:value={device} title="Mit der Definition dieses Geräts bauen">
      {#each devices as d (d)}<option value={d}>{d}</option>{/each}
    </select>
    <button onclick={build} disabled={!device || job?.state === 'running' || job?.state === 'queued'} title="Strg+B">
      {#if job?.state === 'running' || job?.state === 'queued'}<span class="spin"></span>{/if}Bauen
    </button>
    <a class="btn flat" href="#/device/{enc(device)}">Gerät</a>
  {:else}
    <span class="muted small">Kein Gerät nutzt dieses Projekt – zum Bauen ein Gerät anlegen.</span>
  {/if}
  <button class="flat" onclick={saveAll} disabled={!Object.values(dirty).some(Boolean)} title="Strg+S">Alles speichern</button>
</div>

<div class="ide">
  <div class="files card">
    <div class="row small"><strong class="grow">Dateien</strong><button class="small flat" onclick={newFile}>+ Neu</button></div>
    {#each files as f (f.path)}
      <div class="file" class:active={current === f.path}>
        <button class="name" onclick={() => open(f.path)} title={f.path}>
          {f.path}{dirty[f.path] ? ' •' : ''}
          {#if diags.some((d) => d.file === f.path && d.severity === 'error')}<span class="badge err">!</span>{/if}
        </button>
        {#if f.path !== `${project}.ino`}<button class="x" title="Löschen" onclick={() => removeFile(f.path)}>×</button>{/if}
      </div>
    {/each}
  </div>
  <div class="main">
    <div class="editor" bind:this={el}></div>
    {#if buildJob}
      <div class="log">
        <div class="row small"><span class="grow"></span><button class="small flat" onclick={() => (buildJob = null)}>Log schließen</button></div>
        <JobLog jobId={buildJob} {project} height="200px" />
      </div>
    {/if}
  </div>
</div>

<style>
  .head {
    margin-bottom: 12px;
  }
  .head h1 {
    margin: 0;
  }
  .ide {
    display: grid;
    grid-template-columns: 230px 1fr;
    gap: 12px;
    height: calc(100vh - 120px);
    min-height: 420px;
  }
  .files {
    padding: 8px;
    overflow: auto;
  }
  .file {
    display: flex;
    align-items: center;
    border-radius: 6px;
  }
  .file.active {
    background: color-mix(in srgb, var(--primary) 12%, transparent);
  }
  .file .name {
    flex: 1;
    background: none;
    color: var(--text);
    text-align: left;
    padding: 5px 8px;
    font-weight: 400;
    overflow: hidden;
    text-overflow: ellipsis;
    justify-content: flex-start;
  }
  .file .name:hover {
    background: var(--hover);
  }
  .file .x {
    background: none;
    color: var(--text2);
    padding: 2px 8px;
    visibility: hidden;
  }
  .file:hover .x {
    visibility: visible;
  }
  .main {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .editor {
    flex: 1;
    border: 1px solid var(--divider);
    border-radius: 8px;
    overflow: hidden;
    min-height: 200px;
  }
</style>
