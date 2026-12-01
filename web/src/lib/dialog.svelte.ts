// Dialoge (statt prompt/confirm): Namen eintippen bei geschützten Geräten, Eingaben.

export interface DialogReq {
  title: string;
  message?: string;
  /** Eingabefeld zeigen; mit `expect` muss genau dieser Text eingetippt werden */
  input?: { label: string; placeholder?: string; value?: string; expect?: string };
  ok?: string;
  danger?: boolean;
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
export function confirmProtected(device: string, action: string) {
  return ask({
    title: `${action}: geschütztes Gerät`,
    message: `„${device}“ ist als geschützt markiert (z. B. weil es Rollläden, Dach oder Heizung steuert). Ein Flash startet das Gerät neu. Zum Bestätigen den Gerätenamen eintippen.`,
    input: { label: 'Gerätename', placeholder: device, expect: device },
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
