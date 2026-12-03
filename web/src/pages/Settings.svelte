<script lang="ts">
  import { onMount } from 'svelte';
  import { get, post, put, del, enc } from '../lib/api';
  import { toast, tryDo } from '../lib/toast.svelte';
  import { ask, askText, confirmBox } from '../lib/dialog.svelte';
  import CodeBox from '../components/CodeBox.svelte';

  let info = $state<{ version: string; data: string; port: number; ha: boolean } | null>(null);

  // ---------- Secrets (verdeckt) ----------
  let entries = $state<{ key: string; value: string }[]>([]);
  let shown = $state<Record<string, boolean>>({});
  let allShown = $state(false);
  let rawOpen = $state(false);
  let raw = $state('');
  let rawSaved = $state('');
  async function loadSecrets() {
    entries = (await tryDo(() => get<{ key: string; value: string }[]>('api/secrets/entries'))) ?? [];
  }
  const mask = (v: string) => (v ? '••••••••' : '(leer)');
  async function editSecret(key: string) {
    // alter Wert wird nicht vorausgefüllt (stünde sonst im Klartext im Feld)
    const v = await ask({ title: `Secret „${key}“ ändern`, input: { label: 'Neuer Wert (leer lassen = unverändert)', value: '' }, ok: 'Speichern' });
    if (v === null) return;
    if (v === '') return toast('Nichts geändert');
    if (await tryDo(() => put('api/secrets/entry', { key, value: v }), 'Gespeichert')) await loadSecrets();
  }
  async function addSecret() {
    const key = await askText('Neues Secret', 'Name (Buchstaben, Ziffern, _)', '', 'In Gerätedefinitionen und Parametern wird es über den Namen verwendet, z. B. wifi_password.');
    if (!key) return;
    if (entries.some((e) => e.key === key)) return toast(`„${key}“ gibt es schon`, true);
    const v = await ask({ title: `Wert für „${key}“`, input: { label: 'Wert' }, ok: 'Speichern' });
    if (v === null) return;
    if (await tryDo(() => put('api/secrets/entry', { key, value: v }), 'Gespeichert')) await loadSecrets();
  }
  async function removeSecret(key: string) {
    if (!(await confirmBox('Secret löschen', `„${key}“ löschen? Geräte, die es verwenden, lassen sich dann nicht mehr bauen bzw. flashen.`, 'Löschen', true))) return;
    if (await tryDo(() => del(`api/secrets/entry/${enc(key)}`), 'Gelöscht')) await loadSecrets();
  }
  async function openRaw() {
    raw = rawSaved = (await get<{ text: string }>('api/secrets')).text;
    rawOpen = true;
  }
  async function saveRaw() {
    if (await tryDo(() => put('api/secrets', { text: raw }), 'secrets.yaml gespeichert')) {
      rawSaved = raw;
      await loadSecrets();
    }
  }

  // ---------- MQTT ----------
  interface MqttStatus {
    connected: boolean;
    source?: string;
    error?: string;
    passive?: boolean;
    passiveReason?: string;
    ha?: boolean;
  }
  let force = $state(false);
  let mq = $state<MqttStatus | null>(null);
  let mqUrl = $state('');
  let mqUser = $state('');
  let mqSecret = $state('');
  let mqSaved = $state('');
  async function loadMqtt() {
    mq = await get<MqttStatus>('api/mqtt');
  }
  // Broker für Geräte (wird in die Firmware gebaut)
  let dHost = $state('');
  let dPort = $state('');
  let dUser = $state('');
  let dSecret = $state('');
  let dSaved = $state('');
  const dKey = $derived(`${dHost}|${dPort}|${dUser}|${dSecret}`);
  async function saveDeviceMqtt() {
    if (await tryDo(() => put('api/settings', { deviceMqtt: { host: dHost, port: dPort ? Number(dPort) : undefined, username: dUser, passwordSecret: dSecret } }), 'Gespeichert – gilt ab dem nächsten Build')) dSaved = dKey;
  }
  async function setForce(v: boolean) {
    if (await tryDo(() => put('api/settings', { mqttForce: v }), v ? 'Diese Instanz meldet an HA' : 'Gespeichert')) setTimeout(loadMqtt, 2500);
  }
  async function saveMqtt() {
    if (await tryDo(() => put('api/settings', { mqtt: { url: mqUrl, username: mqUser, passwordSecret: mqSecret } }), 'MQTT gespeichert')) {
      mqSaved = `${mqUrl}|${mqUser}|${mqSecret}`;
      setTimeout(loadMqtt, 1500);
    }
  }

  // ---------- Sicherung ----------
  let bSecrets = $state(true);
  let bFirmware = $state<'none' | 'flashed' | 'all'>('flashed');
  type Choice = 'import' | 'replace' | 'skip';
  interface Item {
    key: string;
    kind: string;
    name: string;
    status: 'new' | 'same' | 'different';
    detail?: string;
    choice: Choice;
  }
  let preview = $state<{ upload: string; manifest: { created?: string; app?: string; secrets?: boolean }; items: Item[] } | null>(null);
  let importing = $state(false);
  let importResult = $state<string[] | null>(null);
  const kindLabel: Record<string, string> = { project: 'Projekte', device: 'Geräte', library: 'Eigene Bibliotheken', secret: 'Secrets', settings: 'Einstellungen', firmware: 'Firmware-Stände' };
  const statusLabel = { new: 'neu', same: 'gleich', different: 'anders als hier' };
  const grouped = $derived(preview ? Object.keys(kindLabel).map((k) => ({ kind: k, items: preview!.items.filter((i) => i.kind === k) })).filter((g) => g.items.length) : []);
  function download() {
    const url = `api/backup?secrets=${bSecrets ? 1 : 0}&firmware=${bFirmware}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  async function pickBackup(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    (e.target as HTMLInputElement).value = '';
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    importResult = null;
    preview = (await tryDo(() => post('api/backup/preview', fd))) ?? null;
  }
  function setAll(kind: string, c: Choice) {
    for (const i of preview?.items ?? []) if (i.kind === kind && (c !== 'import' || i.status === 'new') && (c !== 'replace' || i.status !== 'new')) i.choice = c;
  }
  async function doImport() {
    if (!preview) return;
    importing = true;
    const choices = Object.fromEntries(preview.items.map((i) => [i.key, i.choice]));
    const r = await tryDo(() => post<{ done: string[] }>('api/backup/import', { upload: preview!.upload, choices }));
    importing = false;
    if (r) {
      importResult = r.done;
      preview = null;
      toast(`${r.done.length} Einträge übernommen`);
      await loadSecrets();
    }
  }

  onMount(async () => {
    info = await get('api/info');
    await loadSecrets();
    const s = await get<{ mqtt?: { url: string; username?: string; passwordSecret?: string }; deviceMqtt?: { host: string; port?: number; username?: string; passwordSecret?: string } }>('api/settings');
    dHost = s.deviceMqtt?.host ?? '';
    dPort = s.deviceMqtt?.port ? String(s.deviceMqtt.port) : '';
    dUser = s.deviceMqtt?.username ?? '';
    dSecret = s.deviceMqtt?.passwordSecret ?? '';
    dSaved = dKey;
    mqUrl = s.mqtt?.url ?? '';
    mqUser = s.mqtt?.username ?? '';
    mqSecret = s.mqtt?.passwordSecret ?? '';
    mqSaved = `${mqUrl}|${mqUser}|${mqSecret}`;
    await loadMqtt();
  });
</script>

<h1>Einstellungen</h1>
<div class="cols">
  <div class="stack">
    <div class="card stack">
      <div class="row">
        <h2 class="grow">Secrets <span class="muted small">secrets.yaml</span></h2>
        <button class="flat small" onclick={() => ((allShown = !allShown), (shown = {}))}>{allShown ? 'alle verbergen' : 'alle zeigen'}</button>
        <button class="small" onclick={addSecret}>+ Neu</button>
      </div>
      <p class="muted small">Passwörter und Zugangsdaten. Verwendet über den Namen: <code>!secret name</code> in der Definition oder als Parameter. Liegen nur im Datenordner, nie im Projekt-Code, nie in Logs.</p>
      {#if !entries.length}<p class="muted small">Noch keine.</p>{/if}
      <table class="secrets">
        <tbody>
          {#each entries as e (e.key)}
            <tr>
              <td class="mono">{e.key}</td>
              <td class="mono val">{allShown || shown[e.key] ? e.value : mask(e.value)}</td>
              <td class="acts">
                <button class="flat small" onclick={() => (shown[e.key] = !shown[e.key])} disabled={allShown}>{shown[e.key] || allShown ? 'verbergen' : 'zeigen'}</button>
                <button class="flat small" onclick={() => editSecret(e.key)}>ändern</button>
                <button class="danger small" onclick={() => removeSecret(e.key)} title="Löschen">×</button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if !rawOpen}
        <div class="row"><span class="grow"></span><button class="flat small" onclick={openRaw}>Datei bearbeiten (YAML, Werte sichtbar) …</button></div>
      {:else}
        <div class="notice small">Die Datei zeigt alle Werte im Klartext.</div>
        <CodeBox bind:value={raw} language="yaml" height="240px" onsave={saveRaw} />
        <div class="row"><span class="grow"></span><button class="flat small" onclick={() => (rawOpen = false)}>Schließen</button><button class="small" disabled={raw === rawSaved} onclick={saveRaw}>Speichern</button></div>
      {/if}
    </div>

    <div class="card stack">
      <div class="row">
        <h2 class="grow">MQTT (Home Assistant)</h2>
        {#if mq}
          {#if mq.connected}<span class="badge ok">verbunden · {mq.source}</span>
          {:else if mq.source}<span class="badge err" title={mq.error ?? ''}>nicht verbunden{mq.error ? ` – ${mq.error}` : ''}</span>
          {:else}<span class="badge">aus</span>{/if}
        {/if}
      </div>
      <p class="muted small">Pro Gerät erscheinen in Home Assistant: <strong>Online</strong>, <strong>Firmware</strong> (Update – „Installieren“ flasht per OTA, bei geschützten Geräten nicht) und ein Knopf <strong>Bauen</strong>.</p>
      {#if info?.ha && mq?.source === 'Home Assistant (Mosquitto)'}
        <p class="small">Läuft als Home-Assistant-App: Die Zugangsdaten kommen automatisch von der Mosquitto-App.</p>
      {:else}
        <div class="grid3">
          <label class="field">Broker <input bind:value={mqUrl} placeholder="mqtt://192.168.1.10:1883 – leer = aus" /></label>
          <label class="field">Benutzer <input bind:value={mqUser} /></label>
          <label class="field">Passwort (Secret-Name)
            <select bind:value={mqSecret}>
              <option value="">kein Passwort</option>
              {#each entries as e (e.key)}<option value={e.key}>{e.key}</option>{/each}
            </select>
          </label>
        </div>
        <div class="row"><span class="grow"></span><button disabled={`${mqUrl}|${mqUser}|${mqSecret}` === mqSaved} onclick={saveMqtt}>Speichern und verbinden</button></div>
        {#if mqUrl}<p class="muted small">Nur für Entwicklung: Führt eine Sketchyard-App in Home Assistant dieselben Geräte, meldet diese Instanz nichts an HA (sonst gäbe es alles doppelt).</p>{/if}
      {/if}
      {#if mq?.passive}
        <div class="notice small">
          {mq.passiveReason}
          <label class="row" style="margin-top:6px"><input type="checkbox" bind:checked={force} onchange={() => setForce(force)} /> trotzdem an HA melden (nur wenn die HA-Instanz diese Geräte nicht führt)</label>
        </div>
      {/if}
    </div>

    <div class="card stack">
      <h2>MQTT für Geräte</h2>
      <p class="muted small">Mit diesen Daten melden sich Geräte mit den Bausteinen <strong>Status</strong> oder <strong>Logs</strong> beim Broker. Sie werden beim Bauen in die Firmware eingebaut – nach einer Änderung die Geräte neu bauen und flashen.</p>
      <p class="muted small">Empfehlung: einen eigenen Benutzer nur für Geräte anlegen (Home Assistant → Einstellungen → Personen → Benutzer, oder in der Mosquitto-App unter „Logins“) und das Passwort hier als Secret wählen.</p>
      <div class="grid3">
        <label class="field">Broker-Adresse (IP von Home Assistant)<input bind:value={dHost} placeholder="z. B. 192.168.1.10" /></label>
        <label class="field">Port<input bind:value={dPort} placeholder="1883" inputmode="numeric" /></label>
        <label class="field">Benutzer<input bind:value={dUser} placeholder="z. B. sketchyard-geraete" /></label>
      </div>
      <label class="field">Passwort (Secret)
        <select bind:value={dSecret}>
          <option value="">kein Passwort</option>
          {#each entries as e (e.key)}<option value={e.key}>{e.key}</option>{/each}
        </select>
      </label>
      <div class="row"><span class="grow"></span><button disabled={dKey === dSaved} onclick={saveDeviceMqtt}>Speichern</button></div>
    </div>
  </div>

  <div class="stack">
    <div class="card stack">
      <h2>Sicherung</h2>
      <p class="muted small">Eine ZIP-Datei mit Projekten, Gerätedefinitionen, eigenen Bibliotheken und Einstellungen – z. B. für den Umzug vom PC in Home Assistant. Cores und Werkzeuge sind nicht dabei, sie werden bei Bedarf neu geladen.</p>
      <h3>Exportieren</h3>
      <label class="check"><input type="checkbox" bind:checked={bSecrets} /> Secrets mitnehmen</label>
      {#if bSecrets}<div class="notice small">Die Datei enthält dann alle Passwörter im Klartext (WLAN, OTA, MQTT …). Sicher aufbewahren, nicht weitergeben.</div>
      {:else}<p class="muted small">Ohne Secrets auch ohne Firmware-Stände – in der Firmware sind die Passwörter eingebaut. Passwörter, die direkt im Projekt-Code stehen, sind trotzdem enthalten.</p>{/if}
      <label class="field">Firmware-Stände
        <select bind:value={bFirmware} disabled={!bSecrets}>
          <option value="none">keine</option>
          <option value="flashed">nur der zuletzt geflashte je Gerät</option>
          <option value="all">alle gespeicherten</option>
        </select>
      </label>
      <div class="row"><span class="grow"></span><button onclick={download}>Sicherung herunterladen</button></div>

      <h3>Importieren</h3>
      {#if !preview}
        <label class="field">Sicherungsdatei (.zip) wählen – du siehst vorher, was übernommen wird
          <input type="file" accept=".zip" onchange={pickBackup} />
        </label>
      {:else}
        <p class="small">Sicherung vom {preview.manifest.created ? new Date(preview.manifest.created).toLocaleString('de-AT') : '?'} (Sketchyard {preview.manifest.app ?? '?'}){preview.manifest.secrets ? ' · mit Secrets' : ' · ohne Secrets'}</p>
        {#each grouped as g (g.kind)}
          <div class="grp">
            <div class="row">
              <strong class="grow">{kindLabel[g.kind]}</strong>
              <button class="flat small" onclick={() => setAll(g.kind, 'import')}>neue übernehmen</button>
              <button class="flat small" onclick={() => setAll(g.kind, 'replace')}>alle ersetzen</button>
              <button class="flat small" onclick={() => setAll(g.kind, 'skip')}>keine</button>
            </div>
            {#each g.items as i (i.key)}
              <div class="item row">
                <span class="mono grow">{i.name}{#if i.detail}<span class="muted small"> · {i.detail}</span>{/if}</span>
                <span class="badge {i.status === 'new' ? 'ok' : i.status === 'different' ? 'warn' : ''}">{statusLabel[i.status]}</span>
                <select bind:value={i.choice}>
                  {#if i.status === 'new'}<option value="import">übernehmen</option>{/if}
                  {#if i.status !== 'new'}<option value="replace">ersetzen</option>{/if}
                  <option value="skip">überspringen</option>
                </select>
              </div>
            {/each}
          </div>
        {/each}
        <div class="row">
          <button class="flat" onclick={() => (preview = null)}>Abbrechen</button><span class="grow"></span>
          <button disabled={importing || !preview.items.some((i) => i.choice !== 'skip')} onclick={doImport}>{#if importing}<span class="spin"></span>{/if}Ausgewähltes übernehmen</button>
        </div>
      {/if}
      {#if importResult}
        <div class="notice info small">Übernommen: {importResult.length ? importResult.join(', ') : 'nichts'}. Cores und Werkzeuge lädt der erste Build automatisch.</div>
      {/if}
    </div>

    {#if info}
      <div class="card">
        <h2>Über</h2>
        <table>
          <tbody>
            <tr><td class="muted">Version</td><td>{info.version}</td></tr>
            <tr><td class="muted">Datenordner</td><td class="mono">{info.data}</td></tr>
            <tr><td class="muted">Port</td><td>{info.port}</td></tr>
            <tr><td class="muted">Build</td><td>arduino-cli (GPL-3.0, eigenes Programm) – <a href="https://github.com/arduino/arduino-cli" target="_blank" rel="noreferrer">Quellcode</a></td></tr>
          </tbody>
        </table>
        <p class="muted small">Arduino is a trademark of Arduino SA. Sketchyard is an independent project and not affiliated with Arduino.</p>
      </div>
    {/if}
  </div>
</div>

<style>
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }
  .grid3 {
    display: grid;
    grid-template-columns: 2fr 1fr 1fr;
    gap: 12px;
  }
  .secrets td {
    vertical-align: middle;
  }
  .val {
    overflow-wrap: anywhere;
  }
  .acts {
    text-align: right;
    white-space: nowrap;
    width: 1%;
  }
  .check {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .grp {
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 6px 10px;
  }
  .item {
    padding: 3px 0;
    border-top: 1px solid var(--divider);
    flex-wrap: nowrap;
  }
  @media (max-width: 1100px) {
    .cols,
    .grid3 {
      grid-template-columns: 1fr;
    }
  }
</style>
