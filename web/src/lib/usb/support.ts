// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Kann dieser Browser hier per USB flashen? (Web Serial: Chrome/Edge, Firefox ab 2026, nur HTTPS/localhost,
// im eingebetteten Rahmen nur, wenn der Rahmen „serial“ erlaubt. Im HA-Ingress-Fenster ging es im Test
// 03.12. (HA 2026.12, Edge) direkt – „neuer Tab“ wird nur angeboten, wenn Web Serial dort wirklich fehlt.)
// A21: Am Handy (Chrome für Android) zeigt Web Serial keine USB-Boards (Test A18) → dort WebUSB.
import { t } from '../i18n';

export type UsbMode = 'serial' | 'webusb';

export interface UsbSupport {
  ok: boolean;
  /** serial = Web Serial (PC), webusb = WebUSB (Handy) */
  mode?: UsbMode;
  /** Seite läuft in einem Rahmen ohne USB-Erlaubnis → in neuem Tab öffnen hilft */
  newTab?: boolean;
  reason?: string;
}

type Env = {
  secure: boolean;
  inFrame: boolean;
  serial: boolean;
  usb: boolean;
  android: boolean;
  allows?: (f: string) => boolean;
};

function env(): Env {
  const nav = navigator as unknown as { userAgentData?: { mobile?: boolean; platform?: string } };
  const fp = (document as unknown as { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy;
  return {
    secure: window.isSecureContext,
    inFrame: window.top !== window.self,
    serial: 'serial' in navigator,
    usb: 'usb' in navigator,
    android: nav.userAgentData?.platform === 'Android' || /Android/i.test(navigator.userAgent),
    allows: fp ? (f) => fp.allowsFeature(f) : undefined,
  };
}

/** Entscheidung ohne Browser-Zugriff (testbar) */
export function decideUsb(e: Env): UsbSupport {
  if (!e.secure)
    return {
      ok: false,
      reason: e.android
        ? t('Flashing from the phone only works over HTTPS. Open Home Assistant via its HTTPS address (Nabu Casa, own certificate or Tailscale https://…ts.net) – with Docker: a reverse proxy with HTTPS (e.g. Caddy) in front of Sketchyard.')
        : t('USB in the browser only works over HTTPS (or localhost). Open Home Assistant e.g. via https://…ts.net or Nabu Casa. With Docker: a reverse proxy with HTTPS in front, or the USB device plugged into the server (see Installation with Docker).'),
    };
  // Android: Web Serial gibt es dort zwar, es findet aber keine USB-Boards → WebUSB
  const mode: UsbMode | undefined = e.android ? (e.usb ? 'webusb' : undefined) : e.serial ? 'serial' : e.usb ? 'webusb' : undefined;
  if (!mode) {
    if (e.inFrame) return { ok: false, newTab: true, reason: t('USB is blocked in the embedded Home Assistant window.') };
    return { ok: false, reason: e.android ? t('This browser cannot flash via USB. On the phone use Chrome for Android – or download the firmware.') : t('This browser cannot do Web Serial. Use Chrome or Edge – or download the firmware.') };
  }
  if (e.inFrame && e.allows && !e.allows(mode === 'serial' ? 'serial' : 'usb')) return { ok: false, newTab: true, reason: t('USB is blocked in the embedded Home Assistant window.') };
  return { ok: true, mode };
}

export function usbSupport(): UsbSupport {
  return decideUsb(env());
}

/** Gleiche Seite auf oberster Ebene öffnen (HA-Ingress-Adresse funktioniert auch im eigenen Tab). */
export function openTopLevel() {
  window.open(location.href, '_blank', 'noopener');
}
