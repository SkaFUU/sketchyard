// Code-Schnipsel im Editor (C++): Tippen von „ha“ schlägt „HA: … anlegen / einrichten“ vor.
// Anlegen = globale Zeile (über setup()), Einrichten = Zeilen für setup() nach node.begin().
import type * as Monaco from 'monaco-editor/editor/editor.api';

interface Snip {
  label: string;
  doc: string;
  body: string;
}

const ent = (cls: string, what: string, key: string, setup: string[]): Snip[] => [
  { label: `HA: ${what} anlegen`, doc: `Globale Zeile über setup(): ${cls}. Schlüssel nur a–z, 0–9, _ (Teil der unique_id).`, body: `${cls} \${1:${key}}("\${1}");` },
  { label: `HA: ${what} einrichten (setup)`, doc: `In setup() nach node.begin().`, body: setup.join('\n') },
];

const SNIPS: Snip[] = [
  ...ent('HaSensor', 'Sensor (Messwert)', 'temperatur', [
    '${1:temperatur}.setName("${2:Temperatur}");',
    '${1}.setDeviceClass("${3:temperature}");',
    '${1}.setUnit("${4:°C}");',
    '${1}.setStateClass("measurement");',
    '${1}.setPrecision(${5:1});',
    '// im loop(): ${1}.setValue(wert);  – gesendet wird nur bei Änderung',
  ]),
  ...ent('HaBinarySensor', 'Meldung an/aus', 'kontakt', ['${1:kontakt}.setName("${2:Kontakt}");', '${1}.setDeviceClass("${3:door}");', '// im loop(): ${1}.setState(digitalRead(PIN) == LOW);']),
  ...ent('HaSwitch', 'Schalter', 'relais', [
    '${1:relais}.setName("${2:Relais}");',
    '${1}.setRestore(true);  // nach Neustart letzten Zustand vom Broker holen',
    '${1}.onCommand([](bool an, HaSwitch*) {',
    '  digitalWrite(${3:RELAIS_PIN}, an ? HIGH : LOW);',
    '});',
  ]),
  ...ent('HaButton', 'Taster in HA', 'taster', ['${1:taster}.setName("${2:Taster}");', '${1}.onCommand([](HaButton*) {', '  $0', '});']),
  ...ent('HaNumber', 'Zahl einstellen', 'sollwert', [
    '${1:sollwert}.setName("${2:Sollwert}");',
    '${1}.setUnit("${3:°C}");',
    '${1}.setMin(${4:5});',
    '${1}.setMax(${5:30});',
    '${1}.setStep(${6:0.5});',
    '${1}.setMode(HaNumber::Box);',
    '${1}.setRestore(true);',
    '${1}.onCommand([](float wert, HaNumber*) {',
    '  $0',
    '});',
  ]),
  ...ent('HaSelect', 'Auswahl', 'betriebsart', [
    '${1:betriebsart}.setName("${2:Betriebsart}");',
    '${1}.setOptions("${3:Aus;Heizen;Kühlen}");',
    '${1}.setCurrentState(0);',
    '${1}.onCommand([](int8_t index, HaSelect*) {',
    '  $0',
    '});',
  ]),
  ...ent('HaText', 'Text', 'notiz', ['${1:notiz}.setName("${2:Notiz}");', '${1}.setMaxLength(${3:40});', '${1}.onCommand([](const char* text, HaText*) {', '  $0', '});']),
  ...ent('HaLight', 'Licht', 'licht', ['${1:licht}.setName("${2:Licht}");', '${1}.onStateCommand([](bool an, HaLight*) {', '  $0', '});']),
  ...ent('HaCover', 'Rollladen/Tor', 'rollladen', [
    '${1:rollladen}.setName("${2:Rollladen}");',
    '${1}.setDeviceClass("${3:shutter}");',
    '${1}.onCommand([](HaCover::Command c, HaCover*) {',
    '  // c: HaCover::CmdOpen, CmdClose, CmdStop',
    '  $0',
    '});',
  ]),
  ...ent('HaClimate', 'Heizung/Klima', 'heizung', ['${1:heizung}.setName("${2:Heizung}");', '${1}.setModes("off;heat;auto");', '${1}.onTargetTemperatureCommand([](float soll, HaClimate*) {', '  $0', '});']),
];

let done = false;
export function registerSnippets(monaco: typeof Monaco) {
  if (done) return;
  done = true;
  monaco.languages.registerCompletionItemProvider('cpp', {
    provideCompletionItems(model, pos) {
      const w = model.getWordUntilPosition(pos);
      const range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn };
      return {
        suggestions: SNIPS.map((s) => ({
          label: s.label,
          kind: monaco.languages.CompletionItemKind.Snippet,
          documentation: s.doc,
          insertText: s.body,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          filterText: `ha ${s.label}`,
          range,
        })),
      };
    },
  });
}
