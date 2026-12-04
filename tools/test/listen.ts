// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Passiv mitlesen (DTR/RTS aus, kein Reset auf NodeMCU-Schaltung). npx tsx tools/test/listen.ts COM17 12 [baud]
import { SerialPort } from 'serialport';
const p = new SerialPort({ path: process.argv[2], baudRate: Number(process.argv[4] ?? 115200), autoOpen: false, hupcl: false });
await new Promise<void>((r, j) => p.open((e) => (e ? j(e) : r())));
await new Promise<void>((r) => p.set({ dtr: false, rts: false }, () => r()));
let out = '';
p.on('data', (d: Buffer) => (out += d.toString('latin1')));
await new Promise((r) => setTimeout(r, Number(process.argv[3] ?? 10) * 1000));
console.log(out.slice(-1200) || '(keine Ausgabe)');
p.close(() => process.exit());
