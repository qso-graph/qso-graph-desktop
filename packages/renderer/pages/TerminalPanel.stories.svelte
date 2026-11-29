<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import TerminalPanel from './TerminalPanel.svelte';
  import type { TerminalBridge, TerminalEntry, TerminalView } from '../../terminals/terminal-contract.js';

  const { Story } = defineMeta({ title: 'Shell/Terminal panel', component: TerminalPanel });
  const program = { id: 'qg-dxc' as const, name: 'QG DX Cluster', version: '0.7.1', minimum: { cols: 80, rows: 24 },
    connects: 'Receives spots from the cluster and Reverse Beacon Network nodes in your sources file.',
    screenReader: 'Screen readers read the terminal text as it appears.' };
  const entry: TerminalEntry = { id: 'a0000000-0000-4000-8000-000000000000', program: program.id, name: 'Sample spots',
    state: 'stopped', run: 0, exit: { code: 0 }, problem: null };
  const bridge = (entries: TerminalEntry[]): TerminalBridge => {
    const view: TerminalView = { revision: 0, layout: { tab: 'terminals', height: 300 }, entries, programs: [program],
      limits: { terminals: 4, scrollback: 5000, stopGraceMs: 3000, pieceBytes: 65536, drawIntervalMs: 16 }, screenReader: true, renderer: 'auto' };
    return {
      request: async command => {
        if (command.type === 'layout') { view.layout = command.layout; view.revision++; }
        return { ok: true, view: { ...view }, created: null };
      },
      onEvent: () => () => {}
    };
  };
</script>

{#snippet sample(entries: TerminalEntry[])}
  <div style="display:flex;height:420px;flex-direction:column">
    <TerminalPanel bridge={bridge(entries)} integrations={undefined} open={true} onClose={() => {}} />
  </div>
{/snippet}

<Story name="Empty">{@render sample([])}</Story>
<Story name="Stopped terminal">{@render sample([entry])}</Story>
