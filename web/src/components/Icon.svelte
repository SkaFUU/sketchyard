<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Eigene Strich-Icons (0.24), 24er-Raster, Farbe = currentColor. -->
<script module lang="ts">
  const P = {
    open: 'M14 4h6v6 M20 4l-9 9 M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
    check: 'M4 12.5l5 5L20 6.5',
    install: 'M12 3v12 M7 10l5 5 5-5 M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2',
    update: 'M12 20V8 M7 13l5-5 5 5 M5 4h14',
    edit: 'M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4',
    logs: 'M5 5h14 M5 10h14 M5 15h9 M5 20h6',
    watch: 'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
    chip: 'M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4',
    broom: 'M14 3l-4 9 M6 12h8l2 8H4z M8 16v4 M12 16v4',
    restart: 'M20 12a8 8 0 1 1-2.3-5.6 M20 4v5h-5',
    trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v6 M14 11v6',
    plus: 'M12 5v14 M5 12h14',
    lock: 'M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3',
    file: 'M6 3h8l4 4v14H6z M14 3v4h4',
    refresh: 'M4 12a8 8 0 0 1 14-5.3 M18 3v4h-4 M20 12a8 8 0 0 1-14 5.3 M6 21v-4h4',
    import: 'M12 4v10 M8 10l4 4 4-4 M4 20h16',
    all: 'M4 6h16 M4 12h16 M4 18h10 M17 16l2 2 3-4',
    close: 'M6 6l12 12 M18 6L6 18',
    'wifi-off': 'M2.5 8.5a15 15 0 0 1 19 0 M5.5 12a10 10 0 0 1 13 0 M8.8 15.3a5 5 0 0 1 6.4 0 M12 19h.01 M3 3l18 18',
    'plug-off': 'M9 3v5 M15 3v5 M6 8h12v4a6 6 0 0 1-12 0z M12 18v3 M3 3l18 18',
    search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z M15.5 15.5L20 20',
    up: 'M6 15l6-6 6 6',
    down: 'M6 9l6 6 6-6',
  } as const;
  export type IconName = keyof typeof P;
  export const iconPath = (n: IconName) => P[n];
</script>

<script lang="ts">
  let { name, size = 18 }: { name: IconName; size?: number } = $props();
</script>

<svg class="ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={iconPath(name)} /></svg>

<style>
  .ic {
    flex: none;
    vertical-align: middle;
  }
</style>
