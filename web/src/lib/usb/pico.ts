// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// RP2040/RP2350 (arduino-pico): 1200-Baud-Reset per Web Serial → Board startet als Laufwerk
// (BOOTSEL, „RPI-RP2“ bzw. „RP2350“) → .uf2 dort speichern.
// Warum nicht PICOBOOT per WebUSB: unter Windows braucht das einen eigenen Treiber (Zadig);
// das Laufwerk funktioniert ohne Installation auf jedem Rechner. Am Handy gibt es kein Laufwerk → dort
// PICOBOOT per WebUSB (picoboot.ts, A21).
import { sleep } from './serialio';
import { t } from '../i18n';

/** Laufendes arduino-pico-Programm in den BOOTSEL-Modus schicken (wie die Arduino-IDE). */
export async function touch1200(port: SerialPort) {
  try {
    await port.open({ baudRate: 1200 });
  } catch (e) {
    // Schon offen (anderes Programm/Tab) → echter Fehler. Sonst hat das Board oft schon beim
    // Setzen der 1200 Baud neu gestartet (Windows: „SetCommState“) – das ist der gewünschte Reset.
    if ((e as Error).name === 'InvalidStateError' || /access denied|zugriff/i.test((e as Error).message)) throw e;
    return;
  }
  await port.setSignals({ dataTerminalReady: false }).catch(() => undefined);
  await sleep(100);
  await port.close().catch(() => undefined);
}

/** Prüft, ob die Datei ein gültiges UF2 ist und zum Chip passt (Family-ID). */
export function uf2Family(data: Uint8Array): string | undefined {
  if (data.length < 512) return undefined;
  const names: Record<number, string> = { 0xe48bff56: 'rp2040', 0xe48bff59: 'rp2350-arm', 0xe48bff5a: 'rp2350-riscv', 0xe48bff57: 'absolute' };
  // RP2350-UF2 beginnen oft mit einem „absolute“-Block (Erratum E10) → ersten echten Block nehmen
  let first: string | undefined;
  for (let o = 0; o + 512 <= data.length; o += 512) {
    const v = new DataView(data.buffer, data.byteOffset + o, 512);
    if (v.getUint32(0, true) !== 0x0a324655 || v.getUint32(4, true) !== 0x9e5d5157) return first;
    const fam = v.getUint32(28, true);
    const n = names[fam] ?? fam.toString(16);
    first ??= n;
    if (fam !== 0xe48bff57) return n;
  }
  return first;
}

