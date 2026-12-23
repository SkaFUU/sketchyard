<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { route } from './lib/router.svelte';
  import { live, activeJobs } from './lib/live.svelte';
  import { toasts } from './lib/toast.svelte';
  import { get, put } from './lib/api';
  import Dashboard from './pages/Dashboard.svelte';
  import DeviceNew from './pages/DeviceNew.svelte';
  import Workspace from './pages/Workspace.svelte';
  import Projects from './pages/Projects.svelte';
  import Boards from './pages/Boards.svelte';
  import Libraries from './pages/Libraries.svelte';
  import Jobs from './pages/Jobs.svelte';
  import Settings from './pages/Settings.svelte';
  import Pinout from './pages/Pinout.svelte';
  import Dialog from './components/Dialog.svelte';
  import McpRequests from './components/McpRequests.svelte';
  import { t, lang } from './lib/i18n.svelte';
  import { sourceUrl } from './lib/source';

  const nav = [
    { href: '#/', label: 'Overview', short: 'Overview', icon: 'M4 5h7v6H4zM13 5h7v4h-7zM13 11h7v8h-7zM4 13h7v6H4z', match: (p: string) => p === '/' || p === '/new' },
    { href: '#/projects', label: 'Projects', short: 'Projects', icon: 'M8 7l-4 5 4 5M16 7l4 5-4 5M13.5 5l-3 14', match: (p: string) => p.startsWith('/projects') },
    { href: '#/boards', label: 'Boards', short: 'Boards', icon: 'M7 4h10v16H7zM4 8h3M4 12h3M4 16h3M17 8h3M17 12h3M17 16h3', match: (p: string) => p.startsWith('/boards') },
    { href: '#/libraries', label: 'Libraries', short: 'Libraries', icon: 'M5 4h4v16H5zM10 4h4v16h-4zM15.5 5l3.5 1-3.5 14-3.5-1', match: (p: string) => p.startsWith('/libraries') },
    { href: '#/jobs', label: 'Jobs', short: 'Jobs', icon: 'M5 6h14M5 12h14M5 18h9', match: (p: string) => p.startsWith('/jobs') },
    { href: '#/settings', label: 'Settings', short: 'Settings', icon: 'M12 9a3 3 0 100 6 3 3 0 000-6zM4 12h2M18 12h2M12 4v2M12 18v2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4', match: (p: string) => p.startsWith('/settings') },
  ];
  const running = $derived(activeJobs());
  const p = $derived(route.parts);
  const full = $derived((p[0] === 'device' || p[0] === 'editor') && !!p[1]);

  // In Home Assistant liegt links schon die HA-Seitenleiste → eigene Navigation kompakt (nur Symbole)
  const stored = localStorage.getItem('sketchyard.nav');
  let compact = $state(stored === 'compact');
  let version = $state('');
  onMount(async () => {
    const info = await get<{ ha: boolean; version?: string }>('api/info').catch(() => ({ ha: false, version: '' }));
    version = info.version ?? '';
    if (stored === null) compact = info.ha || innerWidth < 1200;
    // Namen der Status-Entitäten in HA: einmalig die Sprache der App übernehmen (danach über Einstellungen)
    const s = await get<{ deviceLang?: string }>('api/settings').catch(() => null);
    if (s && !s.deviceLang) void put('api/settings', { deviceLang: lang() }).catch(() => undefined);
  });
  function toggle() {
    compact = !compact;
    localStorage.setItem('sketchyard.nav', compact ? 'compact' : 'wide');
  }
</script>

