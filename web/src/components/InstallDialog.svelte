<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A15 „Installieren“: bauen und dann übers WLAN (OTA) oder – beim ersten Mal / offline – per USB-Kabel. -->
<script lang="ts">
  import { live } from '../lib/live.svelte';
  import { buildDevice, flashOta, otaAddr, stateAddrText } from '../lib/actions';
  import UsbFlash from './UsbFlash.svelte';
  import LibNews from './LibNews.svelte';
  import { usbSupport } from '../lib/usb/support';
  import type { Detail, Fw } from './DevicePanel.svelte';
  import { t } from '../lib/i18n.svelte';
  import type { SaveProblem, SaveResult } from '../lib/pending';

  let {
    dev,
    fws,
    beforeBuild,
    onjob,
    onchanged,
    onclose,
  }: { dev: Detail; fws: Fw[]; beforeBuild?: () => Promise<SaveResult>; onjob: (id: string) => void; onchanged: () => Promise<void> | void; onclose: () => void } = $props();

  const rt = $derived(live.runtime[dev.name] ?? dev.runtime);
  const st = $derived(live.status[dev.name] ?? dev.status);
  const online = $derived(!!rt?.online || !!st?.online);
  const installed = $derived(!!dev.installed || !!rt?.report?.version || !!rt?.mdnsVersion);
  // Warum USB: zuerst das, was OTA unmöglich macht (sichtbar, nicht nur als Tooltip – B2)
  const otaBlock = $derived(!dev.ota ? t('This board has no OTA – install via USB cable.') : !otaAddr(dev) ? t('No network address yet – the first install goes via USB cable.') : '');
  const autoUsb = $derived(!!otaBlock || !installed || !online);
  let way = $state<'ota' | 'usb'>('ota');
  let wayChosen = false;
  $effect(() => {
    if (!wayChosen) way = autoUsb ? 'usb' : 'ota';
  });
  const why = $derived(otaBlock || (!installed ? t('First time: install via USB cable, after that over WiFi.') : !online ? t('The device is offline – via USB cable, or switch it on and use WiFi.') : ''));

  let rebuild = $state(true);
  // Neue Geräte-Bibliothek: bei fest eingetragener Version nur mit diesem Haken (A2.5)
  let newLib = $state(true);
  // erster Bau: Werkzeuge/Core werden geladen (Boardname fehlt, solange der Core nicht geladen ist)
  // Nur wenn Kern oder Werkzeuge für dieses Board noch fehlen – sonst dauert ein Bau kein 5 min
  const firstBuild = $derived(!dev.toolsReady);
  let step = $state<'start' | 'build' | 'flash' | 'usb' | 'done' | 'fail'>('start');
  let buildJob = $state<string | null>(null);
  let flashJob = $state<string | null>(null);
  let err = $state('');
  const bj = $derived(live.jobs.find((j) => j.id === buildJob));
  const fj = $derived(live.jobs.find((j) => j.id === flashJob));
  let now = $state(Date.now());
  $effect(() => {
    if (step !== 'build' && step !== 'flash') return;
    const iv = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(iv);
  });
  const elapsed = $derived(bj?.startedAt ? Math.max(0, Math.round((now - bj.startedAt) / 1000)) : 0);
  const fmtS = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);

  // USB (ESP/AVR): Port gleich beim Klick wählen (der Browser verlangt dafür einen Klick) – nach dem Bau
  // wird ohne weiteren Klick geschrieben. Pico (UF2) hat einen eigenen Ablauf mit Laufwerk.
  const sup = usbSupport();
  const usbOk = sup.ok;
  // Handy (WebUSB, A21): nur ESP vorab – AVR geht dort nicht, Pico hat seinen eigenen Ablauf
  const portFirst = $derived(way === 'usb' && usbOk && !/^rp2040:/.test(dev.fqbn ?? '') && (sup.mode !== 'webusb' || /^esp(32|8266):/.test(dev.fqbn ?? '')));
  let port = $state.raw<SerialPort | null>(null);

  // Prüfregel verhindert den Bau: Fehler hier im Dialog, Klick führt zum Feld (M1)
  let problem = $state.raw<SaveProblem | null>(null);
  function goProblem() {
    const p = problem;
    if (!p) return;
    onclose();
    p.go();
  }

  async function start() {
    err = '';
    problem = null;
    if (portFirst) {
      try {
        const { choosePort } = await import('../lib/usb/webusb');
        const c = await choosePort(sup.mode);
        if (!c.port) throw new Error(t('This is a Pico in BOOTSEL mode, but “{device}” is not a Pico. Nothing was written.', { device: dev.name }));
        port = c.port;
      } catch (e) {
        if ((e as Error).name !== 'NotFoundError') err = (e as Error).message;
        return; // Dialog abgebrochen – nichts passiert
      }
    }
    if (rebuild || !fws.length) {
      if (beforeBuild) {
        const r = await beforeBuild();
        if (r !== true) {
          problem = r;
          return;
        }
      }
      const j = await buildDevice(dev.name, newLib && !!dev.libUpdate?.pinned);
      if (!j) return;
      buildJob = j;
      onjob(j);
      step = 'build';
    } else await afterBuild();
  }
  // Bau fertig → weiter
  $effect(() => {
    if (step !== 'build' || !bj) return;
    if (bj.state === 'done') void afterBuild();
    else if (bj.state === 'failed') {
      err = bj.error ?? t('Build failed');
      step = 'fail';
    }
  });
  async function afterBuild() {
    await onchanged();
    if (way === 'usb') {
      step = 'usb';
      return;
    }
    const j = await flashOta(dev, undefined, onchanged);
    if (!j) {
      step = 'start';
      return;
    }
    flashJob = j;
    onjob(j);
    step = 'flash';
  }
  $effect(() => {
    if (step !== 'flash' || !fj) return;
    if (fj.state === 'done') step = 'done';
    else if (fj.state === 'failed') {
      err = fj.error ?? t('Flashing failed');
      step = 'fail';
    }
  });
  const running = $derived(step === 'build' || step === 'flash');
