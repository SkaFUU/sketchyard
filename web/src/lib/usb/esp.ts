// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// ESP32/ESP8266 per Web Serial flashen (esptool-js, Espressif, Apache-2.0 – lokal gebündelt).
// Läuft auch in Node (Tests mit echtem Board über einen Web-Serial-Adapter).
import { ESPLoader, Transport } from 'esptool-js';
import type { Plan, FlashCallbacks } from './types';
import { t } from '../i18n';
import { md5Hex } from './md5';
import { reacquire } from './webusb';

// RTC-Watchdog je Chip (wie esptool.py „Hard resetting with RTC WDT“): Am eingebauten
// USB-Serial-JTAG (C3, S3, C6, H2) bleibt der Chip nach einem RTS-Reset sonst im Download-Modus.
const RTC_WDT: Record<string, { cfg0: number; cfg1: number; prot: number }> = {
  'ESP32-C3': { cfg0: 0x60008090, cfg1: 0x60008094, prot: 0x600080a8 },
  'ESP32-S3': { cfg0: 0x60008098, cfg1: 0x6000809c, prot: 0x600080b0 },
  'ESP32-C6': { cfg0: 0x600b1c00, cfg1: 0x600b1c04, prot: 0x600b1c18 },
  'ESP32-H2': { cfg0: 0x600b1c00, cfg1: 0x600b1c04, prot: 0x600b1c18 },
};

async function restart(loader: ESPLoader, chip: string, port: SerialPort) {
  const info = (port as unknown as { getInfo?: () => { usbVendorId?: number; usbProductId?: number } }).getInfo?.() ?? {};
  const usbJtag = info.usbVendorId === 0x303a && info.usbProductId === 0x1001;
  const w = RTC_WDT[chip.replace(/ .*$/, '')];
  if (usbJtag && w) {
    try {
      await loader.writeReg(w.prot, 0x50d83aa1); // entsperren
      await loader.writeReg(w.cfg1, 5000); // Zeit bis zum Reset
      await loader.writeReg(w.cfg0, (1 << 31) | (5 << 28) | (1 << 8) | 2); // einschalten, Reset des Systems
      await loader.writeReg(w.prot, 0);
    } catch {
      /* Chip startet schon neu – Antwort fehlt */
    }
    return;
  }
  // Klassische Auto-Reset-Schaltung (CH340/CP210x): EN über RTS pulsen, GPIO0 (DTR) dabei frei.
  // Eigener Impuls: esptool-js 0.7.1 „hard_reset“ setzt RTS nur zurück, ohne es vorher zu setzen.
  const t = loader.transport;
  await t.setDTR(false);
  await t.setRTS(true);
  await new Promise((r) => setTimeout(r, 120));
  await t.setRTS(false);
  await new Promise((r) => setTimeout(r, 50));
}

/** „ESP32-C3“ → „esp32c3“ (wie build.mcu in boards.txt) */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const noChip = (e: Error, plan: Plan) =>
  new Error(
    t('No ESP chip found ({error}). Right port chosen – is “{device}” a {mcu}? If so: hold the BOOT button, press RESET briefly, try again. Nothing was written.', { error: e.message, device: plan.device, mcu: plan.mcu.toUpperCase() }),
  );

export async function flashEsp(port: SerialPort, plan: Plan, files: Record<string, Uint8Array>, cb: FlashCallbacks): Promise<SerialPort> {
  let line = '';
  const terminal = {
    clean() {},
    writeLine: (s: string) => {
      cb.log(line + s);
      line = '';
    },
    write: (s: string) => {
      line += s;
    },
  };
  const make = (p: SerialPort) => {
    const transport = new Transport(p, false);
    return { transport, loader: new ESPLoader({ transport, baudrate: 460800, romBaudrate: 115200, terminal }) };
  };
  let { transport, loader } = make(port);
  try {
    cb.status(t('Connecting to the chip …'));
    let desc: string;
    try {
      desc = await loader.main();
    } catch (e1) {
      // A21: ein Neuversuch. Ein Board mit eigenem USB (C3/S3) meldet sich beim Reset in den Download-Modus
      // neu an – der erste Versuch läuft dann ins Leere, der zweite trifft den Chip (Test A18).
      cb.log(t('First connection attempt failed ({error}) – trying once more …', { error: (e1 as Error).message }));
      await transport.disconnect().catch(() => undefined);
      const again = await reacquire(port).catch(() => undefined);
      if (!again) throw noChip(e1 as Error, plan);
      port = again;
      ({ transport, loader } = make(port));
      try {
        desc = await loader.main();
      } catch (e2) {
        throw noChip(e2 as Error, plan);
      }
    }
    const name = loader.chip.CHIP_NAME;
    cb.log(t('Connected: {desc}', { desc }));
    // Falsches Board? (z. B. ESP32 angesteckt, Gerät ist ein ESP32-C3) → normal neu starten, nichts schreiben
    if (plan.mcu && norm(name) !== norm(plan.mcu)) {
      await restart(loader, name, port).catch(() => undefined);
      throw new Error(t('Wrong board: connected is {chip}, “{device}” is a {mcu}. Nothing was written, the board starts as before.', { chip: name, device: plan.device, mcu: plan.mcu.toUpperCase() }));
    }

    const fileArray: { data: Uint8Array; address: number }[] = [];
    for (const f of plan.files) {
      let address = f.offset ?? 0;
      if (f.role === 'bootloader') address = /^ESP32(-S2)?$/.test(name) ? 0x1000 : 0x0;
      fileArray.push({ data: files[f.file], address });
    }
    for (const e of plan.erase) fileArray.push({ data: new Uint8Array(e.size).fill(0xff), address: e.offset });
    fileArray.sort((a, b) => a.address - b.address);
    const total = fileArray.reduce((s, f) => s + f.data.length, 0);
    const done = fileArray.map(() => 0);
    cb.status(t('Writing …'));
    const verified = loader.IS_STUB;
    try {
      await loader.writeFlash({
        fileArray,
        flashMode: 'keep',
        flashFreq: 'keep',
        flashSize: 'keep',
        eraseAll: false,
        // Ohne Stub (ROM) nicht komprimieren: esptool-js 0.7.1 bricht den C3 sonst (A18)
        compress: verified,
        reportProgress: (i, written, size) => {
          done[i] = (written / size) * fileArray[i].data.length;
          cb.progress(Math.round(done.reduce((s, x) => s + x, 0)), total);
        },
        // esptool-js prüft nach jeder Datei die MD5 im Flash (Chip rechnet) gegen diese hier.
        // Nur mit Stub: ohne Stub (ROM, z. B. Secure Download Mode) liefert esptool-js 0.7.1 die
        // Chip-MD5 falsch umgewandelt (ASCII doppelt in Hex) – dann lieber ehrlich „nicht geprüft“.
        calculateMD5Hash: verified ? (image) => md5Hex(image) : undefined,
      });
    } catch (e) {
      if (/MD5/.test((e as Error).message)) throw new Error(t('Verification failed: the flash does not match the firmware file. Please flash again – until then the device may not start.'));
      throw e;
    }
    cb.log(verified ? t('Written and verified, restarting …') : t('Written (not verified), restarting …'));
    await restart(loader, name, port);
    return port; // nach einem Neuversuch ein anderes Objekt – für „WLAN einrichten“
  } finally {
    await transport.disconnect().catch(() => undefined);
  }
}
