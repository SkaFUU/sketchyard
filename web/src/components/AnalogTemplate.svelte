<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Vorlage für eine Analog-Zeile: ACS712 (Strom) oder Spannungsteiler (E12) → Skalierung, Einheit, Klasse. -->
<script module lang="ts">
  export interface AnalogFill {
    scale: [number, number, number, number];
    unit: string;
    device_class: string;
    precision: number;
    filter?: number;
    mv: boolean;
  }
</script>

<script lang="ts">
  import { t } from '../lib/i18n.svelte';
  import { ACS712, acs712, acsSuggest, adcSpec, divider, dividerOwn, ohm, parseOhm, verLess, ANALOG_MV_MIN_LIB, type Check } from '../lib/analogcalc';

  let {
    family,
    adcMax,
    a0Max,
    libVersion,
    onapply,
    onclose,
  }: { family: string; adcMax: number; a0Max?: number; libVersion: string | null; onapply: (f: AnalogFill) => void; onclose: () => void } = $props();

  const esp32 = $derived(family.startsWith('esp32'));
  const mvOk = $derived(esp32 && !!libVersion && !verLess(libVersion, ANALOG_MV_MIN_LIB));
  // ESP8266 ohne bekanntes Board: fragen, ob A0 einen Teiler auf dem Board hat
  const askA0 = $derived(family === 'esp8266' && a0Max === undefined);
  let a0 = $state(3.2);
  const spec = $derived(adcSpec(family, adcMax, family === 'esp8266' ? (a0Max ?? a0) : undefined, mvOk));

  let tab = $state<'acs' | 'div'>('acs');

  // ACS712
  let range = $state(20);
  let acsDiv = $state<'none' | 'auto' | 'own'>('auto');
  // Vorschlag je Board: Teiler so, dass der volle Messbereich im Messbereich des Pins liegt (C3: 10k/10k), Last ≥ 4,7 kΩ
  const sug = $derived(acsSuggest(range, spec));
  let ar1 = $state('10k');
  let ar2 = $state('20k');
  const acs = $derived.by(() => {
    if (acsDiv === 'none' || (acsDiv === 'auto' && !sug)) return acs712(range, spec);
    const [r1, r2] = acsDiv === 'auto' ? [sug!.r1, sug!.r2] : [parseOhm(ar1), parseOhm(ar2)];
    return r1 > 0 && r2 > 0 ? acs712(range, spec, r1, r2) : null;
  });

  // Spannungsteiler
  let uSel = $state('10');
  let uOwn = $state('');
  let own = $state(false);
  let dr1 = $state('');
  let dr2 = $state('');
  const uIn = $derived(uSel === 'own' ? parseFloat(uOwn.replace(',', '.')) : parseFloat(uSel));
  const dv = $derived(own ? dividerOwn(uIn, parseOhm(dr1), parseOhm(dr2), spec) : divider(uIn, spec));

  const n = (x: number, d = 2) => x.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  function checkText(c: Check): string {
    if (c.code === 'overlimit') return t('{v} V at the pin – more than the pin takes ({max} V). Use a (bigger) divider.', { v: n(c.v!), max: n(spec.limit, 1) });
    if (c.code === 'clipped') return t('{v} V at the pin – above the measuring range ({max} V): the top of the range is cut off.', { v: n(c.v!), max: n(spec.use, 2) });
    if (c.code === 'small') return t('Only {v} V at the pin at most – the range uses little of the analog input.', { v: n(c.v!) });
    if (c.code === 'lowload') return t('Load on OUT only {r} – the ACS712 needs at least 4.7 kΩ (data sheet), otherwise OUT sags and the value is wrong. Take bigger resistors, e.g. 10k / 20k.', { r: `${ohm(Math.round(c.v!))}Ω` });
    if (c.code === 'lowr') return t('R1 + R2 below 1 kΩ – loads the source; take bigger resistors (10k–100k).');
    return t('R1 + R2 above 1 MΩ – the analog input reads less exactly; better 10k–100k.');
  }
  const rawText = $derived(spec.mv ? t('raw value = mV at the pin (0–3300, calibrated)') : t('raw value 0–{max} = 0–{v} V at the pin', { max: spec.rawMax, v: n(spec.vMax, 1) }));

  function applyAcs() {
    if (!acs) return;
    onapply({ scale: acs.scale, unit: 'A', device_class: 'current', precision: 2, filter: 0.8, mv: spec.mv });
  }
  function applyDiv() {
    if (!dv) return;
    onapply({ scale: dv.scale, unit: 'V', device_class: 'voltage', precision: 2, mv: spec.mv });
  }
