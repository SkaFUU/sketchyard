// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// base './' + relative API-Pfade: läuft später auch hinter HA-Ingress (/api/hassio_ingress/<token>/)
export default defineConfig({
  plugins: [svelte()],
  base: './',
  server: {
    proxy: { '/api': 'http://localhost:6062' },
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 8000,
  },
});
