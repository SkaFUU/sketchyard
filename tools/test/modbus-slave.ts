// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Kleiner Modbus-TCP-Slave nur für Tests (A23 modbus_tcp). Läuft nur, solange der Test läuft.
//   npx tsx tools/test/modbus-slave.ts                       → 127.0.0.1:1502
//   npx tsx tools/test/modbus-slave.ts --bind 192.168.x.y    → im LAN erreichbar (HW-Test, danach beenden)
//   npx tsx tools/test/modbus-slave.ts --selftest            → prüft sich selbst und endet
// Werte (Adresse = Register-Nr. ab 0, so wie in der Pin-Tabelle eingetragen):
//   Holding 0 u16 = 1234 · 1 s16 = -2 · 2–3 s32 = 100000 · 4–5 float = 21.5 · 6–7 float cdab = 21.5
//   Holding 10 u16 = Zähler, +1 je Sekunde (zeigt in HA, dass gelesen wird)
//   Input 0 u16 = 42 · Coil 0 = an, Coil 1 = aus · Discrete 0 = an
import net from 'node:net';

export interface SlaveData {
  holding: Map<number, number>;
  input: Map<number, number>;
  coils: Map<number, boolean>;
  discrete: Map<number, boolean>;
}

export function demoData(): SlaveData {
  const f = Buffer.alloc(4);
  f.writeFloatBE(21.5);
  const hi = f.readUInt16BE(0), lo = f.readUInt16BE(2);
  return {
    holding: new Map([[0, 1234], [1, 0xfffe], [2, 0x0001], [3, 0x86a0], [4, hi], [5, lo], [6, lo], [7, hi], [10, 0]]),
    input: new Map([[0, 42]]),
    coils: new Map([[0, true], [1, false]]),
    discrete: new Map([[0, true]]),
  };
}

/** Eine Anfrage (12 Bytes ADU) → Antwort. Nur FC1–4; alles andere = Ausnahme 01. */
export function answer(d: SlaveData, q: Buffer): Buffer {
  const tid = q.readUInt16BE(0), unit = q[6], fc = q[7];
  const addr = q.readUInt16BE(8), qty = q.readUInt16BE(10);
  let pdu: Buffer;
  if (fc === 3 || fc === 4) {
    if (qty < 1 || qty > 125) pdu = Buffer.from([fc | 0x80, 3]);
    else {
      const m = fc === 3 ? d.holding : d.input;
      pdu = Buffer.alloc(2 + qty * 2);
      pdu[0] = fc;
      pdu[1] = qty * 2;
      for (let i = 0; i < qty; i++) pdu.writeUInt16BE(m.get(addr + i) ?? 0, 2 + i * 2);
    }
  } else if (fc === 1 || fc === 2) {
    if (qty < 1 || qty > 2000) pdu = Buffer.from([fc | 0x80, 3]);
    else {
      const m = fc === 1 ? d.coils : d.discrete;
      const nb = Math.ceil(qty / 8);
      pdu = Buffer.alloc(2 + nb);
      pdu[0] = fc;
      pdu[1] = nb;
      for (let i = 0; i < qty; i++) if (m.get(addr + i)) pdu[2 + (i >> 3)] |= 1 << (i & 7);
    }
  } else pdu = Buffer.from([fc | 0x80, 1]);
  const h = Buffer.alloc(7);
  h.writeUInt16BE(tid, 0);
  h.writeUInt16BE(0, 2);
  h.writeUInt16BE(pdu.length + 1, 4);
  h[6] = unit;
  return Buffer.concat([h, pdu]);
}

export function startSlave(d: SlaveData, host: string, port: number, log = false): Promise<net.Server> {
  const srv = net.createServer((sock) => {
    if (log) console.log(`verbunden: ${sock.remoteAddress}`);
    let buf = Buffer.alloc(0);
    sock.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      while (buf.length >= 7) {
        const len = buf.readUInt16BE(4);
        if (buf.length < 6 + len) break;
        const q = buf.subarray(0, 6 + len);
        buf = buf.subarray(6 + len);
        if (q.length !== 12) { sock.destroy(); return; }
        sock.write(answer(d, q));
      }
    });
    sock.on('error', () => {});
    sock.on('close', () => log && console.log(`getrennt: ${sock.remoteAddress}`));
  });
  return new Promise((res, rej) => {
    srv.once('error', rej);
    srv.listen(port, host, () => res(srv));
  });
}

function request(port: number, tid: number, unit: number, fc: number, addr: number, qty: number): Promise<Buffer> {
  return new Promise((res, rej) => {
    const s = net.connect(port, '127.0.0.1');
    const q = Buffer.alloc(12);
    q.writeUInt16BE(tid, 0);
    q.writeUInt16BE(6, 4);
    q[6] = unit;
    q[7] = fc;
    q.writeUInt16BE(addr, 8);
    q.writeUInt16BE(qty, 10);
    s.once('connect', () => s.write(q));
    s.once('data', (b) => { s.end(); res(b); });
    s.once('error', rej);
  });
}

async function selftest() {
  const d = demoData();
  const srv = await startSlave(d, '127.0.0.1', 0);
  const port = (srv.address() as net.AddressInfo).port;
  let bad = 0;
  const ok = (c: boolean, what: string) => { if (!c) { bad++; console.log('FEHLER: ' + what); } };
  let r = await request(port, 7, 3, 3, 0, 8);
  ok(r.readUInt16BE(0) === 7 && r[6] === 3 && r[7] === 3 && r[8] === 16, 'Kopf FC3');
  ok(r.readUInt16BE(9) === 1234 && r.readInt16BE(11) === -2 && r.readInt32BE(13) === 100000, 'u16/s16/s32');
  ok(r.readFloatBE(17) === 21.5, 'float');
  ok(Buffer.from([r[23], r[24], r[21], r[22]]).readFloatBE(0) === 21.5, 'float cdab');
  r = await request(port, 8, 1, 4, 0, 1);
  ok(r[7] === 4 && r.readUInt16BE(9) === 42, 'Input FC4');
  r = await request(port, 9, 1, 1, 0, 2);
  ok(r[7] === 1 && r[8] === 1 && r[9] === 0b01, 'Coils FC1');
  r = await request(port, 10, 1, 2, 0, 1);
  ok(r[7] === 2 && r[9] === 1, 'Discrete FC2');
  r = await request(port, 11, 1, 6, 0, 1);
  ok(r[7] === 0x86 && r[8] === 1, 'Schreiben = Ausnahme 01 (nur lesen)');
  srv.close();
  console.log(bad ? `${bad} Fehler` : 'modbus-slave: alles ok');
  process.exit(bad ? 1 : 0);
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop()!);
if (isMain) {
  const a = process.argv.slice(2);
  const opt = (n: string, def: string) => { const i = a.indexOf(n); return i >= 0 && a[i + 1] ? a[i + 1] : def; };
  if (a.includes('--selftest')) await selftest();
  else {
    const host = opt('--bind', '127.0.0.1'), port = Number(opt('--port', '1502'));
    const d = demoData();
    setInterval(() => d.holding.set(10, ((d.holding.get(10) ?? 0) + 1) & 0xffff), 1000);
    await startSlave(d, host, port, true);
    console.log(`Modbus-TCP-Test-Slave auf ${host}:${port} (nur lesen, Strg+C beendet)`);
  }
}
