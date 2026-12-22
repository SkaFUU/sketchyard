// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Bausteine der Pin-Tabelle aus den Modul-Manifesten des Servers (GET /api/modules, A22):
// Arten je Gruppe, Pins, I2C-Adressen, HA ja/nein, Verweise; für neue Module auch Titel, Hilfe,
// Felder (params) und Aufrufe. Texte und Formulare der eingebauten Arten bleiben in texts.ts/IoTable.
import { get } from './api';
import { lang } from './i18n.svelte';

export type Txt = { en: string; de: string };
export interface ModPin {
  key: string;
  role?: string;
  /** Gegenpin am Modul bei RX/TX (Standard TX/RX, MAX485: RO/DI) */
  peer?: string;
  need: 'in' | 'out' | 'adc' | 'i2c';
  share?: 'i2c' | 'ow';
  cap?: 'pwm' | 'irq';
  required?: boolean;
}
export interface ModParam {
  type: 'int' | 'number' | 'enum' | 'bool' | 'text' | 'host';
  required?: boolean;
  min?: number;
  max?: number;
  values?: string[];
  /** Standardwert aus dem Konstruktor (Platzhalter im Feld) */
  default?: number;
  title?: Txt;
  help?: Txt;
}
export interface ExtPin {
  n: number;
  label: string;
  pwm?: true;
  adc?: true;
  adcOnly?: true;
}
export interface WebModule {
  id: string;
  title: Txt;
  help?: Txt;
  group: 'basic' | 'sensor' | 'hardware';
  /** net = Zeile ohne Pin, braucht Netzwerk (z. B. Modbus TCP) */
  check: 'basic' | 'sensor' | 'kind' | 'net';
  ha: boolean;
  /** Zahlenwert in HA (HaSensor): Totband/Mindestabstand möglich (A33) */
  sensor?: true;
  switch?: boolean;
  /** Zeile kann einen Expander-Kanal statt GPIO nutzen */
  onExp?: boolean;
  /** Port-Expander: Anzahl Kanäle */
  expander?: number;
  /** nur am Erweiterungsboard (A34) statt GPIO: PWM, Analog */
  onExt?: boolean;
  /** nur am Erweiterungsboard (Servo, DS18B20, Schrittmotor, LED-Streifen): alle Pins sind Kanäle */
  extOnly?: boolean;
  /** Erweiterungsboard (sy_ext): Pins je Board-Art (Kanal = Arduino-Pin, Link-Pins fehlen) */
  ext?: Record<string, { title: string; pins: ExtPin[] }>;
  pins: ModPin[];
  addresses?: number[];
  refs?: ('power' | 'button')[];
  params?: Record<string, ModParam>;
  calls?: { code: string; text: Txt; action?: boolean }[];
  /** eigenes Modul aus DATA/modules (A23); 'bundled' = mit Sketchyard geliefert */
  own?: true | 'bundled';
  /** nur auf diesen Board-Familien (fehlt = alle) */
  families?: string[];
  /** Grundfelder, die das Modul nutzt (interval_ms, unit, precision) */
  core?: ('interval_ms' | 'unit' | 'precision')[];
}

let list = $state<WebModule[]>([]);
let loading: Promise<void> | null = null;

/** Einmal laden (weitere Aufrufe warten auf dasselbe Ergebnis); bei Fehler beim nächsten Aufruf neu. */
export function loadModules(): Promise<void> {
  loading ??= get<WebModule[]>('api/modules').then(
    (l) => void (list = l),
    () => void (loading = null),
  );
  return loading;
}

/** Nach Änderung der eigenen Module (Einstellungen → Module) neu laden */
export function reloadModules(): Promise<void> {
  loading = null;
  return loadModules();
}

export const modules = {
  get list() {
    return list;
  },
};
export const modOf = (id: string) => list.find((m) => m.id === id);
/** Arten einer Gruppe in Manifest-Reihenfolge */
export const groupIds = (g: WebModule['group']) => list.filter((m) => m.group === g).map((m) => m.id);
/** Art am I2C-Bus (SDA = pin, SCL = pin2) */
export const isI2c = (id: string) => !!modOf(id)?.pins.some((p) => p.share === 'i2c');
export const i2cAddr = (id: string) => modOf(id)?.addresses ?? [];
/** Zusatz-Pins (pins.*) als Namen ohne „pins.“ */
export const extraPins = (id: string) => (modOf(id)?.pins ?? []).filter((p) => p.key.startsWith('pins.')).map((p) => p.key.slice(5));
export const pinSpec = (id: string, key: string) => modOf(id)?.pins.find((p) => p.key === key);
/** Zeile ohne Pin (Art holt ihre Werte übers Netz) */
export const isPinless = (id: string) => modOf(id)?.check === 'net';
export const hasHa = (id: string) => !!modOf(id)?.ha;
export const refsOf = (id: string) => modOf(id)?.refs ?? [];
/** Text in der Sprache der Oberfläche */
export const txt = (v: Txt | undefined) => (v ? (lang() === 'de' ? v.de : v.en) : '');
