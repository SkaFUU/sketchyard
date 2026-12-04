<!-- SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation) -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { monaco, themeName, baseOptions } from '../lib/monaco';

  // Einfacher Editor für eine Datei (YAML-Definition, secrets.yaml)
  let { value = $bindable(''), language = 'yaml', height = '420px', onsave }: { value: string; language?: string; height?: string; onsave?: () => void } = $props();
  let el: HTMLDivElement;
  let ed: monaco.editor.IStandaloneCodeEditor | undefined;

  onMount(() => {
    ed = monaco.editor.create(el, { ...baseOptions, value, language, theme: themeName() });
    ed.onDidChangeModelContent(() => (value = ed!.getValue()));
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onsave?.());
    return () => ed?.dispose();
  });
  $effect(() => {
    if (ed && value !== ed.getValue()) ed.setValue(value);
  });
</script>

<div class="box" bind:this={el} style="height:{height}"></div>

<style>
  .box {
    border: 1px solid var(--divider);
    border-radius: 8px;
    overflow: hidden;
  }
</style>
