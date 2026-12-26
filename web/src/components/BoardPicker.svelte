<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { get, post, enc, fmtBytes } from '../lib/api';
  import { t } from '../lib/i18n.svelte';
  import { live, onJobFinished } from '../lib/live.svelte';
  import { onMount } from 'svelte';
  import type { BoardValue } from '../lib/types';
  import BoardImage, { type BoardData } from './BoardImage.svelte';

  // simple: Neuling-Weg – Paket/Version und Board-Optionen zugeklappt unter „Erweitert“
  let { value = $bindable(), simple = false }: { value: BoardValue; simple?: boolean } = $props();

  interface CoreGroup {
    id: string;
    name: string;
    maintainer?: string;
    versions: { version: string; boards: number; size: number; ready?: boolean }[];
  }
  interface Board {
    id: string;
    name: string;
    menus: { id: string; label: string; options: { id: string; label: string }[] }[];
  }

  let groups = $state<CoreGroup[]>([]);
  let groupId = $state(value?.core?.split('@')[0] ?? '');
  let version = $state(value?.core?.split('@')[1] ?? '');
  let filter = $state('');
  let boards = $state<Board[] | null>(null);
  let notReady = $state<{ size: number } | null>(null);
  let loadJob = $state<string | null>(null);
  let boardFilter = $state('');
  let boardId = $state(value?.fqbn?.split(':')[2] ?? '');
  let options = $state<Record<string, string>>({ ...(value?.options ?? {}) });
  let knownBad = $state<string | undefined>();
  let err = $state('');

  onMount(() => {
    get<{ cores: CoreGroup[] }>('api/cores')
      .then((r) => {
        groups = r.cores;
        // Vorschlag ohne Version (z. B. aus der Gerätesuche): erprobte bzw. geladene Version vorwählen
        if (groupId && !version) version = preferredVersion(groupId);
      })
      .catch((e) => (err = (e as Error).message));
    return onJobFinished((j) => {
      if (j.id === loadJob) {
        loadJob = null;
        if (j.state === 'failed') err = j.error ?? t('Loading failed');
        else void loadBoards();
      }
    });
  });

  const group = $derived(groups.find((g) => g.id === groupId));
  /** Häufige Pakete (Sketchyard-Bausteine laufen darauf) – als Schnellwahl und oben in der Liste */
  const COMMON = [
    { id: 'rp2040:rp2040', label: 'Pico / RP2040 / RP2350' },
    { id: 'esp32:esp32', label: 'ESP32' },
    { id: 'esp8266:esp8266', label: 'ESP8266' },
    { id: 'arduino:avr', label: 'Arduino AVR (Uno, Nano, Mega)' },
  ];
  const rank = (id: string) => {
    const i = COMMON.findIndex((c) => c.id === id);
    return i < 0 ? COMMON.length : i;
  };
  const shownGroups = $derived(
    groups.filter((g) => !filter || `${g.name} ${g.id} ${g.maintainer ?? ''}`.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => rank(a.id) - rank(b.id)),
  );
  const core = $derived(groupId && version ? `${groupId}@${version}` : '');
  const board = $derived(boards?.find((b) => b.id === boardId));
  const shownBoards = $derived((boards ?? []).filter((b) => !boardFilter || `${b.name} ${b.id}`.toLowerCase().includes(boardFilter.toLowerCase())));
  const job = $derived(live.jobs.find((j) => j.id === loadJob));
  const pct = $derived(job?.progress?.total ? (100 * job.progress.done) / job.progress.total : 0);

  /**
   * Mit diesen Versionen bauen die Beispiele im Test (tools/test/examples-build.ts) – Vorwahl vor „geladen“ vor „neueste“.
   * arduino-pico 5.6.1: 6.3.2 macht den W5500 taub, neuere ungetestet.
   */
  const TESTED: Record<string, string> = { 'esp32:esp32': '3.3.12', 'esp8266:esp8266': '3.1.2', 'rp2040:rp2040': '5.6.1', 'arduino:avr': '1.8.6' };
  function preferredVersion(id: string) {
    const vs = groups.find((g) => g.id === id)?.versions ?? [];
    return (vs.find((v) => v.version === TESTED[id]) ?? vs.find((v) => v.ready) ?? vs[0])?.version ?? '';
  }
  const tested = $derived(TESTED[groupId] === version);
  function pickGroup(id: string) {
    groupId = id;
    version = preferredVersion(id);
    boardId = '';
    options = {};
  }
  /** Häufige Boards je Paket – oben in der Liste (die Paketlisten haben Hunderte Einträge) */
  const POPULAR: Record<string, string[]> = {
    'esp32:esp32': ['esp32', 'esp32s3', 'nologo_esp32c3_super_mini', 'esp32c3','esp32c6', 'heltec_wireless_tracker', 'lilygo_t_display_s3', 'XIAO_ESP32C3', 'XIAO_ESP32S3'],
    'esp8266:esp8266': ['nodemcuv2', 'd1_mini', 'generic'],
    'rp2040:rp2040': ['rpipico', 'rpipicow', 'rpipico2', 'rpipico2w', 'wiznet_5500_evb_pico', 'wiznet_5500_evb_pico2'],
    'arduino:avr': ['uno', 'nano', 'mega'],
  };
  const popular = $derived((POPULAR[groupId] ?? []).map((id) => shownBoards.find((b) => b.id === id)).filter((b): b is Board => !!b));

  async function loadBoards() {
    boards = null;
    notReady = null;
    err = '';
    if (!core) return;
    try {
      const r = await get<{ ready: boolean; size?: number; boards?: Board[]; knownBad?: string }>(`api/cores/${enc(core)}/boards`);
      if (!r.ready) {
        // Erst auf Knopfdruck laden – sonst startet jedes Durchklicken einen großen Download
        notReady = { size: r.size ?? 0 };
        const running = live.jobs.find((j) => j.kind === 'core' && j.title.includes(core) && (j.state === 'running' || j.state === 'queued'));
        if (running) loadJob = running.id;
        return;
      }
      boards = r.boards!;
      knownBad = r.knownBad;
      if (boardId && !boards.some((b) => b.id === boardId)) boardId = '';
    } catch (e) {
      err = (e as Error).message;
    }
  }

  async function startLoad() {
    try {
      loadJob = (await post<{ job: string }>(`api/cores/${enc(core)}/defs`)).job;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  $effect(() => {
    void core;
    void loadBoards();
  });

  /** arduino-pico: „no FS“ ist die erste Option – damit geht danach kein OTA mehr. Erste Option MIT Dateisystem vorwählen. */
  const isPico = $derived(groupId === 'rp2040:rp2040');
  function defaultOption(m: Board['menus'][number]) {
    // arduino-pico legt die OTA-Firmware im Dateisystem ab → FS so groß wie der Sketch-Bereich (halbe-halbe)
    if (isPico && m.id === 'flash') {
      const split = (id: string) => id.split('_').map(Number);
      const total = split(m.options[0].id)[0];
      const fit = m.options.filter((o) => {
        const [t, fs] = split(o.id);
        return t === total && fs > 0 && fs <= t - fs;
      });
      fit.sort((a, b) => split(b.id)[1] - split(a.id)[1]);
      return fit[0]?.id ?? m.options.find((o) => !/_0$/.test(o.id))?.id ?? m.options[0].id;
    }
    return m.options[0].id;
  }
  const noFs = $derived(isPico && /_0$/.test(value?.options?.flash ?? ''));
  /** W5500-Boards: arduino-pico 5.6.1 ist erprobt (6.3.2 macht den W5500 taub, neuere ungetestet). */
  const W5500_CORE = '5.6.1';
  const w5500Warn = $derived(isPico && /5500/.test(boardId) && version !== W5500_CORE);
  const w5500Avail = $derived(!!group?.versions.some((v) => v.version === W5500_CORE));
  /** Dev Module von Chips mit eingebautem USB: „USB CDC On Boot“ steht auf Disabled → bei Boards ohne USB-Chip (SuperMini …) geht Improv/Serial über USB nicht. */
  const NATIVE_USB_DEV = ['esp32c3', 'esp32c6', 'esp32h2', 'esp32s3'];
  const cdcOff = $derived(groupId === 'esp32:esp32' && NATIVE_USB_DEV.includes(boardId) && !!board?.menus.find((m) => m.id === 'CDCOnBoot')?.options.some((o) => o.id === 'cdc') && value?.options?.CDCOnBoot !== 'cdc');
  const superMini = $derived(boardId === 'esp32c3' && !!boards?.some((b) => b.id === 'nologo_esp32c3_super_mini'));

  // Board-Bild / Chip-Pins zum gewählten Board
  let pinout = $state<BoardData | null>(null);
  $effect(() => {
    const c = core;
    const id = boardId;
    pinout = null;
    if (!c || !id || !boards?.some((b) => b.id === id)) return;
    get<{ board: BoardData | null }>(`api/pinout?core=${enc(c)}&fqbn=${enc(`${groupId}:${id}`)}`)
      .then((r) => {
        if (core === c && boardId === id) pinout = r.board;
      })
      .catch(() => {});
  });

  // Optionen auf gültige Werte bringen, Wert nach außen geben
  $effect(() => {
    if (!board) {
      value = { core, fqbn: '', options: {} };
      return;
    }
    const o: Record<string, string> = {};
    for (const m of board.menus) {
      const cur = options[m.id];
      o[m.id] = m.options.some((x) => x.id === cur) ? cur : defaultOption(m);
      if (options[m.id] !== o[m.id]) options[m.id] = o[m.id];
    }
    value = { core, fqbn: `${groupId}:${boardId}`, options: o };
  });
</script>

<div class="picker stack">
  {#if err}<div class="notice err">{err}</div>{/if}
  <div class="row quick">
    <span class="muted small">{t('Common:')}</span>
    {#each COMMON.filter((c) => groups.some((g) => g.id === c.id)) as c (c.id)}
      <button class="small chip" class:on={groupId === c.id} onclick={() => pickGroup(c.id)}>{c.label}</button>
    {/each}
  </div>
  <details class="adv" open={!simple || (!!groupId && rank(groupId) === COMMON.length)}>
  <summary class="small">{t('Board package and version')}{simple ? ` (${t('advanced')})` : ''}{groupId ? ` – ${group?.name ?? groupId} ${version}` : ''}{tested ? ` · ${t('tested')}` : ''}</summary>
  <div class="cols">
    <div>
      <label class="field">{t('Board package (core) – all')}
        <input placeholder={t('Search package …')} bind:value={filter} />
      </label>
      <select size="6" class="list" value={groupId} onchange={(e) => pickGroup((e.target as HTMLSelectElement).value)}>
        {#each shownGroups as g (g.id)}
          <option value={g.id}>{g.name} ({g.id})</option>
        {/each}
      </select>
    </div>
    <div>
      <label class="field">{t('Version (fixed for this device)')}
        <select bind:value={version} disabled={!group}>
          {#each group?.versions ?? [] as v (v.version)}
            <option value={v.version}>{v.version} · {t('{n} boards', { n: v.boards })} · {v.ready ? t('loaded') : fmtBytes(v.size)}{TESTED[groupId] === v.version ? ` · ${t('tested')}` : ''}</option>
          {/each}
        </select>
      </label>
      {#if isPico && version && version !== W5500_CORE}<div class="muted small" style="margin-top:6px">{t('Tested is {v} – use it for boards with W5500 (WIZnet).', { v: W5500_CORE })}</div>{/if}
      {#if TESTED[groupId] && version && !tested}<div class="muted small" style="margin-top:6px">{t('Tested with Sketchyard is {v}.', { v: TESTED[groupId] })}</div>{/if}
    </div>
  </div>
  </details>
  {#if knownBad}<div class="notice small">⚠ {t('Known to be problematic: {v}', { v: knownBad })}</div>{/if}

  {#if core && notReady}
    <div class="notice info small">
      {#if loadJob}
        {t('Loading core {core} ({size}). Keeps running in the background, even if you leave the page.', { core, size: fmtBytes(notReady.size) })}
        <div class="bar" style="margin-top:6px"><div style="width:{pct}%"></div></div>
      {:else}
        <div class="row">
          <span class="grow">{t('For the board list, core {core} is loaded ({size}). It is reused later for compiling; the large compilers only come with the first build – and only those the board needs.', { core, size: fmtBytes(notReady.size) })}</span>
          <button onclick={startLoad}>{t('Load')}</button>
        </div>
      {/if}
    </div>
  {/if}

  {#if boards}
    <div class="cols">
      <div>
        <label class="field">Board
          <input placeholder={t('search …')} bind:value={boardFilter} />
        </label>
        <select size="8" class="list" bind:value={boardId}>
          {#if popular.length}
            <optgroup label={t('Common')}>
              {#each popular as b (b.id)}<option value={b.id}>{b.name}</option>{/each}
            </optgroup>
            <optgroup label={t('All ({n})', { n: shownBoards.length })}>
              {#each shownBoards.filter((b) => !popular.includes(b)) as b (b.id)}<option value={b.id}>{b.name}</option>{/each}
            </optgroup>
          {:else}
            {#each shownBoards as b (b.id)}
              <option value={b.id}>{b.name}</option>
            {/each}
          {/if}
        </select>
      </div>
      <div class="opts">
        {#if board}
          <strong>{board.name}</strong>
          {#if board.menus.length}
            <details class="adv" open={!simple}>
              <summary class="small">{t('Board options ({n})', { n: board.menus.length })}{simple ? ` (${t('advanced')})` : ''} – {t('the defaults fit')}</summary>
              <div class="stack">
                <div class="muted small">FQBN: <code>{groupId}:{boardId}</code></div>
                {#each board.menus as m (m.id)}
                  <label class="field">{m.label}
                    <!-- keine bind:value – sonst übernimmt Svelte die erste Option, bevor die sichere Vorgabe greift -->
                    <select value={value.options[m.id]} onchange={(e) => (options[m.id] = (e.target as HTMLSelectElement).value)}>
                      {#each m.options as o (o.id)}
                        <option value={o.id}>{o.label}</option>
                      {/each}
                    </select>
                  </label>
                {/each}
              </div>
            </details>
          {/if}
        {:else}
          <div class="muted">{t('Choose a board')}</div>
        {/if}
      </div>
    </div>
    {#if pinout}
      <details class="pimg" open={!simple}>
        <summary class="small">{pinout.layouts.length ? t('Board picture') : t('Pins of the chip')}</summary>
        <div class="pwrap">
          <BoardImage board={pinout} pinoutHref="#/pinout?core={enc(core)}&fqbn={enc(`${groupId}:${boardId}`)}" onsuggest={(b) => boards?.some((x) => x.id === b) && (boardId = b)} />
        </div>
      </details>
    {/if}
    {#if w5500Warn}      <div class="notice small row">
        <span class="grow">⚠ {t('For boards with W5500, arduino-pico {v} is tested. 6.3.2 makes the W5500 deaf at times (ping/MQTT gone), newer versions are not tested with it.', { v: W5500_CORE })}</span>
        {#if w5500Avail}<button class="small" onclick={() => (version = W5500_CORE)}>{t('Use {v}', { v: W5500_CORE })}</button>{/if}
      </div>
    {/if}
    {#if cdcOff}
      <div class="notice small row">
        <span class="grow">⚠ {t('Board without USB chip (USB-C goes straight to the ESP, e.g. C3 SuperMini)? Then switch on “USB CDC On Boot” – otherwise “Set up WiFi” over USB and the serial monitor stay silent.')}</span>
        {#if superMini}<button class="small" onclick={() => (boardId = 'nologo_esp32c3_super_mini')}>{t('Choose C3 SuperMini')}</button>{/if}
        <button class="small" onclick={() => (options.CDCOnBoot = 'cdc')}>{t('Switch on')}</button>
      </div>
    {/if}
    {#if noFs}<div class="notice err small">{t('Without a file system (no FS) the device can no longer do OTA after flashing – then only USB works. Sketchyard blocks flashing such firmware.')}</div>{/if}
  {/if}
</div>

<style>
  .cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
  }
  .list {
    width: 100%;
    margin-top: 6px;
  }
  .chip {
    background: transparent;
    color: inherit;
    border: 1px solid var(--divider);
    border-radius: 999px;
    font-weight: 400;
  }
  .chip:hover:not(:disabled) {
    background: var(--hover);
  }
  .chip.on {
    border-color: var(--primary);
    color: var(--primary);
    background: color-mix(in srgb, var(--primary) 10%, transparent);
  }
  .opts {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 340px;
    overflow: auto;
    padding-right: 4px;
  }
  .pwrap {
    max-width: 420px;
  }
  .pwrap :global(.bimg .svg svg) {
    max-height: 300px;
  }
  .pimg summary,
  .adv summary {
    cursor: pointer;
  }
  .adv > summary {
    color: var(--text2);
    padding: 2px 0;
  }
  .adv[open] > summary {
    margin-bottom: 8px;
  }
  @media (max-width: 800px) {
    .cols {
      grid-template-columns: 1fr;
    }
  }
</style>
