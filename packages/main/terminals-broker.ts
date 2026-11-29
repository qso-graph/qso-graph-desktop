// SPDX-License-Identifier: GPL-3.0-or-later
import { app, ipcMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { allowsSender } from '../callsigns/callsign-contract.js';
import { createLogger } from '../logging/logger.js';
import { isProgramLimits, parseProgramRegister, type ProgramInfo } from '../terminals/program-register.js';
import {
  isFromTerminals, isTerminalCommand, TERMINAL_CHANNEL, TERMINAL_EVENT,
  type FromTerminals, type PanelSettings, type TerminalEntry, type TerminalEvent, type TerminalReply, type TerminalView, type ToTerminals
} from '../terminals/terminal-contract.js';
import { recordUtilityProcess } from './process-run.js';
import { sameProcess, startedNoEarlier, type ProcessIdentity, type ProcessTable } from './process-platform.js';

interface Options {
  appDirectory: string;
  resourcesDirectory: string;
  saved: PanelSettings;
  screenReaderSupport: boolean;
  save(settings: PanelSettings): boolean;
  table: ProcessTable;
  captureProgram(pid: number, parent: number): ProcessIdentity | undefined;
}

const FIXTURE: ProgramInfo = {
  id: 'terminal-test', name: 'Terminal test program', version: '1', minimum: { cols: 2, rows: 1 },
  connects: 'This test program makes no connections.', screenReader: 'Screen readers read the test output as it appears.'
};

export function startTerminalsBroker(options: Options) {
  const log = createLogger('terminals-broker');
  const fromData = (file: string): unknown => JSON.parse(readFileSync(join(options.appDirectory, 'data', file), 'utf8'));
  const { id, name, version, minimum, connects, screenReader } = parseProgramRegister(fromData('programs.json'));
  const limits = fromData('program-limits.json');
  if (!isProgramLimits(limits)) throw new Error('Invalid program limits.');
  const policy = limits;
  const test = !app.isPackaged && process.env.QG_DESKTOP_TERMINALS_TEST === '1';
  const home = test ? process.env.QG_DESKTOP_TERMINALS_TEST_HOME ?? '' : app.getPath('home');
  const renderer = test && process.env.QG_DESKTOP_TERMINALS_TEST_DOM === '1' ? 'dom' : 'auto';
  if (!home) throw new Error('The program home directory could not be found.');
  const programs: ProgramInfo[] = [{ id, name, version, minimum, connects, screenReader }, ...(test ? [FIXTURE] : [])];
  const entries = new Map<string, TerminalEntry>(options.saved.entries.slice(0, policy.terminals)
    .map(entry => [entry.id, { ...entry, state: 'stopped', run: 0, exit: null, problem: null }]));
  const pending = new Map<string, Extract<TerminalEvent, { type: 'output' }>>();
  const identities = new Map<string, ProcessIdentity>();
  const closeAfterStop = new Set<string>();
  let layout = options.saved.layout;
  let worker: UtilityProcess | undefined;
  let receiver: WebContents | undefined;
  let restart: ReturnType<typeof setTimeout> | undefined;
  let closing = false;
  let failures = 0;
  let revision = 0;
  let generation = 0;
  let screenReaderSupport = options.screenReaderSupport;

  function view(): TerminalView {
    const screenReader = process.platform === 'linux' ? screenReaderSupport
      : app.getAccessibilitySupportFeatures().includes('screenReader');
    return { revision, layout, programs, entries: [...entries.values()], limits: policy, screenReader, renderer };
  }
  const say = (event: TerminalEvent) => {
    if (receiver && !receiver.isDestroyed()) receiver.send(TERMINAL_EVENT, event);
  };
  const publish = () => { revision++; say({ type: 'view', view: view() }); };
  const report = test && process.env.QG_DESKTOP_TERMINAL_REPORT;
  function trace(message: ToTerminals | FromTerminals | { type: 'worker-exit'; id: string; run: number; code: number }): void {
    if (!report || !('id' in message) || entries.get(message.id)?.program !== FIXTURE.id) return;
    const record = { at: Date.now(), type: message.type, id: message.id, run: message.run,
      ...((message.type === 'start' || message.type === 'resize') && { cols: message.cols, rows: message.rows }),
      ...('seq' in message && { seq: message.seq }),
      ...('bytes' in message && { length: message.bytes.byteLength }),
      ...(message.type === 'exit' && { code: message.exit.code }),
      ...(message.type === 'worker-exit' && { code: message.code }) };
    appendFileSync(join(report, 'ipc.jsonl'), JSON.stringify(record) + '\n');
  }
  const send = (message: ToTerminals) => {
    trace(message);
    worker?.postMessage(message);
  };
  const refused = (error: string): TerminalReply => ({ ok: false, error });
  const answer = (created: string | null = null): TerminalReply => ({ ok: true, view: view(), created });
  const saved = (nextLayout = layout, nextEntries = [...entries.values()]) => options.save({
    layout: nextLayout, entries: nextEntries.filter(entry => entry.program !== 'terminal-test')
      .map(({ id, program, name }) => ({ id, program, name }))
  });

  function remove(entry: TerminalEntry): boolean {
    if (!saved(layout, [...entries.values()].filter(other => other.id !== entry.id))) return false;
    entries.delete(entry.id);
    return true;
  }

  function ended(entry: TerminalEntry, exit: TerminalEntry['exit'], problem: string | null): void {
    pending.delete(entry.id);
    const next = { ...entry, state: 'stopped' as const, exit, problem };
    if (closeAfterStop.delete(entry.id)) {
      if (remove(entry)) return;
      next.problem = 'The terminal ended, but its entry could not be removed.';
    }
    entries.set(entry.id, next);
  }

  function spawn(): boolean {
    if (closing || restart) return false;
    if (worker) return true;
    let child: UtilityProcess;
    try {
      child = utilityProcess.fork(join(options.appDirectory, 'dist', 'terminals', 'terminals-service.js'),
        [options.resourcesDirectory, test ? 'test' : 'release', home], { serviceName: 'QG Terminals', stdio: 'ignore' });
    } catch {
      scheduleRestart();
      return false;
    }
    worker = child;
    recordUtilityProcess(child);
    child.on('message', (data: unknown) => {
      if (worker !== child || !isFromTerminals(data) || data.type === 'closed') return;
      trace(data);
      const entry = entries.get(data.id);
      if (!entry || data.run !== entry.run || entry.state === 'stopped') return;
      switch (data.type) {
        case 'started': {
          if (child.pid !== undefined) {
            try {
              let identity = options.captureProgram(data.pid, child.pid);
              if (!identity) {
                const rows = options.table.read();
                const parent = rows.find(row => row.pid === child.pid);
                if (parent) identity = rows.find(row => row.pid === data.pid && row.ppid === parent.pid
                  && startedNoEarlier(row, parent));
              }
              if (identity) identities.set(data.id, identity);
            } catch { log.warn({}, 'the terminal process identity could not be recorded'); }
          }
          failures = 0;
          if (entry.state === 'starting') entries.set(entry.id, { ...entry, state: 'running' });
          break;
        }
        case 'output':
          if (pending.has(data.id) || data.bytes.byteLength > policy.pieceBytes || closing) return;
          pending.set(data.id, data);
          say(data);
          return;
        case 'exit':
          identities.delete(data.id);
          ended(entry, data.exit, null);
          break;
        case 'failed': ended(entry, null, 'The program could not start.'); break;
      }
      publish();
    });
    child.once('exit', code => {
      if (worker !== child) return;
      worker = undefined;
      for (const identity of identities.values()) {
        try {
          if (options.table.read().some(row => sameProcess(row, identity))) options.table.end(identity);
        } catch { log.warn({}, 'a terminal process could not be ended'); }
      }
      identities.clear();
      for (const entry of entries.values()) {
        if (entry.state !== 'stopped') {
          trace({ type: 'worker-exit', id: entry.id, run: entry.run, code });
          ended(entry, null, 'The terminal service stopped.');
        }
      }
      publish();
      if (!closing) scheduleRestart();
    });
    return true;
  }

  function scheduleRestart(): void {
    const delay = Math.min(500 * 2 ** failures++, 30_000);
    restart = setTimeout(() => { restart = undefined; spawn(); }, delay);
  }

  ipcMain.handle(TERMINAL_CHANNEL, (event, command: unknown): TerminalReply => {
    if (closing || !allowsSender(event.senderFrame, event.sender.mainFrame, event.senderFrame?.url) || !isTerminalCommand(command)) {
      return refused('That terminal request could not be used.');
    }
    receiver = event.sender;
    if (command.type === 'view') {
      for (const output of pending.values()) say(output);
      return answer();
    }
    if (command.type === 'layout') {
      if (!saved(command.layout)) return refused('The panel layout could not be saved.');
      layout = command.layout;
    } else if (command.type === 'create') {
      const program = programs.find(program => program.id === command.program);
      if (!program || entries.size >= policy.terminals) return refused('No more terminals can be opened.');
      const entry: TerminalEntry = { id: randomUUID(), program: program.id, name: program.name, state: 'stopped', run: 0, exit: null, problem: null };
      if (!saved(layout, [...entries.values(), entry])) return refused('The terminal entry could not be saved.');
      entries.set(entry.id, entry);
      publish();
      return answer(entry.id);
    } else {
      const entry = entries.get(command.id);
      if (!entry) return refused('That terminal is closed.');
      switch (command.type) {
        case 'rename': {
          const next = { ...entry, name: command.name };
          if (!saved(layout, [...entries.values()].map(other => other.id === entry.id ? next : other))) {
            return refused('The terminal name could not be saved.');
          }
          entries.set(entry.id, next);
          break;
        }
        case 'close':
          if (entry.state !== 'stopped' || !remove(entry)) return refused('The terminal could not be closed.');
          break;
        case 'start': {
          if (entry.state !== 'stopped' || !spawn()) return refused('The terminal service is getting ready. Try again shortly.');
          const run = ++generation;
          entries.set(entry.id, { ...entry, run, state: 'starting', exit: null, problem: null });
          send({ ...command, run, program: entry.program });
          break;
        }
        case 'stop':
          if (entry.state !== 'running' && entry.state !== 'starting') return refused('The program is already stopping or stopped.');
          if (command.close) closeAfterStop.add(entry.id);
          entries.set(entry.id, { ...entry, state: 'stopping' });
          send({ type: 'stop', id: entry.id, run: entry.run });
          break;
        case 'ack': {
          const output = pending.get(entry.id);
          if (!output || output.run !== command.run || output.seq !== command.seq) return answer();
          pending.delete(entry.id);
          send(command);
          return answer();
        }
        case 'input':
        case 'resize':
          if (entry.run !== command.run || (entry.state !== 'running' && entry.state !== 'starting')) return answer();
          if (command.type === 'resize' || command.bytes.byteLength <= policy.pieceBytes) send(command);
          return answer();
      }
    }
    publish();
    return answer();
  });

  app.on('accessibility-support-changed', publish);
  function setScreenReaderSupport(enabled: boolean): void {
    if (process.platform !== 'linux' || enabled === screenReaderSupport) return;
    screenReaderSupport = enabled;
    publish();
  }
  async function stop(): Promise<void> {
    closing = true;
    clearTimeout(restart);
    app.off('accessibility-support-changed', publish);
    ipcMain.removeHandler(TERMINAL_CHANNEL);
    const child = worker;
    if (!child) return;
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timeout); resolve(); };
      const timeout = setTimeout(() => { child.kill(); finish(); }, policy.stopGraceMs + 5_000);
      child.once('exit', finish);
      child.on('message', (data: unknown) => {
        if (isFromTerminals(data) && data.type === 'closed') child.kill();
      });
      send({ type: 'shutdown' });
    });
  }
  return { setScreenReaderSupport, stop };
}
