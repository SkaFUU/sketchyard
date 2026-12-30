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
  /**
   * 0.26.1: zusätzliches, freiwilliges Passwortfeld (type=password, kein Autofill). Der Wert geht beim OK an
   * `set` (ungekürzt, nie gespeichert); leer = nichts eingegeben.
   */
  secret?: { label: string; set: (v: string) => void };
  /** 1.2: Haken, der beim OK an `set` geht. Eingeschaltet: Hinweis und andere Beschriftung des Passwortfelds. */
  check?: { label: string; hint?: string; secretLabel?: string; set: (on: boolean) => void };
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

export function confirmProtected(device: string, action: string, secret?: DialogReq['secret'], check?: DialogReq['check']) {
  return ask({
    secret,
    check,
    title: t('{action}: protected device', { action }),
    message: t('“{device}” is marked as protected (e.g. because it controls blinds, a roof or heating). Flashing restarts the device. Type the device name to confirm.', { device }),
    input: { label: t('Device name'), placeholder: device, expect: device },
    ok: action,
    danger: true,
  });
}

export async function askText(title: string, label: string, value = '', message?: string) {
  return ask({ title, message, input: { label, value }, ok: 'OK' });
}

export async function confirmBox(title: string, message: string, ok = 'OK', danger = false) {
  return (await ask({ title, message, ok, danger })) !== null;
}