<div class="layout" class:compact>
  <aside>
    <div class="brand">
      <button class="menu" onclick={toggle} title={compact ? t('Expand navigation') : t('Collapse navigation')} aria-label={t('Toggle navigation')}>
        <svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" /></svg>
      </button>
      {#if !compact}<span>Sketchyard</span>{/if}
    </div>
    <nav>
      {#each nav as n (n.href)}
        <a href={n.href} class:active={n.match(route.path)} title={compact ? t(n.label) : undefined}>
          <svg viewBox="0 0 24 24" width="20" height="20"><path d={n.icon} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
          {#if !compact}<span class="lbl">{t(n.label)}</span>{/if}
          <span class="mlbl">{t(n.short)}</span>
          {#if n.href === '#/jobs' && running.length}<span class="count">{running.length}</span>{/if}
        </a>
      {/each}
    </nav>
    <div class="foot small muted">
      {#if !live.connected}<span class="badge err" title={t('Connection to the server lost')}>{compact ? '!' : t('Server disconnected')}</span>{/if}
      {#if !compact}
        {#each running.slice(0, 3) as j (j.id)}
          <a class="run" href="#/jobs/{j.id}">
            <span class="spin"></span>
            <span class="t">{j.title}</span>
            {#if j.progress?.total}<span class="bar"><div style="width:{(100 * j.progress.done) / j.progress.total}%"></div></span>{/if}
          </a>
        {/each}
      {:else if running.length}
        <a class="run" href="#/jobs" title={running.map((j) => j.title).join('\n')}><span class="spin"></span></a>
      {/if}
      {#if !compact && version}<a class="src" href={sourceUrl(version)} target="_blank" rel="noreferrer" title={t('Source code of this version (AGPL-3.0)')}>v{version} · {t('Source code')}</a>{/if}
    </div>
  </aside>

  <main class:full>
    <McpRequests />
    {#if route.path === '/'}
      <Dashboard />
    {:else if route.path === '/new'}
      <DeviceNew />
    {:else if p[0] === 'device' && p[1]}
      {#key p[1]}<Workspace device={p[1]} />{/key}
    {:else if p[0] === 'editor' && p[1]}
      {#key p[1]}<Workspace project={p[1]} />{/key}
    {:else if p[0] === 'projects'}
      <Projects />
    {:else if p[0] === 'boards'}
      <Boards />
    {:else if p[0] === 'libraries'}
      <Libraries />
    {:else if p[0] === 'jobs'}
      <Jobs id={p[1]} />
    {:else if p[0] === 'settings'}
      <Settings />
    {:else if p[0] === 'pinout'}
      {#key route.query}<Pinout query={route.query} />{/key}
    {:else}
      <p>{t('Page not found.')} <a href="#/">{t('To the overview')}</a></p>
    {/if}
  </main>
</div>

<Dialog />

<div class="toasts">
  {#each toasts as t (t.id)}
    <div class="toast" class:err={t.err}>{t.text}</div>
  {/each}
</div>

<style>
  .layout {
    display: grid;
    grid-template-columns: 216px 1fr;
    min-height: 100vh;
  }
  .layout.compact {
    grid-template-columns: 56px 1fr;
  }
  aside {
    background: var(--card);
    border-right: 1px solid var(--divider);
    display: flex;
    flex-direction: column;
    position: sticky;
    top: 0;
    height: 100vh;
    overflow: hidden;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 18px;
    padding: 0 8px;
    height: 52px;
    border-bottom: 1px solid var(--divider);
    white-space: nowrap;
  }
  .menu {
    background: none;
    color: var(--text2);
    padding: 8px;
    border-radius: 50%;
  }
  .menu:hover:not(:disabled) {
    background: var(--hover);
  }
  nav {
    display: flex;
    flex-direction: column;
    padding: 8px;
    gap: 2px;
  }
  nav a {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 9px 10px;
    border-radius: 8px;
    color: var(--text);
    position: relative;
    white-space: nowrap;
  }
  .compact nav {
    padding: 8px 6px;
  }
  .compact nav a {
    justify-content: center;
    padding: 10px 0;
  }
  nav a:hover {
    background: var(--hover);
    text-decoration: none;
  }
  nav a.active {
    color: var(--primary);
    background: color-mix(in srgb, var(--primary) 12%, transparent);
  }
  nav a svg {
    color: var(--text2);
    flex: none;
  }
  nav a.active svg {
    color: var(--primary);
  }
  .count {
    margin-left: auto;
    background: var(--primary);
    color: var(--on-primary);
    border-radius: 10px;
    padding: 0 7px;
    font-size: 11px;
  }
  .mlbl {
    display: none;
  }
  .compact .count {
    position: absolute;
    top: 2px;
    right: 2px;
    padding: 0 5px;
  }
  .foot {
    margin-top: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .compact .foot {
    align-items: center;
    padding: 10px 4px;
  }
  .run {
    display: grid;
    grid-template-columns: 14px 1fr;
    gap: 4px 8px;
    align-items: center;
    color: var(--text2);
  }
  .compact .run {
    display: block;
  }
  .run .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .src {
    color: var(--text2);
    font-size: 11.5px;
  }
  .run .bar {
    grid-column: 2;
  }
  main {
    padding: 20px 24px;
    min-width: 0;
  }
  main.full {
    padding: 0;
    height: 100vh;
    overflow: hidden;
  }
  .toasts {
    position: fixed;
    right: 16px;
    bottom: 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 300;
  }
  .toast {
    background: #323232;
    color: #fff;
    padding: 10px 16px;
    border-radius: 8px;
    max-width: 480px;
    box-shadow: 0 3px 10px rgba(0, 0, 0, 0.3);
    white-space: pre-wrap;
  }
  .toast.err {
    background: var(--err);
  }
  @media (max-width: 760px) {
    .layout,
    .layout.compact {
      grid-template-columns: 1fr;
    }
    aside {
      position: static;
      height: auto;
      flex-direction: row;
      align-items: center;
    }
    .brand {
      border: none;
    }
    .brand {
      display: none;
    }
    /* Handy: Leiste oben, je Ziel Symbol + kurzer Text, ganze Breite */
    nav,
    .compact nav {
      flex-direction: row;
      flex: 1;
      padding: 2px;
      gap: 0;
    }
    nav a,
    .compact nav a {
      flex: 1;
      flex-direction: column;
      gap: 2px;
      padding: 6px 0 4px;
      min-height: 52px;
      justify-content: center;
    }
    .mlbl {
      display: block;
      font-size: 10.5px;
    }
    .count,
    .compact .count {
      position: absolute;
      top: 2px;
      right: 6px;
      margin: 0;
      padding: 0 5px;
    }
    .lbl {
      display: none;
    }
    .foot {
      display: none;
    }
    main {
      padding: 12px;
    }
  }
</style>
