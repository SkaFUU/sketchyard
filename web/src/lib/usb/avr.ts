// AVR (Nano, Uno, Mega) per Web Serial flashen – eigener schlanker STK500-Code:
//  stk500v1 = „arduino“-Protokoll (Optiboot, alter Nano-Bootloader)
//  stk500v2 = „wiring“ (Mega-2560-Bootloader)
import { SerialIO, sleep } from './serialio';
import type { Plan, FlashCallbacks } from './types';

// Signaturen bekannter Chips (zur Kontrolle „richtiges Board?“)
const SIGNATURES: Record<string, string> = {
  atmega328p: '1e950f',
  atmega328: '1e9514',
  atmega168: '1e9406',
  atmega168p: '1e940b',
  atmega2560: '1e9801',
  atmega1280: '1e9703',
  atmega1284p: '1e9705',
  atmega644p: '1e960a',
  atmega32u4: '1e9587',
};
const PAGE: Record<string, number> = { atmega2560: 256, atmega1280: 256, atmega1284p: 256, atmega644p: 256 };
const hex = (b: number[]) => b.map((x) => x.toString(16).padStart(2, '0')).join('');

/** Board per DTR/RTS zurücksetzen → Bootloader läuft kurz. */
async function resetBoard(io: SerialIO) {
  await io.signals(false, false);
  await sleep(250);
  await io.signals(true, true);
  await sleep(50);
  await io.drain(30);
}

export async function flashAvr(port: SerialPort, plan: Plan, files: Record<string, Uint8Array>, cb: FlashCallbacks) {
  const data = files[plan.files[0].file];
  const page = PAGE[plan.mcu] ?? 128;
  const io = new SerialIO(port);
  await io.open(plan.baud ?? 115200);
  try {
    cb.status('Board zurücksetzen, Bootloader suchen …');
    await resetBoard(io);
    if (plan.protocol === 'stk500v2') await v2(io, plan, data, page, cb);
    else await v1(io, plan, data, page, cb);
  } finally {
    await io.close();
  }
}

// ---------- STK500v1 ----------
async function v1(io: SerialIO, plan: Plan, data: Uint8Array, page: number, cb: FlashCallbacks) {
  const cmd = async (bytes: number[], answer = 0, timeout = 500) => {
    await io.write([...bytes, 0x20]);
    const ins = await io.read(1, timeout);
    if (ins[0] !== 0x14) throw new Error(`Bootloader antwortet nicht im STK500-Protokoll (0x${ins[0].toString(16)})`);
    const r = answer ? await io.read(answer, timeout) : [];
    const ok = await io.read(1, timeout);
    if (ok[0] !== 0x10) throw new Error('Bootloader meldet Fehler');
    return r;
  };
  // Synchronisieren: je Versuch EIN Sync-Befehl und lange auf die Antwort warten. Nicht nachschieben:
  // Optiboot startet bei einem Protokollfehler (z. B. halber Befehl beim Start) sofort das
  // Anwenderprogramm. Bleibt die Antwort aus → Board neu zurücksetzen.
  let synced = false;
  for (let i = 0; i < 5 && !synced; i++) {
    try {
      if (i) await resetBoard(io);
      await sleep(60);
      await io.drain(20);
      await cmd([0x30], 0, 600);
      await cmd([0x30], 0, 600); // zweiter Sync bestätigt, dass wir im Takt sind
      synced = true;
    } catch {
      /* nächster Versuch */
    }
  }
  if (!synced) throw new Error(`Kein Bootloader gefunden (${plan.baud} Baud). Richtige Schnittstelle? Bei altem Nano-Bootloader in der Definition „ATmega328P (Old Bootloader)“ wählen.`);
  cb.log('Bootloader gefunden');
  const sig = hex(await cmd([0x75], 3));
  const want = SIGNATURES[plan.mcu];
  cb.log(`Signatur ${sig}${want ? ` (erwartet ${want} für ${plan.mcu})` : ''}`);
  if (want && sig !== want) throw new Error(`Falsches Board: Chip-Signatur ${sig}, „${plan.device}“ ist ein ${plan.mcu}. Nichts geschrieben.`);
  await cmd([0x50]); // Programmiermodus
  let ext = -1;
  const loadAddr = async (byteAddr: number) => {
    const e = byteAddr >> 17;
    if (e !== ext && byteAddr >= 0x20000) {
      await cmd([0x56, 0x4d, 0x00, e, 0x00], 1); // erweiterte Adresse (> 128 KB)
      ext = e;
    }
    const w = (byteAddr >> 1) & 0xffff;
    await cmd([0x55, w & 0xff, w >> 8]);
  };
  const padded = padTo(data, page);
  cb.status('Schreibe …');
  for (let a = 0; a < padded.length; a += page) {
    await loadAddr(a);
    await cmd([0x64, page >> 8, page & 0xff, 0x46, ...padded.subarray(a, a + page)], 0, 1000);
    cb.progress(a + page, padded.length * 2);
  }
  cb.status('Prüfe …');
  for (let a = 0; a < padded.length; a += page) {
    await loadAddr(a);
    const got = await cmd([0x74, page >> 8, page & 0xff, 0x46], page, 1000);
    for (let i = 0; i < page; i++)
      if (got[i] !== padded[a + i]) throw new Error(`Prüfung fehlgeschlagen bei Adresse 0x${(a + i).toString(16)}`);
    cb.progress(padded.length + a + page, padded.length * 2);
  }
  await cmd([0x51]); // Programmiermodus verlassen → Programm startet
  cb.log(`${data.length} Bytes geschrieben und geprüft`);
}

