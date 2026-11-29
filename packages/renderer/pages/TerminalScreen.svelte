<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { Terminal } from '@xterm/xterm';
  import { FitAddon } from '@xterm/addon-fit';
  import { openTerminal, refuseTerminalEscapes, terminalSizing, type TerminalScreenPort, type TerminalSizeCommand } from '../terminal-display.js';

  interface Props {
    id: string;
    run: number;
    name: string;
    visible: boolean;
    running: boolean;
    screenReader: boolean;
    scrollback: number;
    testMode: boolean;
    webgl: boolean;
    theme: 'light' | 'dark';
    onReady(screen: TerminalScreenPort | null): void;
    onInput(bytes: Uint8Array): void;
    onSize(command: TerminalSizeCommand): void;
  }
  const { id, run, name, visible, running, screenReader, scrollback, testMode, webgl, theme, onReady, onInput, onSize }: Props = $props();
  let host: HTMLDivElement;
  let terminal = $state.raw<Terminal>();
  let sizing: ReturnType<typeof terminalSizing>;
  const encoder = new TextEncoder();
  const dark = { background: '#121820', foreground: '#edf2f8', cursor: '#edf2f8', selectionBackground: '#334966' };
  const light = { background: '#fafbfc', foreground: '#182334', cursor: '#182334', selectionBackground: '#d3e0ef' };

  onMount(() => {
    const screen = new Terminal({ scrollback, screenReaderMode: screenReader, disableStdin: !running,
      theme: theme === 'dark' ? dark : light, fontFamily: 'monospace', fontSize: 13, minimumContrastRatio: 4.5,
      linkHandler: null, windowOptions: {} });
    const fit = new FitAddon();
    screen.loadAddon(fit);
    sizing = terminalSizing(id, screen, () => visible && host.clientHeight && host.clientWidth
      ? fit.proposeDimensions() : undefined, () => run, onSize);
    // ConPTY can apply a program's window resize before forwarding it. Tell
    // it the panel's own size once per output piece, even on a hidden tab.
    let restoreSize = false;
    refuseTerminalEscapes(screen, window.callsigns?.platform === 'win32' ? () => { restoreSize = true; } : undefined);
    const dispose = openTerminal(screen, host, webgl);
    if (testMode) {
      Object.defineProperty(host, 'qgTerminalVisibleText', { value: () => {
        const buffer = screen.buffer.active;
        return Array.from({ length: screen.rows }, (_, row) =>
          buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '').join('\n');
      } });
      screen.onRender(() => host.dispatchEvent(new Event('qg-terminal-render')));
    }
    terminal = screen;
    screen.onData(data => { if (running) onInput(encoder.encode(data)); });
    const observer = new ResizeObserver(sizing.fit);
    observer.observe(host);
    sizing.fit();
    onReady({
      focus: () => screen.focus(), reset: () => screen.reset(),
      measure: sizing.measure,
      start: sizing.start,
      write: (bytes, done) => screen.write(bytes, () => {
        if (restoreSize) { restoreSize = false; sizing.report(); }
        done();
      })
    });
    return () => { onReady(null); observer.disconnect(); dispose(); };
  });

  // Fits can occur while the start reply is in flight. Publish the latest
  // measured grid as soon as the broker assigns this run its generation.
  $effect(() => { if (terminal && run) untrack(sizing.report); });
  $effect(() => { if (terminal) terminal.options.disableStdin = !running; });
  $effect(() => { if (terminal) terminal.options.screenReaderMode = screenReader; });
  $effect(() => {
    if (!terminal) return;
    terminal.options.theme = theme === 'dark' ? dark : light;
    if (visible) untrack(sizing.fit);
  });
</script>

<div class="terminal-screen" role="group" aria-label={name} data-terminal={name} hidden={!visible}
  style:--terminal-background={theme === 'dark' ? dark.background : light.background}>
  <div class="terminal-host" bind:this={host}></div>
</div>

<style>
  .terminal-screen { flex: 1 1 0; min-width: 0; min-height: 0; overflow: hidden; background: var(--terminal-background); padding: 6px; }
  .terminal-host { width: 100%; height: 100%; }
  .terminal-screen[hidden] { display: none; }
</style>
