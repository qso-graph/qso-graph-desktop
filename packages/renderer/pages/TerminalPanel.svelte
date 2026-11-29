<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import ConfirmDialog from '../../ui/ConfirmDialog.svelte';
  import type { IntegrationsView } from '../../main/integrations-page-contract.js';
  import {
    DEFAULT_PANEL, MAX_PANEL_HEIGHT, MIN_PANEL_HEIGHT, TABS, isTerminalEvent, isTerminalReply,
    type PanelLayout, type PanelTab, type TerminalBridge, type TerminalCommand, type TerminalEntry, type TerminalEvent, type TerminalView
  } from '../../terminals/terminal-contract.js';
  import TerminalScreen from './TerminalScreen.svelte';
  import { fitsTerminal, terminalPanelSizing } from '../panel-sizing.js';
  import type { TerminalScreenPort, TerminalSizeCommand } from '../terminal-display.js';

  interface Props {
    bridge: TerminalBridge;
    integrations: IntegrationsView | undefined;
    open: boolean;
    onClose(): void;
  }

  const { bridge, integrations, open, onClose }: Props = $props();
  const labels = { terminals: 'Terminals', problems: 'Problems', ports: 'Ports' };
  const reasons: Record<string, string> = {
    'not-allowed': 'Sender refused', 'too-large': 'Message too large', 'over-rate': 'Messages sent too fast',
    'queue-full': 'Messages arrived too fast to pass on', malformed: 'Message could not be read'
  };
  let view = $state.raw<TerminalView>();
  let layout = $derived(view?.layout ?? DEFAULT_PANEL.layout);
  let tab = $derived(layout.tab);
  let shown = $state<string[]>([]);
  let entries = $derived(view?.entries ?? []);
  // Only the unpackaged broker with QG_DESKTOP_TERMINALS_TEST set lists the fixture.
  let testMode = $derived(view?.programs.some(program => program.id === 'terminal-test') ?? false);
  let selected = $derived(shown.filter(id => entries.some(entry => entry.id === id)));
  let visible = $derived(selected.length ? selected : entries.slice(0, 1).map(entry => entry.id));
  let manuallyMaximized = $state(false);
  let growth = $state<number | 'maximized'>();
  let maximized = $derived(manuallyMaximized || growth === 'maximized');
  let draftHeight = $state<number>();
  let panel: HTMLElement;
  let sizeButton: HTMLButtonElement;
  let height = $derived(draftHeight ?? (typeof growth === 'number' ? growth : layout.height));
  let closeQuestion = $state<TerminalEntry>();
  let editing = $state<string>();
  let name = $state('');
  let message = $state('');
  let drag: { y: number; height: number } | undefined;
  const screens = new SvelteMap<string, TerminalScreenPort>();
  const startsAwaitingMount = new SvelteSet<string>();
  const needsRoom = new SvelteSet<string>();
  const panelSizing = terminalPanelSizing(next => { growth = next; }, saveHeight);
  type Output = Extract<TerminalEvent, { type: 'output' }>;
  const waiting = new SvelteMap<string, Output>();
  const painting = new SvelteMap<string, Output>();
  const lastPainted = new SvelteMap<string, { run: number; seq: number }>();
  let mounted = false;
  let theme = $state<'light' | 'dark'>('dark');

  function redraw(id: string): void {
    const screen = screens.get(id);
    const output = waiting.get(id);
    const entry = entries.find(entry => entry.id === id);
    if (!screen || !output || !entry || entry.run !== output.run || painting.has(id)) return;
    waiting.delete(id);
    const previous = lastPainted.get(id);
    if (previous?.run === output.run && previous.seq >= output.seq) return;
    painting.set(id, output);
    screen.write(output.bytes, () => {
      // One chunk per terminal can cross the broker before the screen has
      // consumed it. Hidden screens still consume at a bounded pace.
      const ack = () => {
        clearTimeout(fallback);
        if (frame !== undefined) cancelAnimationFrame(frame);
        if (!mounted || painting.get(id) !== output) return;
        painting.delete(id);
        lastPainted.set(id, { run: output.run, seq: output.seq });
        void bridge.request({ type: 'ack', id, run: output.run, seq: output.seq }).catch(() => undefined);
        redraw(id);
      };
      // An unmapped Linux window can report itself visible while Chromium
      // delivers animation frames only once a second. xterm has consumed
      // this piece, so a delayed frame must not hold up the PTY.
      const fallback = setTimeout(ack, view?.limits.drawIntervalMs ?? 16);
      const frame = open && tab === 'terminals' && visible.includes(id) && document.visibilityState === 'visible'
        ? requestAnimationFrame(ack) : undefined;
    });
  }

  function take(next: TerminalView): void {
    if (view && view.revision > next.revision) return;
    for (const entry of next.entries) {
      const old = view?.entries.find(previous => previous.id === entry.id);
      if (old && entry.run !== old.run) screens.get(entry.id)?.reset();
    }
    view = next;
    for (const id of waiting.keys()) redraw(id);
  }

  onMount(() => {
    mounted = true;
    const root = document.documentElement;
    const setTheme = () => { theme = root.dataset.theme === 'light' ? 'light' : 'dark'; };
    const observer = new MutationObserver(setTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    setTheme();
    const off = bridge.onEvent(raw => {
      if (!isTerminalEvent(raw)) return;
      if (raw.type === 'view') take(raw.view);
      else if (!painting.has(raw.id)) { waiting.set(raw.id, raw); redraw(raw.id); }
    });
    void request({ type: 'view' });
    return () => { mounted = false; observer.disconnect(); off(); };
  });

  async function request(command: TerminalCommand) {
    try {
      const reply = await bridge.request(command);
      if (isTerminalReply(reply)) {
        if (reply.ok) { take(reply.view); return reply; }
        message = reply.error;
        return;
      }
    } catch { /* The app may be closing. */ }
    message = 'The terminal request could not be completed.';
  }

  function screenReady(id: string, screen: TerminalScreenPort | null): void {
    if (screen) {
      screens.set(id, screen);
      if (startsAwaitingMount.delete(id)) startScreen(id, screen);
      redraw(id);
    } else {
      startsAwaitingMount.delete(id); screens.delete(id); waiting.delete(id); painting.delete(id); lastPainted.delete(id);
      needsRoom.delete(id);
    }
  }

  const control = (command: TerminalCommand) => { void bridge.request(command).catch(() => undefined); };

  function startScreen(id: string, screen: TerminalScreenPort): void {
    const entry = entries.find(entry => entry.id === id);
    const program = view?.programs.find(program => program.id === entry?.program);
    if (!program) return;
    screen.start(size => {
      const measure = async () => { await tick(); return screen.measure(); };
      return panelSizing.grow({
        size, minimum: program.minimum, maximized,
        height: Math.floor(panel.getBoundingClientRect().height),
        heightLimit: panel.parentElement?.clientHeight ?? MAX_PANEL_HEIGHT,
        showAlone: visible.length > 1 ? () => { shown = [id]; return measure(); } : undefined,
        measure
      });
    });
  }

  function sendSize(entry: TerminalEntry, command: TerminalSizeCommand): void {
    const program = view?.programs.find(program => program.id === entry.program);
    if (program && fitsTerminal(command, program.minimum)) needsRoom.delete(entry.id);
    if (command.type === 'start') {
      if (program && !fitsTerminal(command, program.minimum)) needsRoom.add(entry.id);
      void request(command).then(reply => { if (reply) screens.get(entry.id)?.focus(); });
    } else control(command);
  }

  async function start(id: string): Promise<void> {
    message = '';
    if (!visible.includes(id)) shown = [id];
    await tick();
    const screen = screens.get(id);
    if (screen) startScreen(id, screen);
    else if (mounted && entries.some(entry => entry.id === id)) startsAwaitingMount.add(id);
  }

  async function create(program: TerminalEntry['program']): Promise<void> {
    message = '';
    const reply = await request({ type: 'create', program });
    if (reply?.created) { shown = [reply.created]; await start(reply.created); }
  }

  function choose(entry: TerminalEntry, beside: boolean): void {
    const primary = visible[0];
    shown = beside && primary && primary !== entry.id ? [primary, entry.id] : [entry.id];
  }

  async function rename(event: SubmitEvent, entry: TerminalEntry): Promise<void> {
    event.preventDefault();
    message = '';
    if (!name.trim()) { message = 'Enter a name for the terminal.'; return; }
    if (await request({ type: 'rename', id: entry.id, name: name.trim() })) editing = undefined;
  }

  function close(entry: TerminalEntry): void {
    message = '';
    if (entry.state === 'stopped') void request({ type: 'close', id: entry.id });
    else closeQuestion = entry;
  }

  function confirmClose(): void {
    const entry = closeQuestion;
    closeQuestion = undefined;
    if (!entry) return;
    if (entries.find(item => item.id === entry.id)?.state === 'stopped') void request({ type: 'close', id: entry.id });
    else void request({ type: 'stop', id: entry.id, close: true });
  }

  function summary(entry: TerminalEntry): string {
    if (entry.state === 'starting') return 'Starting…';
    if (entry.state === 'running') return 'Running';
    if (entry.state === 'stopping') return 'Stopping…';
    if (entry.problem) return entry.problem;
    if (entry.exit?.signal === 'Forced stop') return 'Stopped after waiting for the program to exit.';
    if (entry.exit?.signal) return `Ended by signal ${entry.exit.signal}.`;
    if (entry.exit) return `Exited with status ${entry.exit.code}.`;
    return 'Stopped';
  }

  function chooseTab(next: PanelTab): void {
    if (next !== tab) void request({ type: 'layout', layout: { tab: next, height: layout.height } });
  }

  function tabKeys(event: KeyboardEvent): void {
    const index = TABS.indexOf(tab);
    const next = ({
      ArrowLeft: TABS[(index + 2) % 3], ArrowRight: TABS[(index + 1) % 3],
      Home: TABS[0], End: TABS[2]
    } as Record<string, PanelTab | undefined>)[event.key];
    if (!next) return;
    event.preventDefault();
    chooseTab(next);
    panel.querySelector<HTMLElement>(`#panel-tab-${next}`)?.focus();
  }

  $effect(() => {
    if (open && panel) {
      const target = panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!panel.contains(document.activeElement)) target?.focus();
    }
  });

  function fitHeight(value: number): number {
    const space = panel.parentElement?.clientHeight ?? MAX_PANEL_HEIGHT;
    return Math.round(Math.max(MIN_PANEL_HEIGHT, Math.min(Math.max(MIN_PANEL_HEIGHT, space - 80), MAX_PANEL_HEIGHT, value)));
  }

  async function saveHeight(value: number): Promise<void> {
    const next: PanelLayout = { tab, height: value };
    draftHeight = value;
    await request({ type: 'layout', layout: next });
    if (draftHeight === value) draftHeight = undefined;
  }

  function startDrag(event: PointerEvent): void {
    if (event.button !== 0 || maximized) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    drag = { y: event.clientY, height: panel.clientHeight };
  }

  function moveDrag(event: PointerEvent): void {
    if (drag) draftHeight = fitHeight(drag.height + drag.y - event.clientY);
  }

  function endDrag(): void {
    if (!drag) return;
    drag = undefined;
    if (draftHeight !== undefined) void panelSizing.resize(draftHeight);
  }

  function resizeWithKeys(event: KeyboardEvent): void {
    if (maximized) return;
    const step = {
      ArrowUp: 24, ArrowRight: 24, ArrowDown: -24, ArrowLeft: -24,
      Home: -MAX_PANEL_HEIGHT, End: MAX_PANEL_HEIGHT
    }[event.key];
    if (!step) return;
    event.preventDefault();
    void panelSizing.resize(fitHeight(panel.clientHeight + step));
  }
  function restorePanel(): void {
    manuallyMaximized = false;
    panelSizing.restore();
  }
  const problems = $derived((integrations?.adapters ?? []).flatMap(adapter =>
    Object.entries(adapter.dropped).filter(([, count]) => count > 0).map(([reason, count]) => ({ adapter, reason, count }))));
  const ports = $derived((integrations?.adapters ?? []).filter(adapter => adapter.listening));
  const lastHeard = (adapter: IntegrationsView['adapters'][number]) =>
    adapter.heard.map(sender => sender.at).sort().at(-1)?.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC') ?? 'Nothing heard yet';