// ---------- Laufwerk merken (IndexedDB) ----------
type DirHandle = {
  name: string;
  queryPermission(o: unknown): Promise<string>;
  requestPermission(o: unknown): Promise<string>;
  getFileHandle(n: string, o?: { create?: boolean }): Promise<{ getFile(): Promise<File>; createWritable(): Promise<{ write(d: BufferSource): Promise<void>; close(): Promise<void> }> }>;
};
const DB = 'sketchyard';
function idb<T>(fn: (s: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode = 'readonly'): Promise<T | undefined> {
  return new Promise((res) => {
    const o = indexedDB.open(DB, 1);
    o.onupgradeneeded = () => o.result.createObjectStore('handles');
    o.onerror = () => res(undefined);
    o.onsuccess = () => {
      const r = fn(o.result.transaction('handles', mode).objectStore('handles'));
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(undefined);
    };
  });
}
const KEY = 'uf2-drive';

/** Familie aus INFO_UF2.TXT des Laufwerks („Board-ID: RP2350…“) gegen die Datei prüfen. */
async function checkDrive(dir: DirHandle, family?: string) {
  let info = '';
  try {
    info = await (await (await dir.getFileHandle('INFO_UF2.TXT')).getFile()).text();
  } catch {
    throw new Error(t('“{name}” is not a Pico drive (INFO_UF2.TXT missing) – choose the drive RPI-RP2 or RP2350.', { name: dir.name }));
  }
  const chip = /RP2350/i.test(info) ? 'rp2350' : /RP2040|RPI-RP2/i.test(info) ? 'rp2040' : '';
  if (chip && family && !family.startsWith(chip) && family !== 'absolute') throw new Error(t('Wrong board: the drive is an {chip}, the firmware is for {family}. Nothing was written.', { chip: chip.toUpperCase(), family }));
}

async function writeInto(dir: DirHandle, data: Uint8Array) {
  const f = await dir.getFileHandle('firmware.uf2', { create: true });
  const s = await f.createWritable();
  await s.write(data as BufferSource);
  await s.close().catch(() => undefined); // Board startet nach dem letzten Block selbst neu
}

/**
 * .uf2 aufs BOOTSEL-Laufwerk – muss aus einem Klick heraus aufgerufen werden.
 * 1. gemerktes Laufwerk (nur Erlaubnis bestätigen), 2. Ordner-Auswahl (Laufwerk wählen, wird
 * gemerkt), 3. Ausweg Speichern-Dialog. Gibt zurück, welcher Weg geklappt hat.
 */
export async function writeUf2(data: Uint8Array, family?: string, forceDialog = false): Promise<string> {
  const w = window as unknown as { showDirectoryPicker?: (o: unknown) => Promise<DirHandle> };
  const saved = forceDialog ? undefined : await idb<DirHandle>((s) => s.get(KEY) as IDBRequest<DirHandle>);
  if (saved) {
    try {
      if ((await saved.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await saved.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error(t('no permission'));
      await checkDrive(saved, family);
      await writeInto(saved, data);
      return t('remembered drive {name}', { name: saved.name });
    } catch (e) {
      if (/Falsches Board|Wrong board/.test((e as Error).message)) throw e;
      /* Laufwerk weg/anders → neu wählen */
    }
  }
  if (w.showDirectoryPicker) {
    let dir: DirHandle | null = null;
    try {
      dir = await w.showDirectoryPicker({ id: 'sketchyard-uf2-drive', mode: 'readwrite' });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e; // abgebrochen
      dir = null; // Browser verweigert den Laufwerks-Ordner → Speichern-Dialog
    }
    if (dir) {
      await checkDrive(dir, family);
      await writeInto(dir, data);
      await idb((s) => s.put(dir, KEY), 'readwrite');
      return t('drive {name} (remembered)', { name: dir.name });
    }
  }
  return t('save dialog: {how}', { how: await saveUf2(data) });
}

/** Wartet, bis der Pico wieder als serielle Schnittstelle da ist (neue Firmware läuft). */
export async function waitPortBack(ms = 20000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const ports = await navigator.serial.getPorts().catch(() => [] as SerialPort[]);
    if (ports.some((p) => p.getInfo().usbVendorId === 0x2e8a)) return true;
    await sleep(500);
  }
  return false;
}

/**
 * .uf2 auf das BOOTSEL-Laufwerk schreiben (File System Access API, Chrome/Edge).
 * Der Anwender wählt im Speichern-Dialog das Laufwerk RPI-RP2 / RP2350.
 */
export async function saveUf2(data: Uint8Array, suggestedName = 'firmware.uf2') {
  const w = window as unknown as {
    showSaveFilePicker?: (o: unknown) => Promise<{ createWritable(): Promise<{ write(d: BufferSource): Promise<void>; close(): Promise<void> }>; name: string }>;
  };
  if (!w.showSaveFilePicker) throw new Error(t('This browser cannot write to the drive directly – download the file and drag it onto RPI-RP2/RP2350.'));
  const h = await w.showSaveFilePicker({ suggestedName, id: 'sketchyard-uf2', types: [{ description: t('UF2 firmware'), accept: { 'application/octet-stream': ['.uf2'] } }] });
  const s = await h.createWritable();
  await s.write(data as BufferSource);
  // Das Board startet nach dem letzten Block selbst neu – das Schließen kann dann scheitern
  await s.close().catch(() => undefined);
  return h.name;
}
