<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { untrack } from 'svelte';
  import { get, post, enc, fmtBytes, fwDate } from '../lib/api';
  import { confirmProtected, confirmBox } from '../lib/dialog.svelte';
  import { usbSupport, openTopLevel, chromeIntent, topUrl } from '../lib/usb/support';
  import type { Plan } from '../lib/usb/types';
  import { t } from '../lib/i18n.svelte';

  // Flashen per USB im Browser: das Board steckt am Rechner mit diesem Browser (nicht am Server).
  // presetPort: im „Installieren“-Dialog schon vor dem Bau gewählt → sofort schreiben, ohne zweiten Klick (A15)
  let { device, fwId, onjob, ondone, presetPort = null }: { device: string; fwId?: string; onjob?: (id: string) => void; ondone?: () => void; presetPort?: SerialPort | null } = $props();

  // web-serial-polyfill meldet Fehler als String, nicht als Error → sonst „undefined“ im Log
  const errText = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : String(e));
  const sup = usbSupport();
  const phone = sup.mode === 'webusb'; // A21: WebUSB (Handy) – Pico ohne Laufwerk, per PICOBOOT
  let plan = $state<Plan | null>(null);
  let err = $state('');
  let status = $state('');
  let pct = $state<number | null>(null);
  let busy = $state(false);
  let waitDrive = $state(false); // Pico: Laufwerk erscheint, Anwender wählt es im Speichern-Dialog
  let picoStep = $state(0); // 1 Schnittstelle, 2 Laufwerk erscheint, 3 Laufwerk wählen, 4 Neustart, 5 fertig
  let family: string | undefined;
  let uf2: Uint8Array | null = null;
  const PICO_STEPS = $derived(
    phone
      ? [t('Choose the board'), t('Board starts in BOOTSEL mode'), t('Write and verify'), t('Board restarts')]
      : [t('Choose the port'), t('Board starts as a drive'), t('Choose drive RP2350/RPI-RP2'), t('Board restarts')],
  );
  let waitBoot = $state(false); // Handy: BOOTSEL-Pico nicht von selbst gefunden → Anwender wählt ihn
  // ESP nach dem Neustart nicht eindeutig wiedergefunden → Anwender wählt (A21 M1); doubt = mehrere Kandidaten
  let waitChoose = $state<{ doubt: boolean; boot?: boolean } | null>(null); // boot: Leonardo-Bootloader wählen
  let chosen: ((p: SerialPort | undefined) => void) | null = null;
  // Wer war beim ersten Verbinden in diesem Dialog dran? Nur im Speicher, MAC nie angezeigt/geloggt
  let espId: import('../lib/usb/esp').EspId | undefined;
  let picoChip: import('../lib/usb/picoboot').PicoChip | undefined;
  let releaseAwake: (() => void) | null = null;
  let jobId: string | null = null;
  let lines: string[] = [];
  let lastSend = 0;
  let result = $state<'ok' | 'fail' | null>(null);
  let usedPort: SerialPort | null = null;

  // ---------- WLAN einrichten (Improv-Serial) nach dem Flashen ----------
  type Improv = import('../lib/usb/improv').ImprovClient;
  let wifi = $state<{ step: 'idle' | 'ask' | 'form' | 'connect' | 'done'; msg: string; err: string; nets: { ssid: string; rssi: number; secured: boolean }[]; ssid: string; other: string; pw: string }>({
    step: 'idle',
    msg: '',
    err: '',
    nets: [],
    ssid: '',
    other: '',
    pw: '',
  });
  let improv: Improv | null = null;
  const sigPct = (rssi: number) => Math.max(0, Math.min(100, 2 * (rssi + 100)));

  async function wifiClose() {
    const c = improv;
    improv = null;
    await c?.close().catch(() => undefined);
  }
  $effect(() => () => void wifiClose());

  async function wifiStart() {
    wifi.err = '';
    wifi.msg = '';
    let port = usedPort;
    if (!port || (plan?.kind === 'uf2' && !phone)) {
      // Pico meldet sich nach dem Flashen neu an → Schnittstelle neu wählen (Handy: schon wiedergefunden)
      try {
        const { choosePort } = await import('../lib/usb/webusb');
        port = (await choosePort(sup.mode)).port;
        if (!port) throw new Error(t('The Pico is still in BOOTSEL mode – the firmware did not start.'));
      } catch (e) {
        if ((e as Error).name !== 'NotFoundError') wifi.err = (e as Error).message;
        return;
      }
    }
    wifi.step = 'ask';
    wifi.msg = t('Asking the device via USB …');
    try {
      await wifiClose();
      const { ImprovClient } = await import('../lib/usb/improv');
      improv = new ImprovClient(port);
      await improv.open();
      const st = await improv.state(10000);
      if (!st) throw new Error(t('The device does not answer via USB. It only listens in the first 30 s after start, in safe mode or without WiFi: press the reset button on the board and right away “Set up WiFi” again.'));
      wifi.msg = st === 'provisioned' ? t('The device is already on WiFi. You can enter another one.') : t('Searching networks …');
      wifi.nets = await improv.scan();
      wifi.ssid = wifi.nets[0]?.ssid ?? '';
      wifi.step = 'form';
      if (st !== 'provisioned') wifi.msg = '';
    } catch (e) {
      wifi.step = 'idle';
      wifi.err = friendly(e as Error);
      await wifiClose();
    }
  }

  async function wifiConnect() {
    if (!improv) return;
    const ssid = wifi.ssid || wifi.other.trim();
    wifi.err = '';
    wifi.step = 'connect';
    wifi.msg = t('Connecting to “{ssid}” …', { ssid });
    const pw = wifi.pw;
    wifi.pw = ''; // nicht länger als nötig im Formular halten
    try {
      await improv.provision(ssid, pw);
      // WLAN steht – gleich danach meldet das Gerät seriell, ob der MQTT-Broker es annimmt
      wifi.msg = t('Connected to “{ssid}”. Checking the connection to the MQTT broker …', { ssid });
      const mq = await improv.mqttResult().catch(() => null);
      wifi.step = 'done';
      wifi.msg = t('Connected to “{ssid}”. The device will show up in the app shortly. Stored on the device – takes precedence over the WiFi from the definition.', { ssid });
      if (mq && 'rc' in mq)
        wifi.err =
          mq.rc === 4 || mq.rc === 5
            ? t('WiFi works, but the MQTT broker {broker} refuses the device (rc {rc}: user or password wrong or missing). Enter user and password under Settings → Default credentials, then build and flash again.', { broker: mq.broker, rc: mq.rc })
            : t('WiFi works, but the MQTT broker {broker} refuses the device (rc {rc}).', { broker: mq.broker, rc: mq.rc });
      else if (mq && 'unreachable' in mq) wifi.err = t('WiFi works, but the MQTT broker {broker} is not reachable. Check the address under Settings → Default credentials.', { broker: mq.unreachable });
      await wifiClose();
    } catch (e) {
      wifi.step = 'form';
      wifi.msg = '';
      wifi.err = friendly(e as Error);
    }
  }

  $effect(() => {
    void fwId;
    plan = null;
    err = '';
    get<Plan>(`api/devices/${enc(device)}/webflash${fwId ? `?firmware=${enc(fwId)}` : ''}`)
      .then((p) => (plan = p))
      .catch((e) => (err = (e as Error).message));
  });

  // vorgewählter Port: einmal von selbst starten, sobald der Plan da ist
  let autoDone = false;
  $effect(() => {
    if (autoDone || !plan || !presetPort || plan.kind === 'uf2' || !sup.ok) return;
    autoDone = true;
    untrack(() => void start());
  });

  function log(l: string) {
    lines.push(l);
    void flush();
  }
  async function flush(force = false, done?: { ok: boolean; error?: string }) {
    if (!jobId) return;
    if (!force && !done && Date.now() - lastSend < 400) return;
    lastSend = Date.now();
    const send = lines.splice(0);
    await post(`api/jobs/${jobId}/webflash`, { log: send, progress: pct !== null ? { done: pct, total: 100, text: status } : undefined, done }).catch(() => undefined);
  }
  const cb = {
    log,
    status: (s: string) => {
      status = s;
      log(s);
    },
    progress: (d: number, total: number) => {
      pct = Math.min(100, Math.round((100 * d) / total));
      void flush();
    },
  };

  async function fetchFiles(p: Plan) {
    const out: Record<string, Uint8Array> = {};
    for (const f of p.files) {
      const r = await fetch(`api/devices/${enc(device)}/firmware/${p.firmware.id}/${f.file}`);
      if (!r.ok) throw new Error(t('File {file} could not be loaded ({status})', { file: f.file, status: r.status }));
      out[f.file] = new Uint8Array(await r.arrayBuffer());
    }
    return out;
  }

  // Lebenszeichen an die Aufgabe (der Server bricht nach 2 min ohne Meldung ab), und beim
  // Verlassen der Seite/des Reiters sofort „abgebrochen“ melden – sonst bleibt das Gerät belegt.
  let active = false;
  $effect(() => {
    let gone = false;
    const timer = setInterval(() => {
      if (active) void flush(true);
      else if (gone) clearInterval(timer);
    }, 20_000);
    const leave = () => {
      // N2: Bildschirmsperre freigeben – sonst holt keepAwake sie beim Zurückkehren wieder
      releaseAwake?.();
      releaseAwake = null;
      if (!active || !jobId) return;
      active = false;
      const body = JSON.stringify({ log: lines.splice(0), done: { ok: false, error: t('cancelled – page left') } });
      navigator.sendBeacon(`api/jobs/${jobId}/webflash`, new Blob([body], { type: 'application/json' }));
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      gone = true;
      // Reiter/Gerät gewechselt: Schreibt der Browser gerade, läuft das weiter (und meldet sich
      // selbst fertig). Wartet nur noch auf den Anwender (Pico-Laufwerk) → abbrechen.
      if (!busy || waitDrive || waitBoot || waitChoose) {
        clearInterval(timer);
        chosen?.(undefined); // wartender ESP-Neuversuch: ohne Board abbrechen
        chosen = null;
        leave();
      }
    };
  });

  async function finish(ok: boolean, error?: string) {
    releaseAwake?.();
    releaseAwake = null;
    waitBoot = false;
    active = false;
    result = ok ? 'ok' : 'fail';
    status = ok ? t('Done – the board starts with the new firmware.') : '';
    if (error) err = error;
    await flush(true, { ok, error });
    busy = false;
    ondone?.();
  }

  async function start(alreadyBootsel = false) {
    if (!plan) return;
    err = '';
    result = null;
    pct = null;
    // 1. Bestätigen (geschützt: Namen eintippen) – vor dem Port-Dialog
    let confirm: string | undefined;
    if (plan.protected) {
      const n = await confirmProtected(device, t('Flash via USB'));
      if (n === null) return;
      confirm = n;
    }
    if (plan.warnings.length && !(await confirmBox(t('Note before flashing'), plan.warnings.join('\n\n'), t('Flash anyway'), true))) return;
    // 2. Schnittstelle wählen (Browser-Dialog) – Pico im BOOTSEL-Modus braucht keine
    let port: SerialPort | null = null;
    let boot: USBDevice | null = null; // Handy: Pico schon im BOOTSEL gewählt
    picoStep = 0;
    if (presetPort && plan.kind !== 'uf2' && !usedPort) port = presetPort;
    else if (!(plan.kind === 'uf2' && alreadyBootsel && !phone)) {
      if (plan.kind === 'uf2') picoStep = 1;
      try {
        const { choosePort } = await import('../lib/usb/webusb');
        ({ port, boot } = await choosePort(sup.mode));
        if (boot && plan.kind !== 'uf2') throw new Error(t('This is a Pico in BOOTSEL mode, but “{device}” is not a Pico. Nothing was written.', { device }));
      } catch (e) {
        picoStep = 0;
        if ((e as Error).name === 'NotFoundError') return; // Dialog abgebrochen – nichts passiert
        err = (e as Error).name === 'SecurityError' ? t('USB is blocked here – open Sketchyard in its own tab.') : (e as Error).message;
        return;
      }
    }
    busy = true;
    usedPort = port;
    wifi.step = 'idle';
    if (phone) {
      const { keepAwake } = await import('../lib/usb/webusb');
      releaseAwake = await keepAwake(); // Bildschirm an – sonst bricht Android die USB-Verbindung ab
    }
    try {
      // 3. Aufgabe am Server (prüft Schutz und Firmware), Dateien holen
      const s = await post<{ job: string; plan: Plan }>(`api/devices/${enc(device)}/webflash`, { firmware: plan.firmware.id, confirm });
      jobId = s.job;
      active = true;
      onjob?.(s.job);
      const files = await fetchFiles(s.plan);
      log(t('Files loaded: {list}', { list: s.plan.files.map((f) => `${f.file} (${fmtBytes(f.size)})`).join(', ') }));
      if (s.plan.kind === 'esp32' || s.plan.kind === 'esp8266') {
        const { flashEsp } = await import('../lib/usb/esp');
        usedPort = await flashEsp(port!, s.plan, files, cb, {
          known: espId,
          onIdentity: (id) => (espId = id),
          choose: (doubt) =>
            new Promise<SerialPort | undefined>((res) => {
              status = '';
              waitChoose = { doubt };
              chosen = (p) => {
                waitChoose = null;
                res(p);
              };
            }),
        });
        await finish(true);
      } else if (s.plan.kind === 'avr' && s.plan.protocol === 'avr109') {
        // Leonardo/Micro: 1200-Baud-Reset → Bootloader meldet sich als neues Gerät (nur ~8 s)
        const { flashAvr109 } = await import('../lib/usb/avr');
        const bl = await bootPort(port!);
        await flashAvr109(bl, s.plan, files, cb);
        await finish(true);
      } else if (s.plan.kind === 'sam') {
        // Arduino Due: 1200-Baud-Reset löscht den Chip und startet SAM-BA im ROM.
        // Programming Port: SAM-BA antwortet über denselben Port (16U2). Native-Port: neues Gerät (03eb:6124).
        const { flashSam } = await import('../lib/usb/sam');
        const { touch1200 } = await import('../lib/usb/pico');
        let sp = port!;
        if (s.plan.native) sp = await bootPort(port!);
        else {
          cb.status(t('Board is erased and starts SAM-BA (1200 baud reset) …'));
          await touch1200(sp).catch(() => {});
          await new Promise((r) => setTimeout(r, 1000));
        }
        await flashSam(sp, s.plan, files, cb);
        await finish(true);
      } else if (s.plan.kind === 'avr') {
        const { flashAvr } = await import('../lib/usb/avr');
        await flashAvr(port!, s.plan, files, cb);
        await finish(true);
      } else {
        const { touch1200, uf2Family } = await import('../lib/usb/pico');
        uf2 = files[s.plan.files[0].file];
        family = uf2Family(uf2);
        log(t('UF2 for {family}', { family: family ?? '?' }));
        if (phone) {
          await picoPhone(port, boot);
          return;
        }
        if (port) {
          picoStep = 2;
          cb.status(t('Board starts as a drive (1200 baud reset) …'));
          await touch1200(port);
          await new Promise((r) => setTimeout(r, 2500)); // Laufwerk braucht einen Moment
        }
        picoStep = 3;
        status = '';
        waitDrive = true;
      }
    } catch (e) {
      log(t('ERROR: {msg}', { msg: errText(e) }));
      await finish(false, friendly(e as Error));
    }
  }

  /**
   * 1200-Baud-Reset → Bootloader meldet sich als neues USB-Gerät (Leonardo/Micro, Due nativ). Der Knopf
   * „Board wählen“ erscheint sofort (beim ersten Mal fehlt die Erlaubnis), parallel sucht der Browser selbst.
   */
  async function bootPort(port: SerialPort): Promise<SerialPort> {
    const { touch1200 } = await import('../lib/usb/pico');
    const { snapshot, waitAvrBoot } = await import('../lib/usb/webusb');
    cb.status(t('Board restarts into the bootloader (1200 baud reset) …'));
    const before = await snapshot(port);
    await touch1200(port);
    const bl = await new Promise<SerialPort | undefined>((res) => {
      let done = false;
      const end = (p: SerialPort | undefined) => {
        if (done) return;
        done = true;
        waitChoose = null;
        chosen = null;
        res(p);
      };
      status = '';
      waitChoose = { doubt: false, boot: true };
      chosen = end;
      waitAvrBoot(port, before, 8000, undefined, plan?.kind).then((p) => p && end(p), () => {});
    });
    if (!bl) throw new Error(t('cancelled'));
    usedPort = null;
    return bl;
  }

  /**
   * Handy (A21): laufender Pico → 1200-Baud-Reset → BOOTSEL-Gerät wiederfinden → PICOBOOT schreiben,
   * zurücklesen, neu starten. Findet der Browser das BOOTSEL-Gerät nicht von selbst (beim ersten Mal
   * fehlt die Erlaubnis dafür), wählt der Anwender es mit einem Klick (pickBoot).
   */
  async function picoPhone(port: SerialPort | null, boot: USBDevice | null) {
    const { touch1200 } = await import('../lib/usb/pico');
    const { waitBootsel, snapshot } = await import('../lib/usb/webusb');
    if (!boot && port) {
      picoStep = 2;
      cb.status(t('Board restarts in BOOTSEL mode (1200 baud reset) …'));
      const before = await snapshot(null); // schon vorhandene BOOTSEL-Geräte zählen nicht
      await touch1200(port); // ein „transfer error“ dabei heißt: Board startet schon neu = Erfolg
      boot = (await waitBootsel(before)) ?? null; // nur genau ein neues BOOTSEL-Gerät, sonst wählt der Anwender
    }
    if (!boot) {
      status = '';
      waitBoot = true; // Knopf „Board wählen“ – Browser verlangt dafür einen Klick
      return;
    }
    await picoWrite(boot);
  }

  async function pickBoot() {
    try {
      const { pickUsb, usbKind } = await import('../lib/usb/webusb');
      const dev = await pickUsb();
      if (usbKind(dev).kind !== 'bootsel') {
        err = t('That is not a Pico in BOOTSEL mode. Choose “RP2 Boot” or “RP2350 Boot” – or hold BOOTSEL while plugging in.');
        return;
      }
      err = '';
      waitBoot = false;
      await picoWrite(dev);
    } catch (e) {
      if ((e as Error).name === 'NotFoundError') return; // abgebrochen – Knopf bleibt
      waitBoot = false;
      log(t('ERROR: {msg}', { msg: errText(e) }));
      await finish(false, friendly(e as Error));
    }
  }

  /** ESP-Neuversuch: Board nicht eindeutig wiedergefunden → Anwender wählt es (Klick nötig). */
  async function chooseBoard() {
    try {
      const { pickAgain } = await import('../lib/usb/webusb');
      const p = await pickAgain(sup.mode);
      if (waitChoose?.boot) {
        // Leonardo: nur der Bootloader (neue PID) taugt – das laufende Programm wäre der falsche Port
        const { bootPortFor, usbDeviceOf } = await import('../lib/usb/webusb');
        const d = usbDeviceOf(p);
        const i = d ? { usbVendorId: d.vendorId, usbProductId: d.productId } : p.getInfo();
        if (!bootPortFor(plan?.kind)(i.usbVendorId, i.usbProductId)) {
          // 8 s vorbei – das laufende Programm gleich nochmal in den Bootloader schicken
          const { touch1200 } = await import('../lib/usb/pico');
          await touch1200(p).catch(() => {});
          err = t('That was the running program – the board now restarts into the bootloader again. Tap “Choose the board” again right away.');
          return;
        }
      }
      err = '';
      const c = chosen;
      chosen = null;
      c?.(p);
    } catch (e) {
      if ((e as Error).name === 'NotFoundError') return; // abgebrochen – Knopf bleibt
      err = errText(e);
    }
  }
  function cancelChoose() {
    const c = chosen;
    chosen = null;
    c?.(undefined);
  }

  async function picoWrite(boot: USBDevice) {
    try {
      const { flashPicoboot, bootselChip } = await import('../lib/usb/picoboot');
      const { waitPicoBack, wrapUsb, snapshot } = await import('../lib/usb/webusb');
      picoStep = 3;
      const before = await snapshot(null); // andere laufende Picos zählen danach nicht als „zurück“
      const expect = picoChip;
      picoChip ??= bootselChip(boot); // erstes Verbinden in diesem Dialog
      await flashPicoboot(boot, uf2!, cb, { expect });
      picoStep = 4;
      cb.status(t('Board starts with the new firmware …'));
      const back = await waitPicoBack(before);
      log(back ? t('Board is back (serial port)') : t('Board does not show up as a serial port – normal if the firmware runs without USB serial'));
      if (back) usedPort = await wrapUsb(back).catch(() => null);
      picoStep = 5;
      await finish(true);
    } catch (e) {
      log(t('ERROR: {msg}', { msg: errText(e) }));
      await finish(false, friendly(e as Error));
    }
  }

  /** Pico: zweiter Klick (Browser verlangt eine Anwender-Aktion für den Speichern-Dialog). */
  async function saveToDrive(forceDialog = false) {
    if (!uf2) return;
    try {
      const { writeUf2, waitPortBack } = await import('../lib/usb/pico');
      cb.status(t('Writing to the drive …'));
      const how = await writeUf2(uf2, family, forceDialog);
      log(t('Written ({how}) – the board takes the firmware and restarts', { how }));
      waitDrive = false;
      picoStep = 4;
      cb.status(t('Board starts with the new firmware …'));
      const back = await waitPortBack();
      log(back ? t('Board is back (serial port)') : t('Board does not show up as a serial port – normal if the firmware runs without USB serial; otherwise check the drive'));
      picoStep = 5;
      await finish(true);
      if (!back) err = t('Written, but not confirmed: the board did not come back as a serial port.');
    } catch (e) {
      if ((e as Error).name === 'AbortError') return; // Dialog abgebrochen – erneut möglich
      waitDrive = false;
      log(t('ERROR: {msg}', { msg: errText(e) }));
      await finish(false, friendly(e as Error));
    }
  }

  function friendly(e: unknown) {
    const m = errText(e);
    if (/NetworkError|device has been lost|disconnected|getrennt|The device has been lost/i.test(m)) return t('Connection to the board lost (cable unplugged?). Plug the board in again and flash again.');
    if (/Failed to open serial port|already open/i.test(m)) return t('Port busy – is it open in another program (Arduino IDE, serial monitor)?');
    return m;
  }
