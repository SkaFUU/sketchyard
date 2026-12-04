// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// AVR-Bootloader auf Byte-Ebene prüfen: Reset, dann STK_GET_SYNC senden und alles mitschreiben.
// npx tsx tools/test/stk-probe.ts COM18 115200
import { NodeSerialPort } from './webserial-node';
import { SerialIO, sleep } from '../../web/src/lib/usb/serialio';
const port = await NodeSerialPort.find(process.argv[2]);
const io = new SerialIO(port as unknown as SerialPort);
await io.open(Number(process.argv[3] ?? 115200));
await io.signals(false, false);
await sleep(250);
await io.signals(true, true);
await sleep(50);
const got: string[] = [];
for (let i = 0; i < 12; i++) {
  await io.write([0x30, 0x20]);
  try {
    const b = await io.read(1, 150);
    got.push(`${i}:${b[0].toString(16)}`);
    try {
      for (;;) got.push((await io.read(1, 20))[0].toString(16));
    } catch {
      /* nichts mehr */
    }
  } catch {
    got.push(`${i}:-`);
  }
}
console.log(got.join(' '));
await io.close();
process.exit();
