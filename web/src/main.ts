// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import Login from './pages/Login.svelte';
import { connect } from './lib/live.svelte';

// Ohne Home Assistant (Docker) hat die App eine eigene Anmeldung: erst prüfen, dann App oder Anmeldung
const target = document.getElementById('app')!;
async function start() {
  const a = await fetch('api/auth')
    .then((r) => r.json())
    .catch(() => ({ on: false }));
  if (a?.on && !a.loggedIn) return mount(Login, { target, props: { setup: !!a.setup } });
  connect();
  return mount(App, { target });
}
export default start();
