// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Monaco lokal gebündelt (kein CDN – muss offline und hinter HA-Ingress laufen)
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/yaml/register';
import 'monaco-editor/languages/definitions/markdown/register';
import 'monaco-editor/languages/definitions/ini/register';
// Vorschlagsliste + Schnipsel (im schlanken Editor-Kern nicht enthalten)
import 'monaco-editor/editor/contrib/suggest/browser/suggestController';
import 'monaco-editor/editor/contrib/snippet/browser/snippetController2';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';

import { registerSnippets } from './snippets';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };
registerSnippets(monaco);

const dark = matchMedia('(prefers-color-scheme: dark)');
export const themeName = () => (dark.matches ? 'vs-dark' : 'vs');
dark.addEventListener('change', () => monaco.editor.setTheme(themeName()));

export function langFor(path: string) {
  if (/\.(ino|pde|c|cc|cpp|cxx|h|hh|hpp|hxx|tpp|ipp|S)$/i.test(path)) return 'cpp';
  if (/\.ya?ml$/i.test(path)) return 'yaml';
  if (/\.md$/i.test(path)) return 'markdown';
  if (/\.(properties|ini|txt|cfg)$/i.test(path)) return 'ini';
  return 'plaintext';
}

export const baseOptions = {
  automaticLayout: true,
  minimap: { enabled: false },
  fontSize: 13,
  tabSize: 2,
  scrollBeyondLastLine: false,
  renderWhitespace: 'selection' as const,
};

export { monaco };
