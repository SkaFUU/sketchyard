// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Test: ESP32 per RTS/DTR neu starten und Ausgabe mitlesen. npx tsx tools/test/reset-probe.ts COM12 [sekunden]
import { NodeSerialPort } from './webserial-node';
const port = await NodeSerialPort.find(process.argv[2]);
await port.open({ baudRate: 115200 });
console.log('Info', port.getInfo());
await port.setSignals({ dataTerminalReady: false, requestToSend: true });
await new Promise((r) => setTimeout(r, 100));
await port.setSignals({ dataTerminalReady: false, requestToSend: false });
const reader = port.readable!.getReader();
const end = Date.now() + Number(process.argv[3] ?? 8) * 1000;
let out = '';
while (Date.now() < end) {
  const r = await Promise.race([reader.read(), new Promise<null>((res) => setTimeout(() => res(null), 500))]);
  if (r && !r.done) out += Buffer.from(r.value).toString('latin1');
}
console.log(out.slice(-1500) || '(keine Ausgabe)');
reader.releaseLock();
await port.close();
process.exit();
