// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Kann dieser Browser hier per USB flashen? (Web Serial: Chrome/Edge, Firefox ab 2026, nur HTTPS/localhost,
// im eingebetteten Rahmen nur, wenn der Rahmen „serial“ erlaubt. Im HA-Ingress-Fenster ging es im Test
// 03.12. (HA 2026.12, Edge) direkt – „neuer Tab“ wird nur angeboten, wenn Web Serial dort wirklich fehlt.)
import { t } from '../i18n';

export interface UsbSupport {
  ok: boolean;
  /** Seite läuft in einem Rahmen ohne Web-Serial-Erlaubnis → in neuem Tab öffnen hilft */
  newTab?: boolean;
  reason?: string;
}

export function usbSupport(): UsbSupport {
  const inFrame = window.top !== window.self;
  const fp = (document as unknown as { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy;
  if (!window.isSecureContext) return { ok: false, reason: t('USB in the browser only works over HTTPS (or localhost). Open Home Assistant e.g. via https://…ts.net or Nabu Casa. With Docker: a reverse proxy with HTTPS in front, or the USB device plugged into the server (see Installation with Docker).') };
  if (!('serial' in navigator)) {
    if (inFrame) return { ok: false, newTab: true, reason: t('USB is blocked in the embedded Home Assistant window.') };
    return { ok: false, reason: t('This browser cannot do Web Serial. Use Chrome or Edge – or download the firmware.') };
  }
  if (inFrame && fp && !fp.allowsFeature('serial')) return { ok: false, newTab: true, reason: t('USB is blocked in the embedded Home Assistant window.') };
  return { ok: true };
}

/** Gleiche Seite auf oberster Ebene öffnen (HA-Ingress-Adresse funktioniert auch im eigenen Tab). */
export function openTopLevel() {
  window.open(location.href, '_blank', 'noopener');
}
