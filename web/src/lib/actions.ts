// Gerätaktionen, überall gleich: Bauen, per OTA/USB flashen – mit Schutz-Bestätigung.
import { enc, fwDate, post } from './api';
import { confirmBox, confirmProtected } from './dialog.svelte';
import { tryDo } from './toast.svelte';

export interface DevRef {
  name: string;
  host?: string;
  protected: boolean;
}
export interface FwRef {
  id: string;
  version?: string;
}

const what = (fw?: FwRef) => (fw ? `Firmware vom ${fwDate(fw.id)}${fw.version ? ` (v${fw.version})` : ''}` : 'die neueste Firmware');

export async function buildDevice(name: string) {
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(name)}/build`)))?.job;
}

/** Bestätigung holen: geschützt → Namen eintippen, sonst einfache Rückfrage. undefined = abgebrochen. */
async function confirmFlash(d: DevRef, title: string, text: string): Promise<{ confirm?: string } | undefined> {
  if (d.protected) {
    const n = await confirmProtected(d.name, title);
    return n === null ? undefined : { confirm: n };
  }
  return (await confirmBox(title, text, 'Flashen')) ? {} : undefined;
}

export async function flashOta(d: DevRef, fw?: FwRef) {
  const c = await confirmFlash(d, 'Per OTA flashen', `${what(fw)} per OTA auf „${d.name}“ (${d.host}) flashen? Das Gerät startet danach neu.`);
  if (!c) return;
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/flash`, { firmware: fw?.id, ...c })))?.job;
}

export async function flashUsb(d: DevRef, port: string, fw?: FwRef) {
  const c = await confirmFlash(d, 'Per USB flashen', `${what(fw)} per USB (${port}) auf „${d.name}“ flashen?`);
  if (!c) return;
  localStorage.setItem(`sketchyard.usb.${d.name}`, port);
  return (await tryDo(() => post<{ job: string }>(`api/devices/${enc(d.name)}/usb-flash`, { port, firmware: fw?.id, ...c })))?.job;
}