</script>

<section id="desktop-panel" aria-label="Desktop panel" class:maximized hidden={!open} bind:this={panel}
  style:--panel-height={`${height}px`}>
  <div class="resize-handle" role="slider" aria-label="Panel height" aria-orientation="vertical"
    aria-valuemin={MIN_PANEL_HEIGHT} aria-valuemax={Math.max(MAX_PANEL_HEIGHT, height)} aria-valuenow={height}
    tabindex={maximized ? -1 : 0}
    onpointerdown={startDrag} onpointermove={moveDrag} onpointerup={endDrag} onpointercancel={endDrag}
    onkeydown={resizeWithKeys}></div>
  <div class="panel-toolbar">
    <div class="panel-tabs" role="tablist" aria-label="Panel tabs">
      {#each TABS as item (item)}
        <button id="panel-tab-{item}" role="tab" type="button" aria-selected={tab === item}
          aria-controls="panel-content-{item}" tabindex={tab === item ? 0 : -1}
          onclick={() => chooseTab(item)} onkeydown={tabKeys}>{labels[item]}</button>
      {/each}
    </div>
    <button type="button" aria-controls="desktop-panel" bind:this={sizeButton}
      onclick={() => { if (maximized) restorePanel(); else manuallyMaximized = true; }}>{maximized ? 'Restore panel' : 'Maximize panel'}</button>
    {#if !maximized && growth !== undefined}
      <button type="button" aria-controls="desktop-panel" onclick={() => { restorePanel(); sizeButton.focus(); }}>Restore panel</button>
    {/if}
    <button type="button" onclick={onClose}>Hide panel</button>
  </div>
  {#if message}<p class="panel-message" role="status">{message}</p>{/if}
  <div id="panel-content-terminals" role="tabpanel" aria-labelledby="panel-tab-terminals" class="terminals" hidden={tab !== 'terminals'}>
    <div class="screens">
      {#each entries as entry (entry.id)}
        {#if view}
          <TerminalScreen id={entry.id} name={entry.name} visible={open && tab === 'terminals' && visible.includes(entry.id)}
            run={entry.state === 'starting' || entry.state === 'running' ? entry.run : 0}
            running={entry.state === 'running'} screenReader={view.screenReader} scrollback={view.limits.scrollback} {testMode} webgl={view.renderer !== 'dom'}
            {theme} onReady={screen => screenReady(entry.id, screen)}
            onInput={bytes => { if (view && bytes.byteLength <= view.limits.pieceBytes) control({ type: 'input', id: entry.id, run: entry.run, bytes }); }}
            onSize={command => sendSize(entry, command)} />
        {/if}
      {:else}
        <div class="empty">
          {#if view}
            <p>Open a program to see it here.</p>
            {#each view.programs as program (program.id)}
              <button type="button" onclick={() => create(program.id)}>Start {program.name}</button>
            {/each}
          {:else}
            <p>Opening the terminal panel…</p>
          {/if}
        </div>
      {/each}
    </div>
    {#if view}
      <aside aria-label="Terminal controller">
        {#each entries as entry (entry.id)}
          {@const program = view.programs.find(program => program.id === entry.program)}
          <div class="entry">
            <div class="entry-header">
              <button type="button" aria-pressed={visible.includes(entry.id)} onclick={() => choose(entry, false)}>{entry.name}</button>
              <span>{summary(entry)}</span>
            </div>
            {#if program && program.name !== entry.name}<p class="program-name">{program.name}</p>{/if}
            {#if program && needsRoom.has(entry.id)}
              <p role="status">Enlarge the window: {program.name} needs {program.minimum.cols} × {program.minimum.rows}</p>
            {/if}
            {#if editing === entry.id}
              <form onsubmit={event => rename(event, entry)}>
                <label>Terminal name <input maxlength="60" bind:value={name} /></label>
                <button type="submit">Save name</button>
                <button type="button" onclick={() => { editing = undefined; }}>Cancel</button>
              </form>
            {:else}
              <div class="entry-actions">
                {#if entries.length > 1 && !visible.includes(entry.id)}
                  <button type="button" aria-label="Show {entry.name} beside the current terminal" onclick={() => choose(entry, true)}>Show beside</button>
                {/if}
                <button type="button" aria-label="Rename {entry.name}" onclick={() => { editing = entry.id; name = entry.name; }}>Rename</button>
                {#if entry.state === 'stopped'}
                  <button type="button" aria-label="Start again: {entry.name}" onclick={() => start(entry.id)}>Start again</button>
                {/if}
                <button type="button" aria-label="Close {entry.name}" disabled={entry.state === 'stopping'} onclick={() => close(entry)}>Close</button>
              </div>
            {/if}
          </div>
        {/each}
        {#each view.programs as program (program.id)}
          <div class="program">
            <p><strong>{program.name}</strong></p>
            <p>{program.connects}</p>
            <p>{program.screenReader}</p>
            {#if entries.length}
              <button type="button" onclick={() => create(program.id)} disabled={entries.length >= view.limits.terminals}>Start {program.name}</button>
            {/if}
          </div>
        {/each}
        {#if entries.length >= view.limits.terminals}<p>Close a terminal to open another.</p>{/if}
      </aside>
    {/if}
  </div>
  <div id="panel-content-problems" role="tabpanel" aria-labelledby="panel-tab-problems" tabindex="0" class="integration-list" hidden={tab !== 'problems'}>
    {#if problems.length}
      <table>
        <thead><tr><th>Adapter</th><th>Reason</th><th>Messages dropped</th></tr></thead>
        <tbody>{#each problems as {adapter, reason, count} (`${adapter.id}/${reason}`)}
          <tr><td>{adapter.name}</td><td>{reasons[reason]}</td><td>{count}</td></tr>
        {/each}</tbody>
      </table>
    {:else}<p>Integrations has dropped no messages.</p>{/if}
  </div>
  <div id="panel-content-ports" role="tabpanel" aria-labelledby="panel-tab-ports" tabindex="0" class="integration-list" hidden={tab !== 'ports'}>
    {#if ports.length}
      <table>
        <thead><tr><th>Adapter</th><th>Listening on</th><th>Last heard</th></tr></thead>
        <tbody>{#each ports as adapter (adapter.id)}
          <tr><td>{adapter.name}</td><td>{adapter.transport.toUpperCase()} {adapter.bound.join(', ')}</td><td>{lastHeard(adapter)}</td></tr>
        {/each}</tbody>
      </table>
    {:else}<p>Integrations is listening on no ports.</p>{/if}
  </div>
</section>

<ConfirmDialog open={closeQuestion !== undefined} title="Close this terminal?"
  message={`${closeQuestion?.name ?? ''} will stop when you close its terminal.`} confirmLabel="Close terminal"
  onConfirm={confirmClose} onCancel={() => { closeQuestion = undefined; }} />

<style>
  section { display: flex; flex-direction: column; flex: 0 1 var(--panel-height); min-height: 0; max-height: calc(100% - 64px); background: var(--surface); border-top: 1px solid var(--border); }
  section.maximized { flex: 1; max-height: none; }
  [hidden] { display: none !important; }
  .resize-handle { cursor: ns-resize; min-height: 6px; touch-action: none; }
  .resize-handle:hover, .resize-handle:focus-visible { background: var(--border-strong); }
  .maximized .resize-handle { cursor: default; }
  .panel-toolbar { display: flex; gap: 8px; padding: 0 10px 6px; align-items: center; }
  .panel-tabs { display: flex; gap: 4px; margin-right: auto; }
  button { border: 1px solid var(--border); border-radius: 5px; padding: 4px 8px; background: var(--surface); color: var(--ink); cursor: pointer; font: inherit; }
  button[aria-selected="true"], button[aria-pressed="true"] { border-color: var(--border-strong); font-weight: 650; }
  button:hover { border-color: var(--border-strong); }
  button:disabled { opacity: .55; cursor: default; }
  .panel-message { margin: 0 12px 6px; color: var(--danger); }
  .terminals { display: grid; grid-template-columns: minmax(0, 1fr) minmax(170px, 26%); flex: 1; min-height: 0; border-top: 1px solid var(--border); }
  .screens { display: flex; gap: 2px; min-height: 0; overflow: hidden; }
  .empty { margin: auto; text-align: center; padding: 12px; }
  .empty button { margin: 4px; }
  aside { overflow: auto; padding: 8px; border-left: 1px solid var(--border); }
  aside p { margin: 4px 0; }
  .entry, .program { padding: 8px 0; border-bottom: 1px solid var(--border); }
  .entry-header, .entry-actions, form { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px; }
  .entry-header { padding-bottom: 4px; }
  .entry-header span, .program p, .program-name { color: var(--ink-muted); }
  .integration-list { overflow: auto; padding: 8px 12px; border-top: 1px solid var(--border); }
  th, td { text-align: left; padding: 6px 14px 6px 0; }
</style>
