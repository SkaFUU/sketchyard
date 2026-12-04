// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { connect } from './lib/live.svelte';

connect();
export default mount(App, { target: document.getElementById('app')! });