// ---------- STK500v2 ----------
async function v2(io: SerialIO, plan: Plan, data: Uint8Array, page: number, cb: FlashCallbacks) {
  let seq = 0;
  const msg = async (body: number[], timeout = 1000): Promise<number[]> => {
    const s = seq++ & 0xff;
    const head = [0x1b, s, body.length >> 8, body.length & 0xff, 0x0e];
    let x = 0;
    for (const b of [...head, ...body]) x ^= b;
    await io.write([...head, ...body, x]);
    // Antwort: 1B seq lenHi lenLo 0E body… checksum
    for (;;) {
      const [b] = await io.read(1, timeout);
      if (b === 0x1b) break;
    }
    const [rs, lh, ll, tok] = await io.read(4, timeout);
    if (tok !== 0x0e || rs !== s) throw new Error('Bootloader antwortet nicht im STK500v2-Protokoll');
    const r = await io.read((lh << 8) | ll, timeout);
    await io.read(1, timeout);
    if (r[0] !== body[0] || r[1] !== 0x00) throw new Error(`Bootloader meldet Fehler bei Befehl 0x${body[0].toString(16)}`);
    return r;
  };
  let ok = false;
  for (let i = 0; i < 6 && !ok; i++) {
    try {
      await io.drain(10);
      const r = await msg([0x01], 300); // SIGN_ON
      cb.log(`Bootloader: ${String.fromCharCode(...r.slice(3))}`);
      ok = true;
    } catch {
      if (i === 2) await resetBoard(io);
    }
  }
  if (!ok) throw new Error(`Kein Bootloader gefunden (${plan.baud} Baud). Richtige Schnittstelle?`);
  await msg([0x10, 200, 100, 25, 32, 0, 0x53, 3, 0xac, 0x53, 0, 0]); // ENTER_PROGMODE
  const sig: number[] = [];
  for (let i = 0; i < 3; i++) sig.push((await msg([0x1b, 4, 0x30, 0, i, 0]))[2]); // READ_SIGNATURE
  const want = SIGNATURES[plan.mcu];
  cb.log(`Signatur ${hex(sig)}${want ? ` (erwartet ${want})` : ''}`);
  if (want && hex(sig) !== want) throw new Error(`Falsches Board: Chip-Signatur ${hex(sig)}, „${plan.device}“ ist ein ${plan.mcu}. Nichts geschrieben.`);
  const load = (byteAddr: number) => {
    const w = byteAddr >> 1;
    return msg([0x06, ((w >> 24) & 0xff) | 0x80, (w >> 16) & 0xff, (w >> 8) & 0xff, w & 0xff]);
  };
  const padded = padTo(data, page);
  cb.status('Schreibe …');
  for (let a = 0; a < padded.length; a += page) {
    await load(a);
    await msg([0x13, page >> 8, page & 0xff, 0xc1, 0x0a, 0x40, 0x4c, 0x20, 0, 0, ...padded.subarray(a, a + page)], 2000);
    cb.progress(a + page, padded.length * 2);
  }
  cb.status('Prüfe …');
  for (let a = 0; a < padded.length; a += page) {
    await load(a);
    const r = await msg([0x14, page >> 8, page & 0xff, 0x20], 2000);
    const got = r.slice(2, 2 + page);
    for (let i = 0; i < page; i++)
      if (got[i] !== padded[a + i]) throw new Error(`Prüfung fehlgeschlagen bei Adresse 0x${(a + i).toString(16)}`);
    cb.progress(padded.length + a + page, padded.length * 2);
  }
  await msg([0x11, 1, 1]); // LEAVE_PROGMODE
  cb.log(`${data.length} Bytes geschrieben und geprüft`);
}

function padTo(d: Uint8Array, page: number) {
  const n = Math.ceil(d.length / page) * page;
  const out = new Uint8Array(n).fill(0xff);
  out.set(d);
  return out;
}