</script>

<div class="usb stack">
  {#if !sup.ok}
    <div class="notice small">{sup.reason}</div>
    {#if sup.newTab}<button class="small" onclick={openTopLevel}>{t('Open Sketchyard in a new tab')}</button>{/if}
    {#if sup.chrome}
      {@const intent = chromeIntent(topUrl())}
      {#if intent}<a class="btn small" href={intent} target="_top">{t('Open in Chrome')}</a>
      {:else}<p class="muted small">{t('For this you need the HTTPS address of Home Assistant (e.g. Nabu Casa or https://…ts.net) – over http:// Chrome cannot use USB either.')}</p>{/if}
    {/if}
    <p class="muted small">{t('Way out: download the firmware below and flash it with the Arduino IDE, esptool or by dragging it onto the Pico drive.')}</p>
  {:else if err && !plan}
    <div class="notice err small">{err}</div>
  {:else if plan}
    <p class="muted small">
      {@html phone ? t('Plug the board into <strong>this phone</strong> (USB-OTG cable or adapter). Keep the screen on while flashing.') : t('Plug the board into <strong>this</strong> computer via USB.')} Firmware {fwDate(plan.firmware.id)}{plan.firmware.version ? ` (v${plan.firmware.version})` : ''} ·
      {plan.kind === 'uf2' ? 'Pico' : plan.kind === 'avr' ? t('AVR bootloader ({p}, {baud} baud)', { p: plan.protocol ?? '', baud: plan.baud ?? '' }) : plan.kind === 'sam' ? (plan.native ? t('SAM-BA (Due, native USB port)') : t('SAM-BA (Due, programming port)')) : t('ESP: esptool in the browser')}{plan.kind === 'esp32' ? ' · ' + t('settings on the device (NVS) are kept') : ''}
    </p>
    {#if plan.note && !busy && result === null}<div class="notice info small">{plan.note}</div>{/if}
    {#if !busy && !waitDrive}
      {#if plan.kind === 'uf2' && phone}
        <ol class="howto small">
          <li>{@html t('<strong>Start flashing</strong> and pick the board in the browser window.')}</li>
          <li>{@html t('The board restarts in BOOTSEL mode. Only the first time the browser asks for it again: choose <strong>RP2 Boot</strong> or <strong>RP2350 Boot</strong>.')}</li>
          <li>{t('Sketchyard writes the firmware, reads it back to check, and restarts the board.')}</li>
        </ol>
      {:else if plan.kind === 'uf2'}
        <ol class="howto small">
          <li>{@html t('<strong>Start flashing</strong> and pick the board’s port in the browser window (e.g. “USB Serial Device (COM12)”).')}</li>
          <li>{@html t('The board briefly shows up as a <strong>drive</strong> (like a USB stick) – Sketchyard writes the firmware onto it. Only the first time the browser asks for the drive: choose <strong>RP2350</strong> or <strong>RPI-RP2</strong>.')}</li>
          <li>{t('The board restarts – done as soon as it is back.')}</li>
        </ol>
      {/if}
      <div class="row">
        <button class="small" onclick={() => start()}>{plan.protected ? '🔒 ' : ''}{plan.kind === 'uf2' ? t('Start flashing') : t('Choose port and flash')}</button>
        {#if plan.kind === 'uf2' && !phone}<button class="flat small" onclick={() => start(true)} title={t('Board plugged in with BOOTSEL held – the drive is already there')}>{t('Board is already a drive (BOOTSEL)')}</button>{/if}
      </div>
      {#if plan.kind === 'uf2' && phone}<p class="muted small">{t('New board or another program on it (no arduino-pico)? Hold BOOTSEL, plug in USB, then “Start flashing” and choose “RP2 Boot” / “RP2350 Boot”.')}</p>
      {:else if plan.kind === 'uf2'}<p class="muted small">{t('New board or another program on it (no arduino-pico)? Hold BOOTSEL, plug in USB – it shows up as a drive – then “Board is already a drive”.')}</p>{/if}
    {/if}
    {#if plan.kind === 'uf2' && picoStep}
      <ol class="steps small">
        {#each PICO_STEPS as s, i (s)}
          <li class:done={picoStep > i + 1} class:now={picoStep === i + 1}>{s}</li>
        {/each}
      </ol>
    {/if}
    {#if status}<div class="small">{status}</div>{/if}
    {#if pct !== null && busy}<div class="bar"><div style="width:{pct}%"></div></div>{/if}
    {#if waitDrive}
      <div class="notice info small">{@html t('A drive <strong>RP2350</strong> (Pico 2) or <strong>RPI-RP2</strong> (Pico) now appears in the file manager. Click the button and pick <strong>this drive</strong> in the dialog (on the left under “This PC”). The browser asks once whether Sketchyard may write to it – allow it. Next time it remembers the drive.')}</div>
      <div class="row">
        <button class="small" onclick={() => saveToDrive()}>{t('Write to the drive')}</button>
        <button class="flat small" onclick={() => saveToDrive(true)} title={t('If the remembered drive is wrong or the folder dialog does not offer the drive')}>{t('other drive / save dialog')}</button>
        <button class="flat small" onclick={() => ((waitDrive = false), (picoStep = 0), finish(false, t('cancelled')))}>{t('Cancel')}</button>
      </div>
    {/if}
    {#if waitBoot}
      <div class="notice info small">{@html t('The board is now in BOOTSEL mode. Sketchyard takes it by itself only if it is clearly the only one (the first time the browser also needs your permission): tap the button and choose <strong>RP2 Boot</strong> or <strong>RP2350 Boot</strong> of this board.')}</div>
      <div class="row">
        <button class="small" onclick={pickBoot}>{t('Choose the board')}</button>
        <button class="flat small" onclick={() => ((picoStep = 0), finish(false, t('cancelled')))}>{t('Cancel')}</button>
      </div>
    {/if}
    {#if waitChoose}
      <div class="notice info small">
        {@html waitChoose.boot
          ? t('The board is now in the bootloader – but only for 8 seconds. Tap the button right away and choose <strong>the board for “{device}”</strong> again (it shows up as a new device).', { device })
          : waitChoose.doubt
          ? t('The board restarted, but more than one plugged-in board could be the right one. Sketchyard does not guess: tap the button and choose <strong>the board for “{device}”</strong>.', { device })
          : t('The board restarted and did not come back by itself. Tap the button and choose <strong>the board for “{device}”</strong>.', { device })}
      </div>
      {#if err}<div class="notice err small">{err}</div>{/if}
      <div class="row">
        <button class="small" onclick={chooseBoard}>{t('Choose the board')}</button>
        <button class="flat small" onclick={cancelChoose}>{t('Cancel')}</button>
      </div>
    {/if}
    {#if result === 'ok'}<div class="notice {err ? '' : 'info'} small">{err || t('Flash successful.')}</div>{/if}
    {#if err && result === 'fail'}<div class="notice err small">{err}</div>{/if}
    {#if plan.improv && (result === 'ok' || wifi.step !== 'idle')}
      <div class="wifi stack">
        {#if wifi.step === 'idle'}
          <div class="row">
            <button class="small" onclick={wifiStart}>{t('Set up WiFi')}</button>
            <span class="muted small">{t('right after flashing via the USB cable – without recompiling')}</span>
          </div>
        {/if}
        {#if wifi.msg}<div class="small">{wifi.msg}</div>{/if}
        {#if wifi.step === 'form' || wifi.step === 'connect'}
          <label class="field small">{t('WiFi')}
            <select bind:value={wifi.ssid} disabled={wifi.step === 'connect'}>
              {#each wifi.nets as n (n.ssid)}<option value={n.ssid}>{n.ssid} – {sigPct(n.rssi)} %{n.secured ? '' : ` (${t('open')})`}</option>{/each}
              <option value="">{t('other network …')}</option>
            </select>
          </label>
          {#if !wifi.ssid}<label class="field small">{t('WiFi name')}<input type="text" maxlength="32" bind:value={wifi.other} autocomplete="off" /></label>{/if}
          <label class="field small">{t('Password')}<input type="password" maxlength="63" bind:value={wifi.pw} autocomplete="new-password" disabled={wifi.step === 'connect'} /></label>
          <div class="row">
            <button class="small" onclick={wifiConnect} disabled={wifi.step === 'connect' || !(wifi.ssid || wifi.other.trim())}>{#if wifi.step === 'connect'}<span class="spin"></span>{/if}{t('Connect')}</button>
            <button class="flat small" onclick={() => ((wifi.step = 'idle'), (wifi.msg = ''), wifiClose())} disabled={wifi.step === 'connect'}>{t('Cancel')}</button>
          </div>
          <p class="muted small">{t('The password only goes to the device via the USB cable and is stored there – not in the app, not in secrets.yaml.')}</p>
        {/if}
        {#if wifi.step === 'done'}<div class="notice info small">{wifi.msg}</div>{/if}
        {#if wifi.err}<div class="notice err small">{wifi.err}</div>{/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .usb {
    padding: 4px 0;
  }
  .wifi {
    border-top: 1px solid var(--border, #ddd);
    padding-top: 8px;
    margin-top: 4px;
  }
  .howto {
    margin: 0;
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .steps {
    margin: 0;
    padding-left: 22px;
    color: var(--text2);
  }
  .steps li.done {
    color: var(--text2);
    text-decoration: line-through;
  }
  .steps li.now {
    color: var(--text);
    font-weight: 600;
  }
</style>