</script>

<div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && !running && onclose()}>
  <div class="card modal" role="dialog" aria-modal="true" aria-label={t('Install')}>
    <h2>{t('Install “{name}”', { name: dev.name })}</h2>

    <div class="seg" role="radiogroup">
      <button role="radio" aria-checked={way === 'ota'} class:on={way === 'ota'} disabled={!!otaBlock || step !== 'start'} onclick={() => ((way = 'ota'), (wayChosen = true))}>{t('Over WiFi (OTA)')}</button>
      <button role="radio" aria-checked={way === 'usb'} class:on={way === 'usb'} disabled={step !== 'start'} onclick={() => ((way = 'usb'), (wayChosen = true))}>{t('Via USB cable')}</button>
    </div>
    {#if why && way === 'usb'}<p class="small why">{why}</p>{/if}
    {#if way === 'usb' && !installed && dev.ota && dev.fqbn?.startsWith('esp32:')}<p class="small why">{otaAddr(dev) ? t('If ESPHome is still running on the device, it also works over WiFi: choose “Over WiFi (OTA)”.') : t('If ESPHome is still running on the device, it also works over WiFi: enter its IP as OTA address first.')}</p>{/if}
    {#if way === 'ota' && !dev.host && dev.hostState}<p class="small why">{stateAddrText(dev.hostState)}</p>{/if}

    <ol class="steps small">
      <li class:now={step === 'build'} class:done={step !== 'start' && step !== 'build' && !(step === 'fail' && !flashJob && way === 'ota' && buildJob)}>
        {rebuild || !fws.length ? t('Build firmware') : t('Use the last firmware')}
      </li>
      <li class:now={step === 'flash' || step === 'usb'} class:done={step === 'done'}>{way === 'ota' ? t('Send over WiFi, device restarts') : t('Write via USB cable')}</li>
    </ol>

    {#if step === 'start'}
      {#if fws.length}
        <label class="check small"><input type="checkbox" bind:checked={rebuild} /><span>{t('Build again first (recommended after changes)')}</span></label>
      {/if}
      {#if dev.libUpdate && (rebuild || !fws.length)}
        <div class="notice info small">
          {#if dev.libUpdate.pinned}
            <label class="check"><input type="checkbox" bind:checked={newLib} /><span><strong>{t('Take the new device library')}</strong> · {dev.libUpdate.from} → {dev.libUpdate.to}</span></label>
          {:else}<strong>{t('New device library')}</strong> · {dev.libUpdate.from} → {dev.libUpdate.to}{/if}
          <LibNews u={dev.libUpdate} max={5} />
        </div>
      {/if}
      {#if (rebuild || !fws.length) && firstBuild}
        <div class="notice info small">{t('The first build loads the tools for this board once – about 5 minutes. After that a build takes seconds to a minute.')}</div>
      {/if}
      {#if dev.protected}<p class="muted small">🔒 {t('Protected: you type the device name before flashing.')}</p>{/if}
      {#if problem}
        <button class="problem notice err small" onclick={goProblem}>
          <span>{t('Not installed – first fix this:')} <strong>{problem.text}</strong></span>
          <span class="go">{t('Go to the field')} →</span>
        </button>
      {/if}
      {#if way === 'usb' && sup.phoneHttp}<div class="notice small">{sup.reason}</div>{/if}
      {#if portFirst && sup.mode === 'webusb'}<p class="muted small">{@html t('Plug the board into <strong>this phone</strong> (USB-OTG cable). After “Install” the browser asks for the board – then build and write run by themselves. Keep the screen on.')}</p>
      {:else if portFirst}<p class="muted small">{@html t('Plug the board into <strong>this</strong> computer via USB. After “Install” the browser asks for the port – then build and write run by themselves.')}</p>{/if}
      <div class="row"><span class="grow"></span><button class="flat" onclick={onclose}>{t('Cancel')}</button><button onclick={start}>{t('Install')}</button></div>
    {:else if step === 'build'}
      <div class="small">
        <span class="spin"></span>
        {bj?.state === 'queued' ? t('waiting for another build …') : (bj?.progress?.text ?? t('Building …'))} · {fmtS(elapsed)}{firstBuild ? ` ${t('(first build: about 5 min)')}` : ''}
      </div>
      {#if bj?.progress?.total}<div class="bar"><div style="width:{Math.round((100 * bj.progress.done) / bj.progress.total)}%"></div></div>
      {:else}<div class="bar busy"><div></div></div>{/if}
      <p class="muted small">{t('The log below shows the details. You can close this window – the build continues.')}</p>
      <div class="row"><span class="grow"></span><button class="flat" onclick={onclose}>{t('Close')}</button></div>
    {:else if step === 'flash'}
      <div class="small"><span class="spin"></span> {fj?.progress?.text ?? t('Sending …')}</div>
      {#if fj?.progress?.total}<div class="bar"><div style="width:{Math.round((100 * fj.progress.done) / fj.progress.total)}%"></div></div>{/if}
      <div class="row"><span class="grow"></span><button class="flat" onclick={onclose}>{t('Close')}</button></div>
    {:else if step === 'usb'}
      <UsbFlash device={dev.name} {onjob} ondone={onchanged} presetPort={port} />
      <div class="row"><span class="grow"></span><button class="flat" onclick={onclose}>{t('Close')}</button></div>
    {:else if step === 'done'}
      <div class="notice info small">{t('Installed. The device restarts with the new firmware.')}</div>
      <div class="row"><span class="grow"></span><button onclick={onclose}>OK</button></div>
    {:else}
      <div class="notice err small">{err}</div>
      <div class="row"><span class="grow"></span><button class="flat" onclick={onclose}>{t('Close')}</button><button onclick={() => ((step = 'start'), (buildJob = flashJob = null))}>{t('Try again')}</button></div>
    {/if}
  </div>
</div>

<style>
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
    width: min(560px, 100%);
    max-height: calc(100vh - 32px);
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  h2 {
    margin: 0;
  }
  .seg {
    display: flex;
    border: 1px solid var(--divider);
    border-radius: 8px;
    overflow: hidden;
  }
  .seg button {
    flex: 1;
    background: none;
    color: var(--text2);
    border-radius: 0;
    justify-content: center;
    min-height: 36px;
  }
  .seg button.on {
    background: color-mix(in srgb, var(--primary) 14%, transparent);
    color: var(--primary);
  }
  .why {
    margin: 0;
    color: var(--warn-text);
  }
  .steps {
    margin: 0;
    padding-left: 22px;
    color: var(--text2);
  }
  .steps li.now {
    color: var(--text);
    font-weight: 600;
  }
  .steps li.done {
    text-decoration: line-through;
  }
  .check {
    display: flex;
    gap: 8px;
    align-items: center;
    min-height: 28px;
  }
  .problem {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    text-align: left;
    width: 100%;
    cursor: pointer;
    font-weight: normal;
    color: var(--text);
    border: 0;
    border-left: 4px solid var(--err);
    background: color-mix(in srgb, var(--err) 10%, transparent);
  }
  .problem:hover {
    background: color-mix(in srgb, var(--err) 18%, transparent);
  }
  .problem .go {
    text-decoration: underline;
  }
  .bar.busy div {
    width: 30%;
    animation: slide 1.6s ease-in-out infinite;
  }
  @keyframes slide {
    0% {
      margin-left: 0;
    }
    50% {
      margin-left: 70%;
    }
    100% {
      margin-left: 0;
    }
  }
</style>
