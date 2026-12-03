<script lang="ts">
  import { get, post, enc, fmtBytes, fwDate } from '../lib/api';
  import { confirmProtected, confirmBox } from '../lib/dialog.svelte';
  import { usbSupport, openTopLevel } from '../lib/usb/support';
  import type { Plan } from '../lib/usb/types';

  // Flashen per USB im Browser: das Board steckt am Rechner mit diesem Browser (nicht am Server).
  let { device, fwId, onjob, ondone }: { device: string; fwId?: string; onjob?: (id: string) => void; ondone?: () => void } = $props();

  const sup = usbSupport();
  let plan = $state<Plan | null>(null);
  let err = $state('');
  let status = $state('');
  let pct = $state<number | null>(null);
  let busy = $state(false);
  let waitDrive = $state(false); // Pico: Laufwerk erscheint, Anwender wählt es im Speichern-Dialog
  let picoStep = $state(0); // 1 Schnittstelle, 2 Laufwerk erscheint, 3 Laufwerk wählen, 4 Neustart, 5 fertig
  let family: string | undefined;
  let uf2: Uint8Array | null = null;
  const PICO_STEPS = ['Schnittstelle wählen', 'Board startet als Laufwerk', 'Laufwerk RP2350/RPI-RP2 wählen', 'Board startet neu'];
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
    if (!port || plan?.kind === 'uf2') {
      // Pico meldet sich nach dem Flashen neu an → Schnittstelle neu wählen
      try {
        port = await navigator.serial.requestPort();
      } catch (e) {
        if ((e as Error).name !== 'NotFoundError') wifi.err = (e as Error).message;
        return;
      }
    }
    wifi.step = 'ask';
    wifi.msg = 'Frage das Gerät über USB …';
    try {
      await wifiClose();
      const { ImprovClient } = await import('../lib/usb/improv');
      improv = new ImprovClient(port);
      await improv.open();
      const st = await improv.state(10000);
      if (!st) throw new Error('Das Gerät antwortet nicht über USB. Es hört nur in den ersten 30 s nach dem Start, im Safe-Mode oder ohne WLAN zu: Reset-Taste am Board drücken und gleich nochmal „WLAN einrichten“.');
      wifi.msg = st === 'provisioned' ? 'Das Gerät ist schon im WLAN. Du kannst ein anderes eintragen.' : 'Suche Netze …';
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
    wifi.msg = `Verbinde mit „${ssid}“ …`;
    const pw = wifi.pw;
    wifi.pw = ''; // nicht länger als nötig im Formular halten
    try {
      await improv.provision(ssid, pw);
      wifi.step = 'done';
      wifi.msg = `Verbunden mit „${ssid}“. Das Gerät meldet sich gleich in der App. Gespeichert im Gerät – gilt vor dem WLAN aus der Definition.`;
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
    progress: (d: number, t: number) => {
      pct = Math.min(100, Math.round((100 * d) / t));
      void flush();
    },
  };

  async function fetchFiles(p: Plan) {
    const out: Record<string, Uint8Array> = {};
    for (const f of p.files) {
      const r = await fetch(`api/devices/${enc(device)}/firmware/${p.firmware.id}/${f.file}`);
      if (!r.ok) throw new Error(`Datei ${f.file} nicht ladbar (${r.status})`);
      out[f.file] = new Uint8Array(await r.arrayBuffer());
    }
    return out;
  }

  // Lebenszeichen an die Aufgabe (der Server bricht nach 2 min ohne Meldung ab), und beim
  // Verlassen der Seite/des Reiters sofort „abgebrochen“ melden – sonst bleibt das Gerät belegt.
  let active = false;
  $effect(() => {
    let gone = false;
    const t = setInterval(() => {
      if (active) void flush(true);
      else if (gone) clearInterval(t);
    }, 20_000);
    const leave = () => {
      if (!active || !jobId) return;
      active = false;
      const body = JSON.stringify({ log: lines.splice(0), done: { ok: false, error: 'abgebrochen – Seite verlassen' } });
      navigator.sendBeacon(`api/jobs/${jobId}/webflash`, new Blob([body], { type: 'application/json' }));
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      gone = true;
      // Reiter/Gerät gewechselt: Schreibt der Browser gerade, läuft das weiter (und meldet sich
      // selbst fertig). Wartet nur noch auf den Anwender (Pico-Laufwerk) → abbrechen.
      if (!busy || waitDrive) {
        clearInterval(t);
        leave();
      }
    };
  });

  async function finish(ok: boolean, error?: string) {
    active = false;
    result = ok ? 'ok' : 'fail';
    status = ok ? 'Fertig – das Board startet mit der neuen Firmware.' : '';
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
      const n = await confirmProtected(device, 'Per USB flashen');
      if (n === null) return;
      confirm = n;
    }
    if (plan.warnings.length && !(await confirmBox('Hinweis vor dem Flashen', plan.warnings.join('\n\n'), 'Trotzdem flashen', true))) return;
    // 2. Schnittstelle wählen (Browser-Dialog) – Pico im BOOTSEL-Modus braucht keine
    let port: SerialPort | null = null;
    picoStep = 0;
    if (!(plan.kind === 'uf2' && alreadyBootsel)) {
      if (plan.kind === 'uf2') picoStep = 1;
      try {
        port = await navigator.serial.requestPort();
      } catch (e) {
        picoStep = 0;
        if ((e as Error).name === 'NotFoundError') return; // Dialog abgebrochen – nichts passiert
        err = (e as Error).name === 'SecurityError' ? 'USB ist hier gesperrt – Sketchyard in einem eigenen Tab öffnen.' : (e as Error).message;
        return;
      }
    }
    busy = true;
    usedPort = port;
    wifi.step = 'idle';
    try {
      // 3. Aufgabe am Server (prüft Schutz und Firmware), Dateien holen
      const s = await post<{ job: string; plan: Plan }>(`api/devices/${enc(device)}/webflash`, { firmware: plan.firmware.id, confirm });
      jobId = s.job;
      active = true;
      onjob?.(s.job);
      const files = await fetchFiles(s.plan);
      log(`Dateien geladen: ${s.plan.files.map((f) => `${f.file} (${fmtBytes(f.size)})`).join(', ')}`);
      if (s.plan.kind === 'esp32' || s.plan.kind === 'esp8266') {
        const { flashEsp } = await import('../lib/usb/esp');
        await flashEsp(port!, s.plan, files, cb);
        await finish(true);
      } else if (s.plan.kind === 'avr') {
        const { flashAvr } = await import('../lib/usb/avr');
        await flashAvr(port!, s.plan, files, cb);
        await finish(true);
      } else {
        const { touch1200, uf2Family } = await import('../lib/usb/pico');
        uf2 = files[s.plan.files[0].file];
        family = uf2Family(uf2);
        log(`UF2 für ${family ?? '?'}`);
        if (port) {
          picoStep = 2;
          cb.status('Board startet als Laufwerk (1200-Baud-Reset) …');
          await touch1200(port);
          await new Promise((r) => setTimeout(r, 2500)); // Laufwerk braucht einen Moment
        }
        picoStep = 3;
        status = '';
        waitDrive = true;
      }
    } catch (e) {
      log(`FEHLER: ${(e as Error).message}`);
      await finish(false, friendly(e as Error));
    }
  }

  /** Pico: zweiter Klick (Browser verlangt eine Anwender-Aktion für den Speichern-Dialog). */
  async function saveToDrive(forceDialog = false) {
    if (!uf2) return;
    try {
      const { writeUf2, waitPortBack } = await import('../lib/usb/pico');
      cb.status('Schreibe auf das Laufwerk …');
      const how = await writeUf2(uf2, family, forceDialog);
      log(`Geschrieben (${how}) – das Board übernimmt die Firmware und startet neu`);
      waitDrive = false;
      picoStep = 4;
      cb.status('Board startet mit der neuen Firmware …');
      const back = await waitPortBack();
      log(back ? 'Board ist wieder da (serielle Schnittstelle)' : 'Board meldet sich nicht als serielle Schnittstelle – läuft die Firmware ohne USB-Seriell, ist das normal; sonst Laufwerk prüfen');
      picoStep = 5;
      await finish(true);
      if (!back) err = 'Geschrieben, aber nicht bestätigt: das Board kam nicht als serielle Schnittstelle zurück.';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return; // Dialog abgebrochen – erneut möglich
      waitDrive = false;
      log(`FEHLER: ${(e as Error).message}`);
      await finish(false, friendly(e as Error));
    }
  }

  function friendly(e: Error) {
    const m = e.message;
    if (/NetworkError|device has been lost|disconnected|getrennt|The device has been lost/i.test(m)) return 'Verbindung zum Board verloren (Kabel gezogen?). Board wieder anstecken und erneut flashen.';
    if (/Failed to open serial port|already open/i.test(m)) return 'Schnittstelle belegt – ist sie in einem anderen Programm (Arduino-IDE, serieller Monitor) offen?';
    return m;
  }
