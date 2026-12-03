// Kann dieser Browser hier per USB flashen? (Web Serial: Chrome/Edge, Firefox ab 2026, nur HTTPS/localhost,
// im eingebetteten Rahmen nur, wenn der Rahmen „serial“ erlaubt. Im HA-Ingress-Fenster ging es im Test
// 03.12. (HA 2026.12, Edge) direkt – „neuer Tab“ wird nur angeboten, wenn Web Serial dort wirklich fehlt.)
export interface UsbSupport {
  ok: boolean;
  /** Seite läuft in einem Rahmen ohne Web-Serial-Erlaubnis → in neuem Tab öffnen hilft */
  newTab?: boolean;
  reason?: string;
}

export function usbSupport(): UsbSupport {
  const inFrame = window.top !== window.self;
  const fp = (document as unknown as { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy;
  if (!window.isSecureContext) return { ok: false, reason: 'USB im Browser geht nur über HTTPS (oder localhost). Home Assistant z. B. über https://…ts.net oder Nabu Casa öffnen.' };
  if (!('serial' in navigator)) {
    if (inFrame) return { ok: false, newTab: true, reason: 'Im eingebetteten Fenster von Home Assistant ist USB gesperrt.' };
    return { ok: false, reason: 'Dieser Browser kann kein Web Serial. Chrome oder Edge verwenden – oder die Firmware herunterladen.' };
  }
  if (inFrame && fp && !fp.allowsFeature('serial')) return { ok: false, newTab: true, reason: 'Im eingebetteten Fenster von Home Assistant ist USB gesperrt.' };
  return { ok: true };
}

/** Gleiche Seite auf oberster Ebene öffnen (HA-Ingress-Adresse funktioniert auch im eigenen Tab). */
export function openTopLevel() {
  window.open(location.href, '_blank', 'noopener');
}
