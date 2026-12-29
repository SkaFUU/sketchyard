<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { get, post, put, del, enc, fwDate, fmtTime } from '../lib/api';
  import { live, onJobFinished } from '../lib/live.svelte';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { route, go } from '../lib/router.svelte';
  import { askText, confirmBox } from '../lib/dialog.svelte';
  import { buildDevice, cleanHaOrphans, cleanLegacyTopics, clearBuildFiles, deleteDevice, deleteProject, deviceCommand, flashOta, otaAddr, renameDevice, stateAddrText } from '../lib/actions';
  import { fmtUptime, resetText } from '../lib/types';
  import DevLog from '../components/DevLog.svelte';
  import DevWatch from '../components/DevWatch.svelte';
  import { monaco, themeName, baseOptions, langFor } from '../lib/monaco';
  import JobLog from '../components/JobLog.svelte';
  import FileTree, { type PFile } from '../components/FileTree.svelte';
  import IoPalette from '../components/IoPalette.svelte';
  import { paletteText } from '../lib/texts';
  import DevicePanel, { type Detail, type Fw, type Tab } from '../components/DevicePanel.svelte';
  import InstallDialog from '../components/InstallDialog.svelte';
  import MoreMenu, { type MenuItem } from '../components/MoreMenu.svelte';
  import HistoryDialog from '../components/HistoryDialog.svelte';
  import { savePending, leaveOk, unsaved, ioFocus, type SaveResult } from '../lib/pending';
  import { t } from '../lib/i18n.svelte';

  // Aufruf: #/device/<gerät> (Projekt des Geräts) oder #/editor/<projekt> (erstes Gerät des Projekts)
  let { device: deviceProp, project: projectProp }: { device?: string; project?: string } = $props();

  let project = $state(untrack(() => projectProp) ?? ''); // Seite wird je Gerät/Projekt neu aufgebaut ({#key})
  let devices = $state<string[]>([]);
  let device = $state(untrack(() => deviceProp) ?? '');
  let dev = $state<Detail | null>(null);
  let fws = $state<Fw[]>([]);
  let loadErr = $state('');
  // Board-Klartextname für den Kopf (statt Board-ID)
  let boardName = $state('');
  let boardNameFor = '';
  $effect(() => {
    const core = dev?.core;
    const board = dev?.board;
    const key = `${core}|${board}`;
    if (!core || !board || key === boardNameFor) return;
    boardNameFor = key;
    boardName = '';
    get<{ boards?: { id: string; name: string }[] }>(`api/cores/${enc(core)}/boards`)
      .then((r) => (boardName = r.boards?.find((b) => b.id === board)?.name ?? ''))
      .catch(() => {});
  });

  // ---------- Layout (verstellbar, gemerkt) ----------
  const LS = 'sketchyard.ws';
  const saved = JSON.parse(localStorage.getItem(LS) ?? '{}') as { files?: number; panel?: number; log?: number; panelOpen?: boolean };
  let wFiles = $state(saved.files ?? 230);
  let wPanel = $state(saved.panel ?? 420);
  let hLog = $state(saved.log ?? 220);
  // Log nur offen, wenn eine Aktion läuft oder der Anwender ihn aufklappt (B9) – nicht gemerkt
  let logOpen = $state(live.jobs.some((j) => j.device === (untrack(() => deviceProp) ?? '') && (j.state === 'running' || j.state === 'queued')));
  let panelOpen = $state(saved.panelOpen ?? true);
  $effect(() => localStorage.setItem(LS, JSON.stringify({ files: wFiles, panel: wPanel, log: hLog, panelOpen })));
  let narrow = $state(innerWidth < 900);
  // schmale Ansicht: ein Bereich – Gerät zuerst (Checkliste), Code nur auf Wunsch (B13)
  let pane = $state<'files' | 'code' | 'device'>(untrack(() => deviceProp) && innerWidth < 900 ? 'device' : 'code');
  function drag(e: PointerEvent, what: 'files' | 'panel' | 'log') {
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const start = what === 'files' ? wFiles : what === 'panel' ? wPanel : hLog;
    const move = (m: PointerEvent) => {
      if (what === 'files') wFiles = Math.min(480, Math.max(150, start + m.clientX - x0));
      else if (what === 'panel') wPanel = Math.min(720, Math.max(280, start - (m.clientX - x0)));
      else hLog = Math.min(innerHeight - 200, Math.max(90, start - (m.clientY - y0)));
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      document.body.style.cursor = '';
    };
    document.body.style.cursor = what === 'log' ? 'row-resize' : 'col-resize';
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  }

  // ---------- Gerät ----------
  async function loadDevice() {
    if (!device) {
      dev = null;
      fws = [];
      return;
    }
    try {
      dev = await get<Detail>(`api/devices/${enc(device)}`);
      fws = dev.error ? [] : await get<Fw[]>(`api/devices/${enc(device)}/firmware`);
      if (!project && dev.project) project = dev.project;
    } catch (e) {
      loadErr = (e as Error).message;
    }
  }
  async function loadProjectDevices() {
    const ps = await get<{ name: string; devices: string[] }[]>('api/projects');
    devices = ps.find((p) => p.name === project)?.devices ?? [];
    if (!ps.some((p) => p.name === project)) loadErr = t('Project “{name}” does not exist', { name: project });
  }
  async function removeProject() {
    if (!(await leaveOk())) return;
    await loadProjectDevices();
    if (await deleteProject(project, devices)) go('/projects');
  }
  /** ⋯ → „Löschen …“ (0.24): Gerät + HA-Einträge + Projekt (bleibt, wenn ein anderes Gerät es nutzt) */
  async function removeDevice() {
    if (!dev || !(await leaveOk())) return;
    if (await deleteDevice({ name: dev.name, project: dev.project, protected: dev.protected })) go('/');
  }
  /** ⋯ → „Umbenennen …“ (1.1): nur der Anzeigename */
  async function renameDev() {
    if (dev && (await renameDevice({ name: dev.name, friendlyName: dev.friendlyName }))) await loadDevice();
  }
  const st = $derived(dev ? (live.status[dev.name] ?? dev.status) : undefined);
  const jobsHere = $derived(live.jobs.filter((j) => j.device === device));
  const busy = (kind: string) => jobsHere.some((j) => j.kind === kind && (j.state === 'running' || j.state === 'queued'));
  function switchDevice(d: string) {
    device = d;
    history.replaceState(null, '', `#/device/${enc(d)}`);
    shownJob = null;
    void loadDevice();
  }

  // ---------- Dateien + Editor ----------
  let files = $state<PFile[]>([]);
  let current = $state<string | null>(null);
  let dirty = $state<Record<string, boolean>>({});
  let el = $state<HTMLDivElement>();
  let ed: monaco.editor.IStandaloneCodeEditor | undefined;
  const models = new Map<string, { model: monaco.editor.ITextModel; saved: string }>();
  const anyDirty = $derived(Object.values(dirty).some(Boolean));

  /** Palette: Aufruf an der Cursorstelle einfügen (ersetzt eine Markierung). */
  function insertCode(code: string) {
    if (!ed?.getModel()) return toast(paletteText.noEditor, true);
    const model = ed.getModel()!;
    let sel = ed.getSelection();
    if (!sel) return;
    let text = code;
    // Noch kein Cursor gesetzt (1:1, keine Markierung): neue Zeile am Ende von loop() bzw. der Datei
    if (sel.isEmpty() && sel.startLineNumber === 1 && sel.startColumn === 1) {
      const lines = model.getLinesContent();
      const lp = lines.findIndex((l) => /^\s*void\s+loop\s*\(/.test(l));
      const end = lp >= 0 ? lines.findIndex((l, i) => i > lp && /^\}/.test(l)) : -1;
      const at = end >= 0 ? end + 1 : model.getLineCount();
      const col = end >= 0 ? 1 : model.getLineMaxColumn(at);
      sel = new monaco.Selection(at, col, at, col);
      text = end >= 0 ? `  ${code}\n` : `\n${code}`;
    }
    ed.pushUndoStop(); // eigener Rückgängig-Schritt (nicht mit Getipptem verschmelzen)
    ed.executeEdits('palette', [{ range: sel, text, forceMoveMarkers: true }]);
    ed.pushUndoStop();
    if (text !== code) ed.setPosition(text.startsWith('\n') ? model.getPositionAt(model.getValueLength()) : new monaco.Position(sel.startLineNumber, code.length + 3));
    ed.revealPositionInCenterIfOutsideViewport(ed.getPosition()!);
    if (narrow) pane = 'code';
    ed.focus();
  }

  async function loadFiles() {
    files = await get<PFile[]>(`api/projects/${enc(project)}/files`);
  }
  async function open(path: string, line?: number, show = true) {
    if (!ed) return;
    let m = models.get(path);
    if (!m) {
      const { content } = await get<{ content: string }>(`api/projects/${enc(project)}/file?path=${enc(path)}`);
      const model = monaco.editor.createModel(content, langFor(path), monaco.Uri.parse(`file:///${project}/${path}`));
      m = { model, saved: content };
      models.set(path, m);
      const mm = m;
      model.onDidChangeContent(() => (dirty[path] = model.getValue() !== mm.saved));
    }
    ed.setModel(m.model);
    current = path;
    if (narrow && show) pane = 'code';
    applyMarkers();
    if (line) {
      ed.revealLineInCenter(line);
      ed.setPosition({ lineNumber: line, column: 1 });
    }
    if (show) ed.focus();
  }
  async function save(path = current) {
    if (!path) return;
    const m = models.get(path);
    if (!m) return;
    const content = m.model.getValue();
    if (await tryDo(() => put(`api/projects/${enc(project)}/file?path=${enc(path)}`, { content }))) {
      m.saved = content;
      dirty[path] = false;
    }
  }
  async function saveAll() {
    for (const p of Object.keys(dirty)) if (dirty[p]) await save(p);
    await loadFiles();
  }
  function dropModel(p: string) {
    for (const k of [...models.keys()])
      if (k === p || k.startsWith(p + '/')) {
        models.get(k)!.model.dispose();
        models.delete(k);
        delete dirty[k];
      }
  }
  async function newFile(dir?: string) {
    const p = await askText(t('New file'), t('Path in the project'), dir ? `${dir}/` : '', t('For example src/sensor.h, data/index.html or another .ino tab.'));
    if (!p) return;
    if (await tryDo(() => put(`api/projects/${enc(project)}/file?path=${enc(p)}`, { content: '' }))) {
      await loadFiles();
      await open(p);
    }
  }
  async function newDir() {
    const p = await askText(t('New folder'), t('Path in the project'), '', t('For example data or src/sensors.'));
    if (p && (await tryDo(() => post(`api/projects/${enc(project)}/dir`, { path: p })))) await loadFiles();
  }
  async function rename(p: string) {
    if (Object.keys(dirty).some((k) => dirty[k] && (k === p || k.startsWith(p + '/')))) return toast(t('Save first, then rename'), true);
    const to = await askText(t('Rename / move'), t('New path'), p);
    if (!to || to === p) return;
    if (await tryDo(() => post(`api/projects/${enc(project)}/rename`, { from: p, to }))) {
      const old = current;
      const wasOpen = old === p || old?.startsWith(p + '/');
      dropModel(p);
      await loadFiles();
      if (wasOpen) {
        current = null;
        const target = old === p ? to : to + old!.slice(p.length);
        if (target) await open(target);
        else if (files[0]) await open(files.find((f) => !f.dir)!.path);
      }
    }
  }
  async function remove(p: string, isDir: boolean) {
    if (!(await confirmBox(isDir ? t('Delete folder') : t('Delete file'), isDir ? t('Delete “{p}” with all files in it?', { p }) : t('Delete “{p}”?', { p }), t('Delete'), true))) return;
    if (await tryDo(() => del(`api/projects/${enc(project)}/file?path=${enc(p)}`))) {
      const wasOpen = current === p || current?.startsWith(p + '/');
      dropModel(p);
      await loadFiles();
      if (wasOpen) {
        current = null;
        const f = files.find((x) => !x.dir);
        if (f) await open(f.path);
      }
    }
  }

  // ---------- Neues Modul (mit Vorschau) ----------
  let modPreview = $state<{ name: string; files: { path: string; content: string }[]; ino: { path: string; before: string; after: string; changed: boolean; notes: string[] } } | null>(null);
  let diffEl = $state<HTMLDivElement>();
  let diffEd: monaco.editor.IStandaloneDiffEditor | undefined;
  async function newModule() {
    if (anyDirty && !(await confirmBox(t('Unsaved changes'), t('Save everything before the new module?'), t('Save')))) return;
    await saveAll();
    const n = await askText(t('New module'), t('Name (e.g. pump, heatingcircuit)'), '', t('Creates src/<name>.h and .cpp with a class, begin() and update() and adds it to the .ino. You see the change first.'));
    if (!n) return;
    const r = await tryDo(() => post<NonNullable<typeof modPreview>>(`api/projects/${enc(project)}/module/preview`, { name: n }));
    if (r) modPreview = { ...r, name: n };
  }
  $effect(() => {
    if (modPreview && diffEl && !diffEd) {
      diffEd = monaco.editor.createDiffEditor(diffEl, { ...baseOptions, readOnly: true, renderSideBySide: innerWidth > 1000, theme: themeName() });
      diffEd.setModel({ original: monaco.editor.createModel(modPreview.ino.before, 'cpp'), modified: monaco.editor.createModel(modPreview.ino.after, 'cpp') });
    }
    if (!modPreview && diffEd) {
      const m = diffEd.getModel();
      diffEd.dispose();
      m?.original.dispose();
      m?.modified.dispose();
      diffEd = undefined;
    }
  });
  async function applyModule() {
    if (!modPreview) return;
    const p = modPreview;
    const r = await tryDo(() => post<{ files: string[]; notes: string[] }>(`api/projects/${enc(project)}/module`, { name: p.name, before: p.ino.before }));
    if (!r) return;
    modPreview = null;
    const ino = models.get(p.ino.path);
    if (ino && p.ino.changed) {
      ino.saved = p.ino.after;
      ino.model.setValue(p.ino.after);
      dirty[p.ino.path] = false;
    }
    await loadFiles();
    await open(r.files[1] ?? r.files[0]);
    toast(t('Module created: {files}', { files: r.files.join(', ') }) + (r.notes.length ? '\n' + r.notes.join('\n') : ''));
  }

  // ---------- Verlauf (M7.4) ----------
  let historyOpen = $state(false);
  /** Vor „Stand merken“/„Zurück“: offene Änderungen speichern (sonst fehlen sie im Stand bzw. gehen verloren). */
  async function historyBefore() {
    if (!anyDirty) return true;
    if (!(await confirmBox(t('Unsaved changes'), t('Save all open files first?'), t('Save')))) return false;
    await saveAll();
    return !anyDirty;
  }
  /** Nach „Zurück“: Dateien neu laden, offene Editor-Inhalte verwerfen und neu öffnen. */
  async function afterRestore() {
    const was = current;
    for (const m of models.values()) m.model.dispose();
    models.clear();
    dirty = {};
    current = null;
    await loadFiles();
    const f = was && files.some((x) => x.path === was) ? was : files.find((x) => !x.dir)?.path;
    if (f) await open(f, undefined, false);
  }

  // ---------- Bauen / Flashen / Log ----------
  const LIVE = '__live';
  const WATCH = '__watch';
  let shownJob = $state<string | null>(null);
  const logJob = $derived(shownJob ?? jobsHere[0]?.id ?? (dev?.blocks?.logs ? LIVE : null));
  // was das Gerät selbst meldet (Baustein status) – nur dann „läuft“
  const rt = $derived(dev ? (live.runtime[dev.name] ?? dev.runtime) : undefined);
  const runningV = $derived(rt?.report?.version ?? rt?.mdnsVersion);
  type Diag = { file: string; line: number; col?: number; severity: string; message: string };
  let diags = $state<Diag[]>([]);
  const errFiles = $derived(new Set(diags.filter((d) => d.severity === 'error').map((d) => d.file)));
  // Warnungen aus Fremd-Bibliotheken (Datei nicht im Projekt) nur grau als Info (B12)
  const ownWarn = $derived(diags.filter((d) => d.severity === 'warning' && files.some((f) => f.path === d.file)).length);
  const libWarn = $derived(diags.filter((d) => d.severity === 'warning').length - ownWarn);
  function applyMarkers() {
    for (const [path, m] of models) {
      monaco.editor.setModelMarkers(
        m.model,
        'build',
        diags
          .filter((d) => d.file === path)
          .map((d) => ({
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
  async function build() {
    if (!device) return;
    if (anyDirty) await saveAll();
    const j = await buildDevice(device);
    if (j) {
      shownJob = j;
      logOpen = true;
    }
  }
  async function flash() {
    if (!dev) return;
    const j = await flashOta(dev, undefined, loadDevice);
    if (j) {
      shownJob = j;
      logOpen = true;
    }
  }
  let panelTab = $state<Tab | undefined>();
  /** Vor „Installieren“: offene Änderungen speichern, dann Pin-Tabelle prüfen (Fehler stoppen den Bau ohnehin) – M1 */
  async function beforeInstall(): Promise<SaveResult> {
    if (anyDirty) await saveAll();
    const r = await savePending();
    if (r !== true || !dev) return r;
    const name = dev.name;
    const d = await get<{ items: { name: string }[]; issues: { row: number; level: string; text: string }[] }>(`api/devices/${enc(name)}/io`).catch(() => null);
    const e = d?.issues.find((i) => i.level === 'error');
    if (!d || !e) return true;
    return {
      text: e.row >= 0 ? `${d.items[e.row]?.name ?? '?'}: ${e.text}` : e.text,
      go: () => {
        ioFocus.req = { device: name, row: e.row, field: 'pin' };
        panelOpen = true;
        if (narrow) pane = 'device';
        panelTab = 'io';
      },
    };
  }
  let installOpen = $state(false);
  // Knöpfe der Übersichtskarte: #/device/x?do=install bzw. ?do=log (einmal, sobald das Gerät geladen ist)
  let didQuery = false;
  $effect(() => {
    if (didQuery || !dev) return;
    didQuery = true;
    const what = untrack(() => route.query.do);
    if (what === 'install') installOpen = true;
    else if (what === 'log' || what === 'watch') {
      shownJob = what === 'log' ? LIVE : WATCH;
      logOpen = true;
    } else if (what === 'fw') {
      panelTab = 'fw';
      panelOpen = true;
      pane = 'device';
    } else if (untrack(() => route.query.setup)) {
      // gerade angelegt: der nächste Schritt sind die Pins (A15-Neuling-Weg)
      panelTab = 'io';
      panelOpen = true;
      pane = 'device';
    }
  });

  onMount(() => {
    const onResize = () => (narrow = innerWidth < 900);
    addEventListener('resize', onResize);
    void (async () => {
      if (deviceProp) await loadDevice();
      if (!project) return;
      await loadProjectDevices();
      if (!device && devices.length) {
        device = devices[0];
        await loadDevice();
      }
      await loadFiles().catch((e) => (loadErr = (e as Error).message));
      ed = monaco.editor.create(el!, { ...baseOptions, theme: themeName(), model: null });
      // Palette: Aufruf aus der Liste in den Code ziehen – an der Drop-Stelle einfügen
      const PAL = 'application/x-sketchyard-code';
      el!.addEventListener(
        'dragover',
        (e) => {
          if (!e.dataTransfer?.types.includes(PAL)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
        },
        true,
      );
      el!.addEventListener(
        'drop',
        (e) => {
          const code = e.dataTransfer?.getData(PAL);
          if (!code || !ed?.getModel()) return;
          e.preventDefault();
          e.stopPropagation();
          const pos = ed.getTargetAtClientPoint(e.clientX, e.clientY)?.position;
          if (pos) ed.setPosition(pos);
          insertCode(code);
        },
        true,
      );
      ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
      ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB, () => void build());
      const last = live.jobs.find((j) => j.kind === 'build' && j.device === device && (j.state === 'done' || j.state === 'failed'));
      if (last) diags = ((last.result as { diags?: Diag[] })?.diags ?? []) as Diag[];
      const want = route.query.file && files.some((x) => x.path === route.query.file) ? route.query.file : `${project}.ino`;
      // erste Datei laden; auf dem Handy bleibt die Geräteseite vorn (außer bei Sprung zu Datei/Zeile)
      await open(files.some((f) => f.path === want) ? want : (files.find((f) => !f.dir)?.path ?? want), Number(route.query.line) || undefined, !narrow || !!route.query.file || pane === 'code');
    })();
    const off = onJobFinished((j) => {
      if (j.device !== device) return;
      void loadDevice();
      if (j.kind === 'build') {
        diags = ((j.result as { diags?: Diag[] })?.diags ?? []) as Diag[];
        applyMarkers();
        const errs = diags.filter((d) => d.severity === 'error');
        if (j.state === 'done') toast(t('Build successful'));
        else if (errs[0] && files.some((f) => f.path === errs[0].file)) void open(errs[0].file, errs[0].line);
      }
    });
    const warn = (e: BeforeUnloadEvent) => {
      if (Object.values(dirty).some(Boolean) || unsaved.size) e.preventDefault();
    };
    addEventListener('beforeunload', warn);
    return () => {
      off();
      removeEventListener('resize', onResize);
      removeEventListener('beforeunload', warn);
      for (const m of models.values()) m.model.dispose();
      ed?.dispose();
    };
  });
  // Sprung aus dem Log (#/editor/x?file=…&line=…)
  $effect(() => {
    const f = route.query.file;
    const l = Number(route.query.line) || undefined;
    if (ed && f && files.some((x) => x.path === f)) void open(f, l);
  });
  const shortJob = (k: string) => ({ build: 'Build', flash: 'Flash' })[k] ?? k;
</script>

{#if loadErr}
  <div class="notice err" style="margin:16px">{loadErr} <a href="#/">{t('To the overview')}</a></div>
{:else}
  <div class="ws" class:narrow>
    <!-- Kopfzeile: Gerät, Zustand, Bauen/Flashen immer sichtbar -->
    <header class="wsbar">
      {#if dev}
        <span class="dot" class:on={st?.online || rt?.online} title={rt?.online ? t('reports via MQTT') : st?.online ? `online${st.ip ? ' · ' + st.ip : ''}` : 'offline'}></span>
      {/if}
      <div class="title">
        <div class="row">
          {#if devices.length > 1}
            <select class="devsel" value={device} onchange={(e) => switchDevice((e.target as HTMLSelectElement).value)} title={t('Device of this project')}>
              {#each devices as d (d)}<option value={d}>{d}</option>{/each}
            </select>
          {:else}
            <h1>{dev?.friendlyName ?? (device || project)}</h1>
          {/if}
          {#if dev?.protected}<span class="badge lock" title={t('Protected: flashing only after typing the name, not from Home Assistant')}>🔒 {t('protected')}</span>{/if}
          {#if rt?.report?.safe_mode}<span class="badge err" title={t('Own code is not running – flash new firmware or “Start normally”')}>{t('Safe mode')}</span>{/if}
          {#if dev?.updateDue}<span class="badge info">{t('Update ready')}</span>
          {:else if dev?.libUpdate}<span class="badge info" title={`${dev.libUpdate.from} → ${dev.libUpdate.to}`}>{t('New device library')}</span>{/if}
          {#if dev?.fqbn?.includes(':esp32c3') && rt?.report && ((rt.report.rssi && rt.report.rssi < -75) || (rt.report.reconnects ?? 0) >= 5)}
            <span class="badge info" title={t('ESP32-C3 boards (e.g. SuperMini) often have a poorly matched antenna: full transmit power disturbs their own reception. Try transmit power 8.5 dBm in the tab Blocks → Network, rebuild and flash. If it gets worse, go back to the default.')}>{t('Tip: transmit power 8.5 dBm ({rssi} dBm, {n} reconnects)', { rssi: rt.report.rssi ?? '', n: rt.report.reconnects ?? 0 })}</span>
          {/if}
          {#if rt?.report?.wifi_stored}
            <span class="badge warn" title={rt.report.wifi_from_store ? t('The device is connected to a WiFi that was entered on the device (emergency hotspot) – not the one from the definition') : t('A WiFi is stored on the device (emergency hotspot); it currently uses the one from the definition')}>{t('WiFi changed on the device')}</span>
            <button class="flat small" onclick={() => deviceCommand(dev!, 'wifi_forget')} disabled={!rt?.online} title={t('Delete the stored WiFi – then the WiFi from the definition applies again')}>{t('delete stored WiFi')}</button>
          {/if}
        </div>
        <div class="muted small sub">
          {#if dev}
            {#if dev.friendlyName}<span title={t('Device name (fixed: MQTT topics, Home Assistant, firmware)')}>{dev.name}</span> · {/if}{t('Project')} <strong>{project}</strong> · <span title={dev.fqbn}>{boardName || dev.board || '–'}</span>
            {#if runningV}
              · {t('running')} v{runningV}{#if rt?.report?.uptime !== undefined}&nbsp;{t('for {time}', { time: fmtUptime(rt.report.uptime) })}{/if}
              {#if rt?.report?.reset} · {t('Start')}: <span title={t('Reason of the last start, reported by the device')}>{resetText(rt.report.reset)}{rt.report.at ? ` (${rt.report.at})` : ''}</span>{/if}
            {:else if dev.installed} · {t('flashed')} {dev.installed.version ? `v${dev.installed.version}` : `(${t('no version')})`} ({fwDate(dev.installed.id)}){/if}
            {#if dev.host} · {dev.host}{#if st?.ip && st.ip !== dev.host}&nbsp;({st.ip}){/if}{:else if dev.hostState} · {stateAddrText(dev.hostState)}{/if}
          {:else}
            {t('Project without device – to build:')} <a href="#/new?project={enc(project)}">{t('Add device')}</a>
          {/if}
        </div>
      </div>
      <span class="grow"></span>
      {#if anyDirty}<button class="flat" onclick={saveAll} title={t('Ctrl+S saves the open file')}>{t('Save all')}</button>{/if}
      {#if project}<button class="flat" onclick={() => (historyOpen = true)} title={t('Earlier states of the project, what changed, back to a state')}>{t('History')}</button>{/if}
      {#if rt?.report?.safe_mode && dev?.blocks?.status}
        <button class="flat" onclick={() => deviceCommand(dev!, 'normal')} title={t('Leave safe mode, restart with own code')}>{t('Start normally')}</button>
      {/if}
      {#if dev}
        <!-- ein Hauptknopf (A15/B9): bauen + übers WLAN oder per USB; ⋯ bleibt daneben (kein Umbruch) -->
        <span class="mainact">
        <button onclick={() => (installOpen = true)} disabled={!!dev.error} title={dev.updateDue ? t('Newer firmware is ready') : t('Build and put it on the device')}>
          {#if busy('build') || busy('flash')}<span class="spin"></span>{/if}{dev.protected ? '🔒 ' : ''}{t('Install')}
        </button>
        <MoreMenu
          items={[
            { icon: 'check', label: `${t('Build only (check)')}  Ctrl+B`, run: build, disabled: busy('build') },
            dev.ota ? { icon: 'install', label: t('Flash newest over WiFi'), run: flash, disabled: !fws.length || !otaAddr(dev) || busy('flash'), title: !otaAddr(dev) ? t('OTA address missing (definition)') : undefined } : null,
            { icon: 'chip', label: t('Firmware versions and USB …'), run: async () => { if (panelTab === 'io' && !(await leaveOk())) return; panelTab = 'fw'; panelOpen = true; pane = 'device'; } },
            dev.blocks?.watch ? { icon: 'watch', label: t('Live values (SY_WATCH)'), run: () => ((shownJob = WATCH), (logOpen = true)) } : null,
            { icon: 'broom', label: t('Remove orphaned entries …'), run: () => cleanHaOrphans(dev!), title: t('Home Assistant entries of deleted pin rows: preview, then remove') },
            { icon: 'broom', label: t('Remove old topics …'), run: () => cleanLegacyTopics(dev!), title: t('Retained messages of the old firmware (e.g. ArduinoHA) after the migration') },
            dev.blocks?.status && !rt?.report?.safe_mode ? { icon: 'restart', label: t('Restart'), run: () => deviceCommand(dev!, 'restart'), disabled: !rt?.online, title: rt?.online ? undefined : t('Device does not report') } : null,
            { icon: 'edit', label: t('Rename …'), run: renameDev, title: t('Display name only in Sketchyard') },
            { icon: 'broom', label: t('Clear build files …'), run: () => clearBuildFiles(dev!), disabled: busy('build') || busy('flash') },
            { icon: 'trash', label: t('Delete …'), danger: true, run: removeDevice },
          ].filter((x) => x) as MenuItem[]}
        />
        </span>
      {:else if project}
        <MoreMenu items={[{ icon: 'trash', label: t('Delete project …'), danger: true, run: removeProject }]} />
      {/if}
      {#if !narrow}
        <button class="flat icon" onclick={async () => { if (panelOpen && !narrow && !(await leaveOk())) return; panelOpen = !panelOpen; }} title={panelOpen ? t('Collapse sidebar') : t('Expand sidebar')} aria-label={panelOpen ? t('Collapse sidebar') : t('Expand sidebar')}>{panelOpen ? '⇥' : '⇤'}</button>
      {/if}
    </header>

    {#if narrow}
      <div class="seg panes">
        <button class:on={pane === 'files'} onclick={() => (pane = 'files')}>{t('Files')}</button>
        <button class:on={pane === 'code'} onclick={() => (pane = 'code')}>Code{anyDirty ? ' •' : ''}</button>
        <button class:on={pane === 'device'} onclick={() => (pane = 'device')}>{t('Device')}</button>
      </div>
    {/if}

    <div class="cols" style={narrow ? '' : `grid-template-columns:${wFiles}px 5px minmax(0,1fr)${panelOpen && dev ? ` 5px ${wPanel}px` : ''}`}>
      <div class="files" class:hide={narrow && pane !== 'files'}>
        <FileTree {project} {files} {current} {dirty} {errFiles} onopen={open} onnewfile={newFile} onnewdir={newDir} onnewmodule={newModule} onrename={rename} ondelete={remove} palette={dev ? palette : undefined} paletteLabel={paletteText.tab} paletteTitle={paletteText.tabTitle} />
        {#snippet palette()}
          <IoPalette {device} rev={dev} oninsert={insertCode} onedit={() => ((panelTab = 'io'), (panelOpen = true), (pane = 'device'))} />
        {/snippet}
      </div>
      {#if !narrow}<div class="grip v" role="separator" aria-orientation="vertical" onpointerdown={(e) => drag(e, 'files')}></div>{/if}
      <div class="code" class:hide={narrow && pane !== 'code'}>
        {#if current}<div class="crumb mono small">{current}{dirty[current] ? ' ●' : ''}</div>{/if}
        <div class="editor" bind:this={el}></div>
      </div>
      {#if dev && (narrow || panelOpen)}
        {#if !narrow}<div class="grip v" role="separator" aria-orientation="vertical" onpointerdown={(e) => drag(e, 'panel')}></div>{/if}
        <div class="side" class:hide={narrow && pane !== 'device'}>
          {#key dev.name}
            <DevicePanel {dev} {fws} busyFlash={busy('flash')} onchanged={loadDevice} onjob={(j) => ((shownJob = j), (logOpen = true))} bind:tab={panelTab} oninstall={() => (installOpen = true)} />
          {/key}
        </div>
      {/if}
    </div>

    <!-- Build-/Flash-Log unten, einklappbar -->
    <div class="log" style={logOpen ? `height:${hLog}px` : ''}>
      {#if logOpen}<div class="grip h" role="separator" aria-orientation="horizontal" onpointerdown={(e) => drag(e, 'log')}></div>{/if}
      <div class="loghead row">
        <button class="flat small" onclick={() => (logOpen = !logOpen)}>{logOpen ? '▾' : '▸'} Log</button>
        {#if dev?.blocks?.logs}
          <button class="small chipbtn live" class:on={logJob === LIVE} onclick={() => ((shownJob = LIVE), (logOpen = true))} title={t('Messages from the device (block logs)')}>
            <span class="ldot" class:on={rt?.online}></span>{t('Device live')}
          </button>
        {/if}
        {#if dev?.blocks?.watch}
          <button class="small chipbtn" class:on={logJob === WATCH} onclick={() => ((shownJob = WATCH), (logOpen = true))} title={t('Live values of the variables marked with SY_WATCH')}>{t('Watch')}</button>
        {/if}
        {#each jobsHere.slice(0, 5) as j (j.id)}
          <button class="small chipbtn" class:on={logJob === j.id} onclick={() => ((shownJob = j.id), (logOpen = true))}>
            {#if j.state === 'running' || j.state === 'queued'}<span class="spin"></span>{/if}{shortJob(j.kind)} {fmtTime(j.createdAt)}{j.state === 'failed' ? ' ✗' : j.state === 'done' ? ' ✓' : ''}
          </button>
        {/each}
        {#if diags.filter((d) => d.severity === 'error').length}<span class="badge err">{t('{n} errors', { n: diags.filter((d) => d.severity === 'error').length })}</span>{/if}
        {#if ownWarn}<span class="badge warn">{t('{n} warnings', { n: ownWarn })}</span>{/if}
        {#if libWarn}<span class="badge" title={t('Warnings from libraries – not from your code; usually harmless')}>{t('{n} notes from libraries', { n: libWarn })}</span>{/if}
      </div>
      {#if logOpen}
        <div class="logbody">
          {#if logJob === LIVE}{#key device}<DevLog {device} />{/key}{:else if logJob === WATCH}{#key device}<DevWatch {device} />{/key}{:else if logJob}<JobLog jobId={logJob} {project} height="100%" />{:else}<div class="muted small" style="padding:8px">{t('No build for this device yet. “Build” (Ctrl+B) starts arduino-cli with the device definition.')}</div>{/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if installOpen && dev}
  <InstallDialog {dev} {fws} beforeBuild={beforeInstall} onjob={(j) => ((shownJob = j), (logOpen = true))} onchanged={loadDevice} onclose={() => (installOpen = false)} />
{/if}

{#if historyOpen}
  <HistoryDialog {project} beforeChange={historyBefore} onrestored={afterRestore} onclose={() => (historyOpen = false)} />
{/if}

{#if modPreview}
  <div class="backdrop">
    <div class="card modal">
      <h2>{t('New module “{name}” – preview', { name: modPreview.name })}</h2>
      <p class="muted small">{t('New: {files}.', { files: modPreview.files.map((f) => f.path).join(', ') })} {t('Change to')} <code>{modPreview.ino.path}</code> {t('(left before, right after):')}</p>
      {#each modPreview.ino.notes as n, i (i)}<div class="notice small">{n}</div>{/each}
      <div class="diff" bind:this={diffEl}></div>
      <div class="row"><span class="grow"></span><button class="flat" onclick={() => (modPreview = null)}>{t('Cancel')}</button><button onclick={applyModule}>{t('Create and add')}</button></div>
    </div>
  </div>
{/if}

<style>
  .ws {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 480px;
  }
  .wsbar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--divider);
    background: var(--card);
    flex-wrap: wrap;
  }
  .title {
    flex: 1 1 200px;
    min-width: 0;
  }
  .mainact {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    margin-left: auto;
  }
  .title h1 {
    margin: 0;
    font-size: 18px;
  }
  .devsel {
    font-size: 16px;
    font-weight: 500;
  }
  .sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .badge.lock {
    background: color-mix(in srgb, var(--warn) 22%, transparent);
    color: var(--warn-text);
  }
  .icon {
    padding: 6px 8px;
  }
  .cols {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-rows: minmax(0, 1fr);
  }
  .narrow .cols {
    display: block;
    position: relative;
  }
  .narrow .cols > div {
    height: 100%;
  }
  .hide {
    display: none !important;
  }
  .files {
    overflow: auto;
    padding: 8px;
    background: var(--card);
  }
  .code {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .crumb {
    padding: 4px 10px;
    color: var(--text2);
    border-bottom: 1px solid var(--divider);
  }
  .editor {
    flex: 1;
    min-height: 0;
  }
  .side {
    background: var(--card);
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  .grip {
    background: var(--divider);
    transition: background 0.15s;
  }
  .grip.v {
    cursor: col-resize;
  }
  .grip:hover {
    background: var(--primary);
  }
  .grip.h {
    height: 4px;
    cursor: row-resize;
  }
  .log {
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--divider);
    background: var(--card);
    flex: none;
  }
  .loghead {
    padding: 3px 8px;
    gap: 6px;
    flex-wrap: nowrap;
    overflow-x: auto;
  }
  .logbody {
    flex: 1;
    min-height: 0;
    padding: 0 8px 8px;
  }
  .logbody :global(.wrap) {
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  .logbody :global(.log) {
    flex: 1;
  }
  .chipbtn {
    flex: none;
    background: var(--hover);
    color: var(--text2);
  }
  .ldot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--off);
    display: inline-block;
  }
  .ldot.on {
    background: var(--brand);
  }
  .chipbtn.on {
    background: color-mix(in srgb, var(--primary) 16%, transparent);
    color: var(--primary);
  }
  .seg {
    flex: none;
    display: flex;
    border-bottom: 1px solid var(--divider);
    background: var(--card);
  }
  .seg button {
    flex: 1;
    background: none;
    color: var(--text2);
    border-radius: 0;
    border-bottom: 2px solid transparent;
    justify-content: center;
  }
  .seg button.on {
    color: var(--primary);
    border-color: var(--primary);
  }
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    display: grid;
    place-items: center;
    z-index: 150;
    padding: 16px;
  }
  .modal {
    width: min(1100px, 100%);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .modal h2 {
    margin: 0;
  }
  .diff {
    height: min(60vh, 520px);
    border: 1px solid var(--divider);
    border-radius: 8px;
    overflow: hidden;
  }
</style>
