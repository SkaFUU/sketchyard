// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Code-Schnipsel im Editor (C++): Tippen von „ha“ schlägt „HA: … anlegen / einrichten“ vor.
// Anlegen = globale Zeile (über setup()), Einrichten = Zeilen für setup() nach node.begin().
// Der eingefügte Code ist immer Englisch (Bezeichner, Kommentare); nur die Beschriftung wird übersetzt.
import type * as Monaco from 'monaco-editor/editor/editor.api';
import { t } from './i18n.svelte';

interface Snip {
  label: () => string;
  doc: () => string;
  body: string;
}

const ent = (cls: string, what: string, key: string, setup: string[]): Snip[] => [
  {
    label: () => t('HA: create {what}', { what: t(what) }),
    doc: () => t('Global line above setup(): {cls}. Key only a–z, 0–9, _ (part of the unique_id).', { cls }),
    body: `${cls} \${1:${key}}("\${1}");`,
  },
  { label: () => t('HA: set up {what} (setup)', { what: t(what) }), doc: () => t('In setup() after node.begin().'), body: setup.join('\n') },
];

const SNIPS: Snip[] = [
  ...ent('HaSensor', 'sensor (measured value)', 'temperature', [
    '${1:temperature}.setName("${2:Temperature}");',
    '${1}.setDeviceClass("${3:temperature}");',
    '${1}.setUnit("${4:°C}");',
    '${1}.setStateClass("measurement");',
    '${1}.setPrecision(${5:1});',
    '// in loop(): ${1}.setValue(value);  – only sent when it changes',
  ]),
  ...ent('HaBinarySensor', 'on/off state', 'contact', ['${1:contact}.setName("${2:Contact}");', '${1}.setDeviceClass("${3:door}");', '// in loop(): ${1}.setState(digitalRead(PIN) == LOW);']),
  ...ent('HaSwitch', 'switch', 'relay', [
    '${1:relay}.setName("${2:Relay}");',
    '${1}.setRestore(true);  // after a restart, get the last state from the broker',
    '${1}.onCommand([](bool on, HaSwitch*) {',
    '  digitalWrite(${3:RELAY_PIN}, on ? HIGH : LOW);',
    '});',
  ]),
  ...ent('HaButton', 'button in HA', 'button', ['${1:button}.setName("${2:Button}");', '${1}.onCommand([](HaButton*) {', '  $0', '});']),
  ...ent('HaNumber', 'number setting', 'setpoint', [
    '${1:setpoint}.setName("${2:Setpoint}");',
    '${1}.setUnit("${3:°C}");',
    '${1}.setMin(${4:5});',
    '${1}.setMax(${5:30});',
    '${1}.setStep(${6:0.5});',
    '${1}.setMode(HaNumber::Box);',
    '${1}.setRestore(true);',
    '${1}.onCommand([](float value, HaNumber*) {',
    '  $0',
    '});',
  ]),
  ...ent('HaSelect', 'selection', 'mode', [
    '${1:mode}.setName("${2:Mode}");',
    '${1}.setOptions("${3:Off;Heat;Cool}");',
    '${1}.setCurrentState(0);',
    '${1}.onCommand([](int8_t index, HaSelect*) {',
    '  $0',
    '});',
  ]),
  ...ent('HaText', 'text', 'note', ['${1:note}.setName("${2:Note}");', '${1}.setMaxLength(${3:40});', '${1}.onCommand([](const char* text, HaText*) {', '  $0', '});']),
  ...ent('HaLight', 'light', 'light', ['${1:light}.setName("${2:Light}");', '${1}.onStateCommand([](bool on, HaLight*) {', '  $0', '});']),
  ...ent('HaCover', 'blind/gate', 'blind', [
    '${1:blind}.setName("${2:Blind}");',
    '${1}.setDeviceClass("${3:shutter}");',
    '${1}.onCommand([](HaCover::Command c, HaCover*) {',
    '  // c: HaCover::CmdOpen, CmdClose, CmdStop',
    '  $0',
    '});',
  ]),
  ...ent('HaClimate', 'heating/climate', 'heating', ['${1:heating}.setName("${2:Heating}");', '${1}.setModes("off;heat;auto");', '${1}.onTargetTemperatureCommand([](float target, HaClimate*) {', '  $0', '});']),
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
          label: s.label(),
          kind: monaco.languages.CompletionItemKind.Snippet,
          documentation: s.doc(),
          insertText: s.body,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          filterText: `ha ${s.label()}`,
          range,
        })),
      };
    },
  });
}
