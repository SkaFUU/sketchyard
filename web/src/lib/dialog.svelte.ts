// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Dialoge (statt prompt/confirm): Namen eintippen bei geschützten Geräten, Eingaben.

export interface DialogReq {
  title: string;
  message?: string;
  /** Eingabefeld zeigen; mit `expect` muss genau dieser Text eingetippt werden */
  input?: { label: string; placeholder?: string; value?: string; expect?: string };
  ok?: string;
  /** zweiter Knopf (z. B. „Verwerfen“), liefert 'alt' */
  alt?: string;
  danger?: boolean;
  /** Zusatz-Häkchen (z. B. „Projekt auch löschen“); angehakt muss `expect` eingetippt werden. `result` bekommt den Zustand bei OK. */
  check?: { label: string; inputLabel: string; expect: string; result: (on: boolean) => void };
  resolve: (v: string | null) => void;
}

export const dialog = $state<{ cur: DialogReq | null }>({ cur: null });

export function ask(o: Omit<DialogReq, 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => {
    dialog.cur?.resolve(null);
    dialog.cur = { ...o, resolve };
  });
}

/** Geschütztes Gerät: Name eintippen lassen. Liefert den Namen oder null (abgebrochen). */
import { t } from './i18n.svelte';

export function confirmProtected(device: string, action: string, check?: DialogReq['check']) {
  return ask({
    title: t('{action}: protected device', { action }),
    message: t('“{device}” is marked as protected (e.g. because it controls blinds, a roof or heating). Flashing restarts the device. Type the device name to confirm.', { device }),
    input: { label: t('Device name'), placeholder: device, expect: device },
    ok: action,
    danger: true,
    check,
  });
}

/** Projekt löschen: Namen eintippen. Liefert true bei OK. */
export async function confirmProjectDelete(project: string) {
  return (
    (await ask({
      title: t('Delete project'),
      message: t('Delete project “{name}” with all its files? This cannot be undone. Type the project name to confirm.', { name: project }),
      input: { label: t('Project name'), placeholder: project, expect: project },
      ok: t('Delete project'),
      danger: true,
    })) !== null
  );
}

export async function askText(title: string, label: string, value = '', message?: string) {
  return ask({ title, message, input: { label, value }, ok: 'OK' });
}

export async function confirmBox(title: string, message: string, ok = 'OK', danger = false) {
  return (await ask({ title, message, ok, danger })) !== null;
}
