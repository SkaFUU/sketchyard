// RP2040/RP2350 (arduino-pico): 1200-Baud-Reset per Web Serial → Board startet als Laufwerk
// (BOOTSEL, „RPI-RP2“ bzw. „RP2350“) → .uf2 dort speichern.
// Warum nicht PICOBOOT per WebUSB: unter Windows braucht das einen eigenen Treiber (Zadig);
// das Laufwerk funktioniert ohne Installation auf jedem Rechner.
import { sleep } from './serialio';

/** Laufendes arduino-pico-Programm in den BOOTSEL-Modus schicken (wie die Arduino-IDE). */
export async function touch1200(port: SerialPort) {
  await port.open({ baudRate: 1200 });
  await port.setSignals({ dataTerminalReady: false }).catch(() => undefined);
  await sleep(100);
  await port.close().catch(() => undefined);
}

/** Prüft, ob die Datei ein gültiges UF2 ist und zum Chip passt (Family-ID). */
export function uf2Family(data: Uint8Array): string | undefined {
  if (data.length < 512) return undefined;
  const v = new DataView(data.buffer, data.byteOffset, 512);
  if (v.getUint32(0, true) !== 0x0a324655 || v.getUint32(4, true) !== 0x9e5d5157) return undefined;
  const fam = v.getUint32(28, true);
  return ({ 0xe48bff56: 'rp2040', 0xe48bff59: 'rp2350-arm', 0xe48bff5a: 'rp2350-riscv', 0xe48bff57: 'absolute' } as Record<number, string>)[fam] ?? fam.toString(16);
}

/**
 * .uf2 auf das BOOTSEL-Laufwerk schreiben (File System Access API, Chrome/Edge).
 * Der Anwender wählt im Speichern-Dialog das Laufwerk RPI-RP2 / RP2350.
 */
export async function saveUf2(data: Uint8Array, suggestedName = 'firmware.uf2') {
  const w = window as unknown as {
    showSaveFilePicker?: (o: unknown) => Promise<{ createWritable(): Promise<{ write(d: BufferSource): Promise<void>; close(): Promise<void> }>; name: string }>;
  };
  if (!w.showSaveFilePicker) throw new Error('Dieser Browser kann nicht direkt auf das Laufwerk schreiben – Datei herunterladen und auf RPI-RP2/RP2350 ziehen.');
  const h = await w.showSaveFilePicker({ suggestedName, id: 'sketchyard-uf2', types: [{ description: 'UF2-Firmware', accept: { 'application/octet-stream': ['.uf2'] } }] });
  const s = await h.createWritable();
  await s.write(data as BufferSource);
  // Das Board startet nach dem letzten Block selbst neu – das Schließen kann dann scheitern
  await s.close().catch(() => undefined);
  return h.name;
}