</script>

<div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && onclose()} onkeydown={(e) => e.key === 'Escape' && onclose()}>
  <div class="card modal" role="dialog" aria-modal="true" aria-label={t('Template for the analog input')}>
    <h2>{t('Template for the analog input')}</h2>
    <div class="seg" role="tablist">
      <button role="tab" aria-selected={tab === 'acs'} class:on={tab === 'acs'} onclick={() => (tab = 'acs')}>{t('Current sensor ACS712')}</button>
      <button role="tab" aria-selected={tab === 'div'} class:on={tab === 'div'} onclick={() => (tab = 'div')}>{t('Voltage divider')}</button>
    </div>

    {#if askA0}
      <label class="field small">{t('A0 of this ESP8266 board')}
        <select bind:value={a0}>
          <option value={3.2}>{t('with divider on the board (NodeMCU, D1 mini) – 0–3.2 V')}</option>
          <option value={1.0}>{t('bare module (ESP-01, ESP-12) – 0–1.0 V')}</option>
        </select>
      </label>
    {/if}
    <p class="small muted">{rawText}</p>
    {#if esp32 && !mvOk}
      <div class="notice warn small">{t('The device library of this device is older than {v}: the row reads the raw value (not calibrated, less exact). With {v} or newer the template reads in mV.', { v: ANALOG_MV_MIN_LIB })}</div>
    {/if}

    {#if tab === 'acs'}
      <div class="grid">
        <label class="field">{t('Measuring range')}
          <select bind:value={range}>
            {#each Object.keys(ACS712).map(Number) as a (a)}<option value={a}>±{a} A ({ACS712[a] * 1000} mV/A)</option>{/each}
          </select>
        </label>
        <label class="field">{t('Divider OUT → pin')}
          <select bind:value={acsDiv}>
            <option value="none">{t('none (OUT directly at the pin)')}</option>
            <option value="auto">{sug ? t('suggested for this board: {r1} / {r2}', { r1: `${ohm(sug.r1)} Ω`, r2: `${ohm(sug.r2)} Ω` }) : t('suggested for this board: none needed')}</option>
            <option value="own">{t('own R1 / R2')}</option>
          </select>
        </label>
        {#if acsDiv === 'own'}
          <label class="field">R1 (OUT → Pin)<input bind:value={ar1} placeholder="10k" spellcheck="false" /></label>
          <label class="field">R2 (Pin → GND)<input bind:value={ar2} placeholder="20k" spellcheck="false" /></label>
        {/if}
      </div>
      {#if acsDiv === 'auto' && sug?.r2 === 20_000}<p class="small muted">{t('No 20 kΩ at hand? Two 10 kΩ in series give exactly 20 kΩ.')}</p>{/if}
      <p class="small muted">{t('Without a divider never put OUT directly on the pin once current flows. Optional: 100 nF from the ADC pin to GND for long leads.')}</p>
      <p class="small mono">I = (U<sub>Pin</sub> / k − 2,5 V) / S</p>
      {#if acs}
        <table class="small">
          <tbody>
            <tr><td>k = R2 / (R1 + R2)</td><td>{n(acs.k, 3)}</td></tr>
            <tr><td>{t('at the pin at 0 A')}</td><td>{n(acs.pinZero)} V</td></tr>
            <tr><td>{t('at the pin at +{a} A', { a: range })}</td><td>{n(acs.pinMax)} V</td></tr>
            <tr><td>{t('Scaling')}</td><td>{acs.scale[0]} → {n(acs.scale[2])} A · {acs.scale[1]} → {n(acs.scale[3])} A</td></tr>
          </tbody>
        </table>
        {#each acs.checks as c, i (i)}<div class="notice small" class:err={c.level === 'error'} class:warn={c.level === 'warn'}>{checkText(c)}</div>{/each}
      {:else}
        <div class="notice warn small">{t('Enter R1 and R2, e.g. 1k, 2k2, 4.7k')}</div>
      {/if}
      <p class="small muted">{t('VCC of the ACS712 = 5 V. The zero point drifts a little (supply, temperature): read the value at 0 A in HA and subtract it from “value from” and “value to”.')}</p>
      <div class="row"><span class="grow"></span><button class="flat" onclick={onclose}>{t('Cancel')}</button><button disabled={!acs} onclick={applyAcs}>{t('Apply')}</button></div>
    {:else}
      <div class="grid">
        <label class="field">{t('Input voltage up to')}
          <select bind:value={uSel}>
            <option value="5">0–5 V</option>
            <option value="10">0–10 V</option>
            <option value="24">0–24 V</option>
            <option value="own">{t('other …')}</option>
          </select>
        </label>
        {#if uSel === 'own'}<label class="field">{t('Volts')}<input inputmode="decimal" bind:value={uOwn} placeholder="12" /></label>{/if}
        <label class="field">{t('Measuring range at the pin up to')}<input value={`${n(spec.use, 2)} V`} disabled /></label>
      </div>
      <label class="switch small"><input type="checkbox" bind:checked={own} />{t('own resistors')}</label>
      {#if own}
        <div class="grid">
          <label class="field">R1 ({t('input → pin')})<input bind:value={dr1} placeholder="47k" spellcheck="false" /></label>
          <label class="field">R2 (Pin → GND)<input bind:value={dr2} placeholder="15k" spellcheck="false" /></label>
        </div>
      {/if}
      {#if dv && dv.r1 === 0}
        <div class="notice info small">{t('No divider needed – the voltage fits the pin directly.')}</div>
      {:else if dv}
        <table class="small">
          <tbody>
            <tr><td>R1 / R2{own ? '' : ' (E12)'}</td><td><strong>{ohm(dv.r1)}Ω / {ohm(dv.r2)}Ω</strong></td></tr>
            <tr><td>{t('at the pin at {u} V', { u: n(uIn, 1) })}</td><td>{n(dv.pinMax)} V</td></tr>
            <tr><td>{t('Current through the divider')}</td><td>{n(dv.mA, 3)} mA</td></tr>
            <tr><td>R1 + R2</td><td>{ohm(dv.total)}Ω</td></tr>
            <tr><td>{t('Scaling')}</td><td>{dv.scale[0]} → 0 V · {dv.scale[1]} → {n(dv.scale[3])} V</td></tr>
          </tbody>
        </table>
        {#if spec.load}<p class="small muted">{t('Counted in: the divider on the board (220k + 100k) lies parallel to R2.')}</p>{/if}
      {:else}
        <div class="notice warn small">{own ? t('Enter R1 and R2, e.g. 1k, 2k2, 4.7k') : t('Enter the input voltage')}</div>
      {/if}
      {#each dv?.checks ?? [] as c, i (i)}<div class="notice small" class:err={c.level === 'error'} class:warn={c.level === 'warn'} class:info={c.level === 'note'}>{checkText(c)}</div>{/each}
      <div class="row"><span class="grow"></span><button class="flat" onclick={onclose}>{t('Cancel')}</button><button disabled={!dv} onclick={applyDiv}>{t('Apply')}</button></div>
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
  p {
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
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 6px;
  }
  .grid input,
  .grid select {
    min-width: 0;
    width: 100%;
  }
  .switch {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  table {
    border-collapse: collapse;
  }
  td {
    padding: 2px 12px 2px 0;
  }
  td:first-child {
    color: var(--text2);
  }
</style>
