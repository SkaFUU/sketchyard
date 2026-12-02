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
  let uf2: Uint8Array | null = null;
  let jobId: string | null = null;
  let lines: string[] = [];
  let lastSend = 0;
  let result = $state<'ok' | 'fail' | null>(null);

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
    if (!(plan.kind === 'uf2' && alreadyBootsel)) {
      try {
        port = await navigator.serial.requestPort();
      } catch (e) {
        if ((e as Error).name === 'NotFoundError') return; // Dialog abgebrochen – nichts passiert
        err = (e as Error).name === 'SecurityError' ? 'USB ist hier gesperrt – Sketchyard in einem eigenen Tab öffnen.' : (e as Error).message;
        return;
      }
    }
    busy = true;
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
        log(`UF2 für ${uf2Family(uf2) ?? '?'}`);
        if (port) {
          cb.status('Board in den BOOTSEL-Modus schicken (1200-Baud-Reset) …');
          await touch1200(port);
        }
        status = 'Jetzt erscheint ein Laufwerk „RPI-RP2“ bzw. „RP2350“. Auf „Laufwerk wählen“ klicken und im Dialog dieses Laufwerk als Speicherort wählen.';
        waitDrive = true;
      }
    } catch (e) {
      log(`FEHLER: ${(e as Error).message}`);
      await finish(false, friendly(e as Error));
    }
  }

  /** Pico: zweiter Klick (Browser verlangt eine Anwender-Aktion für den Speichern-Dialog). */
  async function saveToDrive() {
    if (!uf2) return;
    try {
      const { saveUf2 } = await import('../lib/usb/pico');
      cb.status('Schreibe auf das Laufwerk …');
      const name = await saveUf2(uf2);
      log(`Gespeichert als ${name} – das Board übernimmt die Firmware und startet neu`);
      waitDrive = false;
      await finish(true);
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
      {plan.kind === 'uf2' ? 'Pico: Reset in den BOOTSEL-Modus, dann aufs Laufwerk speichern' : plan.kind === 'avr' ? `AVR-Bootloader (${plan.protocol}, ${plan.baud} Baud)` : 'ESP: esptool im Browser'}{plan.kind === 'esp32' ? ' · Einstellungen im Gerät (NVS) bleiben erhalten' : ''}
    </p>
    {#if !busy && !waitDrive}
      <div class="row">
        <button class="small" onclick={() => start()}>{plan.protected ? '🔒 ' : ''}Schnittstelle wählen und flashen</button>
        {#if plan.kind === 'uf2'}<button class="flat small" onclick={() => start(true)} title="Board mit gedrückter BOOTSEL-Taste angesteckt – Laufwerk ist schon da">Board ist schon im BOOTSEL-Modus</button>{/if}
      </div>
      {#if plan.kind === 'uf2'}<p class="muted small">Läuft noch kein arduino-pico-Programm auf dem Board (neu, oder ein anderes Programm): BOOTSEL-Taste gedrückt halten, USB anstecken, dann „Board ist schon im BOOTSEL-Modus“.</p>{/if}
    {/if}
    {#if status}<div class="small">{status}</div>{/if}
    {#if pct !== null && busy}<div class="bar"><div style="width:{pct}%"></div></div>{/if}
    {#if waitDrive}<div class="row"><button class="small" onclick={saveToDrive}>Laufwerk wählen und Firmware speichern</button><button class="flat small" onclick={() => ((waitDrive = false), finish(false, 'abgebrochen'))}>Abbrechen</button></div>{/if}
    {#if result === 'ok'}<div class="notice info small">Flash erfolgreich.</div>{/if}
    {#if err && result === 'fail'}<div class="notice err small">{err}</div>{/if}
  {/if}
</div>

<style>
  .usb {
    padding: 4px 0;
  }
</style>
