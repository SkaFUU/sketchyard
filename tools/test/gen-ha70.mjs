// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Erzeugt einen Test-Sketch mit 70 HA-Entitäten (Mischung wie eine Wärmepumpe) für RAM/Flash-Zahlen.
//   node tools/test/gen-ha70.mjs <ordner> [--standalone N]   (standalone: SketchyardHA.h, N Entitäten, z. B. Mega)
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const sa = process.argv.indexOf('--standalone');
const total = sa > 0 ? Number(process.argv[sa + 1] ?? 15) : 70;
const mix = [
  ['HaSensor', 'sensor', 0.57],
  ['HaNumber', 'number', 0.17],
  ['HaSelect', 'select', 0.09],
  ['HaSwitch', 'switch', 0.09],
  ['HaBinarySensor', 'binary', 0.06],
  ['HaButton', 'button', 0.02],
];
const ents = [];
for (const [cls, pre, share] of mix) for (let i = 0; i < Math.max(1, Math.round(total * share)); i++) ents.push([cls, `${pre}_${i}`]);
ents.length = Math.min(ents.length, total);
for (let i = 0; ents.length < total; i++) ents.push(['HaSensor', `sensor_x${i}`]); // Rundung auffüllen
const decl = ents.map(([c, k]) => `${c} ${k}("${k}");`).join('\n');
const init = ents
  .map(([c, k], i) => {
    const s = [`  ${k}.setName("${k.replace('_', ' ')}");`];
    if (c === 'HaSensor') s.push(`  ${k}.setUnit("°C");`, `  ${k}.setDeviceClass("temperature");`, `  ${k}.setStateClass("measurement");`, `  ${k}.setPrecision(1);`);
    if (c === 'HaNumber') s.push(`  ${k}.setMin(0);`, `  ${k}.setMax(60);`, `  ${k}.setStep(0.5);`, `  ${k}.setEntityCategory(HaEntity::Config);`, `  ${k}.setCurrentState(${20 + (i % 10)});`);
    if (c === 'HaSelect') s.push(`  ${k}.setOptions("Aus;Heizen;Warmwasser;Heizen+WW");`, `  ${k}.setCurrentState(1);`);
    if (c === 'HaSwitch') s.push(`  ${k}.onCommand([](bool, HaSwitch*) {});`);
    return s.join('\n');
  })
  .join('\n');
const values = ents
  .filter(([c]) => c === 'HaSensor')
  .map(([, k], i) => `  ${k}.setValue(20.0f + ${i} * 0.1f + (millis() / 10000 % 10));`)
  .join('\n');
const head =
  sa > 0
    ? `#include <SPI.h>\n#include <Ethernet.h>\n#include <SketchyardHA.h>\nbyte mac[] = {0x02, 0x53, 0x59, 0, 0, 1};\nEthernetClient eth;\nSketchyardHA ha(eth, "mega_test", "Mega-Test");\n`
    : `#include "sketchyard_config.h"\n#include <Sketchyard.h>\nSketchyard node;\n`;
const setup = sa > 0 ? `  Ethernet.begin(mac);\n${init}\n  ha.begin(IPAddress(192, 168, 1, 10));` : `  node.begin();\n${init}`;
const loop = sa > 0 ? `  Ethernet.maintain();\n  ha.loop();` : `  node.loop();`;
const src = `// Erzeugt von tools/test/gen-ha70.mjs – ${total} Entitäten\n${head}\n${decl}\n\nvoid setup() {\n${setup}\n}\n\nvoid loop() {\n${loop}\n  static uint32_t t = 0;\n  if (millis() - t < 5000) return;\n  t = millis();\n${values}\n}\n`;
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, path.basename(dir) + '.ino'), src);
console.log(`${total} Entitäten → ${dir}`);
