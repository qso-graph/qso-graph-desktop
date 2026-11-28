<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { Terminal } from '@xterm/xterm';
  import { FitAddon } from '@xterm/addon-fit';
  import { openTerminal, refuseTerminalEscapes, type TerminalScreenPort } from '../terminal-display.js';

  interface Props {
    name: string;
    visible: boolean;
    running: boolean;
    screenReader: boolean;
    scrollback: number;
    theme: 'light' | 'dark';
    onReady(screen: TerminalScreenPort | null): void;
    onInput(bytes: Uint8Array): void;
    onSize(cols: number, rows: number): void;
  }
  const { name, visible, running, screenReader, scrollback, theme, onReady, onInput, onSize }: Props = $props();
  let host: HTMLDivElement;
  let terminal = $state.raw<Terminal>();
  let fit: FitAddon;
  const encoder = new TextEncoder();
  const dark = { background: '#121820', foreground: '#edf2f8', cursor: '#edf2f8', selectionBackground: '#334966' };
  const light = { background: '#fafbfc', foreground: '#182334', cursor: '#182334', selectionBackground: '#d3e0ef' };

  function resize(): void {
    if (!terminal || !visible) return;
    const size = fit.proposeDimensions();
    if (!size) return;
    terminal.resize(Math.min(500, size.cols), Math.min(300, size.rows));
    terminal.refresh(0, terminal.rows - 1);
  }

  onMount(() => {
    const screen = new Terminal({ scrollback, screenReaderMode: screenReader, disableStdin: !running,
      theme: theme === 'dark' ? dark : light, fontFamily: 'monospace', fontSize: 13, minimumContrastRatio: 4.5,
      linkHandler: null, windowOptions: {} });
    fit = new FitAddon();
    screen.loadAddon(fit);
    refuseTerminalEscapes(screen.parser);
    const dispose = openTerminal(screen, host);
    terminal = screen;
    screen.onData(data => { if (running) onInput(encoder.encode(data)); });
    screen.onResize(({ cols, rows }) => onSize(cols, rows));
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    onReady({
      focus: () => screen.focus(), reset: () => screen.reset(),
      write: (bytes, done) => screen.write(bytes, done),
      size: () => ({ cols: screen.cols, rows: screen.rows })
    });
    return () => { onReady(null); observer.disconnect(); dispose(); };
  });

  $effect(() => { if (terminal) terminal.options.disableStdin = !running; });
  $effect(() => { if (terminal) terminal.options.screenReaderMode = screenReader; });
  $effect(() => {
    if (!terminal) return;
    terminal.options.theme = theme === 'dark' ? dark : light;
    if (visible) {
      resize();
      terminal.refresh(0, terminal.rows - 1);
    }
  });
</script>

<div class="terminal-screen" role="group" aria-label={name} data-terminal={name} hidden={!visible}
  style:--terminal-background={theme === 'dark' ? dark.background : light.background} bind:this={host}></div>

<style>
  .terminal-screen { flex: 1 1 0; min-width: 0; min-height: 0; overflow: hidden; background: var(--terminal-background); padding: 6px; }
  .terminal-screen[hidden] { display: none; }
</style>
