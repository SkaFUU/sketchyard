<script lang="ts">
  import { route } from './lib/router.svelte';
  import { live, activeJobs } from './lib/live.svelte';
  import { toasts } from './lib/toast.svelte';
  import Dashboard from './pages/Dashboard.svelte';
  import DeviceNew from './pages/DeviceNew.svelte';
  import Device from './pages/Device.svelte';
  import Editor from './pages/Editor.svelte';
  import Projects from './pages/Projects.svelte';
  import Boards from './pages/Boards.svelte';
  import Libraries from './pages/Libraries.svelte';
  import Jobs from './pages/Jobs.svelte';
  import Settings from './pages/Settings.svelte';

  const nav = [
    { href: '#/', label: 'Übersicht', icon: 'M4 5h7v6H4zM13 5h7v4h-7zM13 11h7v8h-7zM4 13h7v6H4z', match: (p: string) => p === '/' || p.startsWith('/device') || p === '/new' },
    { href: '#/projects', label: 'Projekte', icon: 'M8 7l-4 5 4 5M16 7l4 5-4 5M13.5 5l-3 14', match: (p: string) => p.startsWith('/projects') || p.startsWith('/editor') },
    { href: '#/boards', label: 'Boards', icon: 'M7 4h10v16H7zM4 8h3M4 12h3M4 16h3M17 8h3M17 12h3M17 16h3', match: (p: string) => p.startsWith('/boards') },
    { href: '#/libraries', label: 'Bibliotheken', icon: 'M5 4h4v16H5zM10 4h4v16h-4zM15.5 5l3.5 1-3.5 14-3.5-1', match: (p: string) => p.startsWith('/libraries') },
    { href: '#/jobs', label: 'Aufgaben', icon: 'M5 6h14M5 12h14M5 18h9', match: (p: string) => p.startsWith('/jobs') },
    { href: '#/settings', label: 'Einstellungen', icon: 'M12 9a3 3 0 100 6 3 3 0 000-6zM4 12h2M18 12h2M12 4v2M12 18v2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4', match: (p: string) => p.startsWith('/settings') },
  ];
  const running = $derived(activeJobs());
  const p = $derived(route.parts);
</script>

<div class="layout">
  <aside>
    <div class="brand">
      <svg viewBox="0 0 24 24" width="26" height="26"><rect x="3" y="5" width="18" height="14" rx="3" fill="var(--primary)" /><path d="M7 10l3 2-3 2M12 15h5" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round" /></svg>
      Sketchyard
    </div>
    <nav>
      {#each nav as n (n.href)}
        <a href={n.href} class:active={n.match(route.path)}>
          <svg viewBox="0 0 24 24" width="20" height="20"><path d={n.icon} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
          {n.label}
          {#if n.label === 'Aufgaben' && running.length}<span class="count">{running.length}</span>{/if}
        </a>
      {/each}
    </nav>
    <div class="foot small muted">
      {#if !live.connected}<span class="badge err">Server getrennt</span>{/if}
      {#each running.slice(0, 3) as j (j.id)}
        <a class="run" href="#/jobs/{j.id}">
          <span class="spin"></span>
          <span class="t">{j.title}</span>
          {#if j.progress?.total}<span class="bar"><div style="width:{(100 * j.progress.done) / j.progress.total}%"></div></span>{/if}
        </a>
      {/each}
    </div>
  </aside>

  <main>
    {#if route.path === '/'}
      <Dashboard />
    {:else if route.path === '/new'}
      <DeviceNew />
    {:else if p[0] === 'device' && p[1]}
      {#key p[1]}<Device name={p[1]} />{/key}
    {:else if p[0] === 'editor' && p[1]}
      {#key p[1]}<Editor project={p[1]} />{/key}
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
    {:else}
      <p>Seite nicht gefunden. <a href="#/">Zur Übersicht</a></p>
    {/if}
  </main>
</div>

<div class="toasts">
  {#each toasts as t (t.id)}
    <div class="toast" class:err={t.err}>{t.text}</div>
  {/each}
</div>

<style>
  .layout {
    display: grid;
    grid-template-columns: 220px 1fr;
    min-height: 100vh;
  }
  aside {
    background: var(--card);
    border-right: 1px solid var(--divider);
    display: flex;
    flex-direction: column;
    position: sticky;
    top: 0;
    height: 100vh;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 19px;
    padding: 16px;
    height: 56px;
    border-bottom: 1px solid var(--divider);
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
    padding: 9px 12px;
    border-radius: 8px;
    color: var(--text);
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
  }
  nav a.active svg {
    color: var(--primary);
  }
  .count {
    margin-left: auto;
    background: var(--primary);
    color: #fff;
    border-radius: 10px;
    padding: 0 7px;
    font-size: 11px;
  }
  .foot {
    margin-top: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .run {
    display: grid;
    grid-template-columns: 14px 1fr;
    gap: 4px 8px;
    align-items: center;
    color: var(--text2);
  }
  .run .t {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .run .bar {
    grid-column: 2;
  }
  main {
    padding: 24px;
    min-width: 0;
  }
  .toasts {
    position: fixed;
    right: 16px;
    bottom: 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 100;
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
    .layout {
      grid-template-columns: 1fr;
    }
    aside {
      position: static;
      height: auto;
    }
    nav {
      flex-direction: row;
      flex-wrap: wrap;
    }
    .foot {
      display: none;
    }
    main {
      padding: 12px;
    }
  }
</style>