</script>

<div class="usb stack">
  {#if !sup.ok}
    <div class="notice small">{sup.reason}</div>
    {#if sup.newTab}<button class="small" onclick={openTopLevel}>Sketchyard in neuem Tab öffnen</button>{/if}
    <p class="muted small">Ausweg: Firmware unten herunterladen und mit der Arduino-IDE, esptool oder per Ziehen auf das Pico-Laufwerk aufspielen.</p>
  {:else if err && !plan}
    <div class="notice err small">{err}</div>
  {:else if plan}
    <p class="muted small">
      Board per USB an <strong>diesen</strong> Rechner stecken. Firmware {fwDate(plan.firmware.id)}{plan.firmware.version ? ` (v${plan.firmware.version})` : ''} ·
      {plan.kind === 'uf2' ? 'Pico' : plan.kind === 'avr' ? `AVR-Bootloader (${plan.protocol}, ${plan.baud} Baud)` : 'ESP: esptool im Browser'}{plan.kind === 'esp32' ? ' · Einstellungen im Gerät (NVS) bleiben erhalten' : ''}
    </p>
    {#if !busy && !waitDrive}
      {#if plan.kind === 'uf2'}
        <ol class="howto small">
          <li><strong>Flashen starten</strong> und im Fenster des Browsers die Schnittstelle des Boards wählen (z. B. „USB-Serielles Gerät (COM12)“).</li>
          <li>Das Board meldet sich kurz als <strong>Laufwerk</strong> (wie ein USB-Stick) – Sketchyard schreibt die Firmware darauf. Nur beim ersten Mal fragt der Browser nach dem Laufwerk: <strong>RP2350</strong> bzw. <strong>RPI-RP2</strong> wählen.</li>
          <li>Das Board startet neu – fertig, sobald es wieder da ist.</li>
        </ol>
      {/if}
      <div class="row">
        <button class="small" onclick={() => start()}>{plan.protected ? '🔒 ' : ''}{plan.kind === 'uf2' ? 'Flashen starten' : 'Schnittstelle wählen und flashen'}</button>
        {#if plan.kind === 'uf2'}<button class="flat small" onclick={() => start(true)} title="Board mit gedrückter BOOTSEL-Taste angesteckt – Laufwerk ist schon da">Board ist schon ein Laufwerk (BOOTSEL)</button>{/if}
      </div>
      {#if plan.kind === 'uf2'}<p class="muted small">Neues Board oder anderes Programm darauf (kein arduino-pico)? BOOTSEL-Taste gedrückt halten, USB anstecken – es erscheint als Laufwerk – dann „Board ist schon ein Laufwerk“.</p>{/if}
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
      <div class="notice info small">Im Explorer erscheint jetzt ein Laufwerk <strong>RP2350</strong> (Pico 2) bzw. <strong>RPI-RP2</strong> (Pico). Klick auf den Knopf und wähle im Dialog <strong>dieses Laufwerk</strong> (links unter „Dieser PC“). Der Browser fragt einmal, ob Sketchyard darauf schreiben darf – erlauben. Beim nächsten Mal merkt er sich das Laufwerk.</div>
      <div class="row">
        <button class="small" onclick={() => saveToDrive()}>Auf das Laufwerk schreiben</button>
        <button class="flat small" onclick={() => saveToDrive(true)} title="Wenn das gemerkte Laufwerk nicht stimmt oder der Ordner-Dialog das Laufwerk nicht anbietet">anderes Laufwerk / Speichern-Dialog</button>
        <button class="flat small" onclick={() => ((waitDrive = false), (picoStep = 0), finish(false, 'abgebrochen'))}>Abbrechen</button>
      </div>
    {/if}
    {#if result === 'ok'}<div class="notice {err ? '' : 'info'} small">{err || 'Flash erfolgreich.'}</div>{/if}
    {#if err && result === 'fail'}<div class="notice err small">{err}</div>{/if}
    {#if plan.improv && (result === 'ok' || wifi.step !== 'idle')}
      <div class="wifi stack">
        {#if wifi.step === 'idle'}
          <div class="row">
            <button class="small" onclick={wifiStart}>WLAN einrichten</button>
            <span class="muted small">gleich nach dem Flashen über das USB-Kabel – ohne neu zu kompilieren</span>
          </div>
        {/if}
        {#if wifi.msg}<div class="small">{wifi.msg}</div>{/if}
        {#if wifi.step === 'form' || wifi.step === 'connect'}
          <label class="field small">WLAN
            <select bind:value={wifi.ssid} disabled={wifi.step === 'connect'}>
              {#each wifi.nets as n (n.ssid)}<option value={n.ssid}>{n.ssid} – {sigPct(n.rssi)} %{n.secured ? '' : ' (offen)'}</option>{/each}
              <option value="">anderes Netz …</option>
            </select>
          </label>
          {#if !wifi.ssid}<label class="field small">WLAN-Name<input type="text" maxlength="32" bind:value={wifi.other} autocomplete="off" /></label>{/if}
          <label class="field small">Passwort<input type="password" maxlength="63" bind:value={wifi.pw} autocomplete="new-password" disabled={wifi.step === 'connect'} /></label>
          <div class="row">
            <button class="small" onclick={wifiConnect} disabled={wifi.step === 'connect' || !(wifi.ssid || wifi.other.trim())}>{#if wifi.step === 'connect'}<span class="spin"></span>{/if}Verbinden</button>
            <button class="flat small" onclick={() => ((wifi.step = 'idle'), (wifi.msg = ''), wifiClose())} disabled={wifi.step === 'connect'}>Abbrechen</button>
          </div>
          <p class="muted small">Das Passwort geht nur über das USB-Kabel ans Gerät und wird dort gespeichert – nicht in der App, nicht in secrets.yaml.</p>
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
