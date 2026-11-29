// SPDX-License-Identifier: GPL-3.0-or-later
import {
  fields, integer, isProgramLimits, isProgramMinimum, line, MAX_TERMINAL_COLS, MAX_TERMINAL_ROWS,
  type ProgramInfo, type ProgramLimits, type TerminalSize
} from './program-register.js';

export const TERMINAL_CHANNEL = 'terminals:request';
export const TERMINAL_EVENT = 'terminals:event';
export const TABS = ['terminals', 'problems', 'ports'] as const;
export type PanelTab = typeof TABS[number];
export interface PanelLayout { tab: PanelTab; height: number }
export interface SavedTerminal { id: string; program: ProgramInfo['id']; name: string }
export interface PanelSettings { layout: PanelLayout; entries: SavedTerminal[] }
export const DEFAULT_PANEL: PanelSettings = { layout: { tab: 'terminals', height: 300 }, entries: [] };
export const MIN_PANEL_HEIGHT = 140;
export const MAX_PANEL_HEIGHT = 2400;
const MAX_PIECE = 65_536;

export interface TerminalExit { code: number; signal?: string }
export type TerminalState = 'stopped' | 'starting' | 'running' | 'stopping';
export interface TerminalEntry extends SavedTerminal {
  state: TerminalState;
  run: number;
  exit: TerminalExit | null;
  problem: string | null;
}
export interface TerminalView extends PanelSettings {
  revision: number;
  entries: TerminalEntry[];
  programs: ProgramInfo[];
  limits: ProgramLimits;
  screenReader: boolean;
  // `dom` only in an unpackaged test run that asks for it: the suites draw with
  // the DOM renderer on every system, where a browser switch is not honoured alike.
  renderer: 'auto' | 'dom';
}

interface Run { id: string; run: number }
interface Output extends Run { type: 'output'; seq: number; bytes: Uint8Array }
type Control = { type: 'input'; bytes: Uint8Array } | ({ type: 'resize' } & TerminalSize)
  | { type: 'ack'; seq: number };
export type TerminalCommand = { type: 'view' }
  | { type: 'layout'; layout: PanelLayout }
  | { type: 'create'; program: ProgramInfo['id'] }
  | { type: 'rename'; id: string; name: string }
  | { type: 'close'; id: string }
  | { type: 'stop'; id: string; close: boolean }
  | ({ type: 'start'; id: string } & TerminalSize)
  | (Control & Run);
export type TerminalEvent = { type: 'view'; view: TerminalView } | Output;
export type TerminalReply = { ok: true; view: TerminalView; created: string | null } | { ok: false; error: string };

export type ToTerminals = ({ type: 'start'; program: ProgramInfo['id'] } & TerminalSize & Run)
  | ({ type: 'stop' } & Run) | (Control & Run) | { type: 'shutdown' };
export type FromTerminals = Output | { type: 'closed' }
  | ({ type: 'started'; pid: number } & Run)
  | ({ type: 'exit'; exit: TerminalExit } & Run)
  | ({ type: 'failed' } & Run);

const isId = (value: unknown): value is string => typeof value === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const isProgram = (value: unknown): value is ProgramInfo['id'] => value === 'qg-dxc' || value === 'terminal-test';
const isCount = (value: unknown) => integer(value, 1, Number.MAX_SAFE_INTEGER);
const isName = (value: unknown) => line(value, 60);
const isTab = (value: unknown) => TABS.some(tab => tab === value);
const isSize = (value: Record<string, unknown>) => integer(value.cols, 2, MAX_TERMINAL_COLS)
  && integer(value.rows, 1, MAX_TERMINAL_ROWS);
const isRun = (value: Record<string, unknown>) => isId(value.id) && isCount(value.run);
const isBytes = (value: unknown) => value instanceof Uint8Array && integer(value.byteLength, 1, MAX_PIECE);
const isOutput = (value: Record<string, unknown>) => fields(value, ['type', 'id', 'run', 'seq', 'bytes'])
  && isRun(value) && isCount(value.seq) && isBytes(value.bytes);

function isLayout(value: unknown): value is PanelLayout {
  return fields(value, ['tab', 'height']) && isTab(value.tab) && integer(value.height, MIN_PANEL_HEIGHT, MAX_PANEL_HEIGHT);
}

function isSaved(value: Record<string, unknown>) {
  return isId(value.id) && isProgram(value.program) && isName(value.name);
}

const isStoredEntry = (entry: unknown): entry is SavedTerminal =>
  fields(entry, ['id', 'program', 'name']) && isSaved(entry) && entry.program === 'qg-dxc';

export function isPanelSettings(value: unknown): value is PanelSettings {
  return fields(value, ['layout', 'entries']) && isLayout(value.layout) && Array.isArray(value.entries) && value.entries.length <= 4
    && value.entries.every(isStoredEntry)
    && new Set(value.entries.map(entry => entry.id)).size === value.entries.length;
}

function isExit(value: unknown): value is TerminalExit {
  return (fields(value, ['code']) || fields(value, ['code', 'signal'])) && integer(value.code, 0, 0xffffffff)
    && (!Object.hasOwn(value, 'signal') || line(value.signal, 80));
}

function isEntry(value: unknown): value is TerminalEntry {
  return fields(value, ['id', 'program', 'name', 'state', 'run', 'exit', 'problem']) && isSaved(value)
    && (value.state === 'stopped' || value.state === 'starting' || value.state === 'running' || value.state === 'stopping')
    && integer(value.run, 0, Number.MAX_SAFE_INTEGER) && (value.exit === null || isExit(value.exit))
    && (value.problem === null || line(value.problem, 200));
}

function isInfo(value: unknown): value is ProgramInfo {
  return fields(value, ['id', 'name', 'version', 'minimum', 'connects', 'screenReader']) && isProgram(value.id)
    && isName(value.name) && line(value.version, 20) && isProgramMinimum(value.minimum)
    && line(value.connects, 1000) && line(value.screenReader, 1000);
}

function isView(value: unknown): value is TerminalView {
  return fields(value, ['revision', 'layout', 'entries', 'programs', 'limits', 'screenReader', 'renderer'])
    && integer(value.revision, 0, Number.MAX_SAFE_INTEGER) && isLayout(value.layout) && isProgramLimits(value.limits)
    && Array.isArray(value.entries) && value.entries.length <= value.limits.terminals && value.entries.every(isEntry)
    && new Set(value.entries.map(entry => entry.id)).size === value.entries.length
    && Array.isArray(value.programs) && integer(value.programs.length, 1, 2) && value.programs.every(isInfo)
    && new Set(value.programs.map(program => program.id)).size === value.programs.length
    && value.entries.every(entry => (value.programs as ProgramInfo[]).some(program => program.id === entry.program))
    && typeof value.screenReader === 'boolean' && (value.renderer === 'auto' || value.renderer === 'dom');
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function isControl(value: Record<string, unknown>) {
  if (!isRun(value)) return false;
  switch (value.type) {
    case 'ack': return fields(value, ['type', 'id', 'run', 'seq']) && isCount(value.seq);
    case 'input': return fields(value, ['type', 'id', 'run', 'bytes']) && isBytes(value.bytes);
    case 'resize': return fields(value, ['type', 'id', 'run', 'cols', 'rows']) && isSize(value);
    default: return false;
  }
}

export function isTerminalCommand(value: unknown): value is TerminalCommand {
  if (!record(value)) return false;
  switch (value.type) {
    case 'view': return fields(value, ['type']);
    case 'layout': return fields(value, ['type', 'layout']) && isLayout(value.layout);
    case 'create': return fields(value, ['type', 'program']) && isProgram(value.program);
    case 'rename': return fields(value, ['type', 'id', 'name']) && isId(value.id) && isName(value.name);
    case 'close': return fields(value, ['type', 'id']) && isId(value.id);
    case 'start': return fields(value, ['type', 'id', 'cols', 'rows']) && isId(value.id) && isSize(value);
    case 'stop': return fields(value, ['type', 'id', 'close']) && isId(value.id) && typeof value.close === 'boolean';
    default: return isControl(value);
  }
}

export function isToTerminals(value: unknown): value is ToTerminals {
  if (!record(value)) return false;
  switch (value.type) {
    case 'start': return fields(value, ['type', 'program', 'id', 'run', 'cols', 'rows']) && isRun(value) && isSize(value) && isProgram(value.program);
    case 'stop': return fields(value, ['type', 'id', 'run']) && isRun(value);
    case 'shutdown': return fields(value, ['type']);
    default: return isControl(value);
  }
}

export function isFromTerminals(value: unknown): value is FromTerminals {
  if (!record(value)) return false;
  switch (value.type) {
    case 'output': return isOutput(value);
    case 'started': return fields(value, ['type', 'id', 'run', 'pid']) && isRun(value) && integer(value.pid, 1, 0x7fffffff);
    case 'failed': return fields(value, ['type', 'id', 'run']) && isRun(value);
    case 'exit': return fields(value, ['type', 'id', 'run', 'exit']) && isRun(value) && isExit(value.exit);
    case 'closed': return fields(value, ['type']);
    default: return false;
  }
}

export function isTerminalEvent(value: unknown): value is TerminalEvent {
  return record(value) && (value.type === 'output' ? isOutput(value)
    : value.type === 'view' && fields(value, ['type', 'view']) && isView(value.view));
}

export function isTerminalReply(value: unknown): value is TerminalReply {
  return record(value) && (value.ok === true
    ? fields(value, ['ok', 'view', 'created']) && isView(value.view) && (value.created === null || isId(value.created))
    : value.ok === false && fields(value, ['ok', 'error']) && line(value.error, 200));
}

export interface TerminalBridge {
  request(command: TerminalCommand): Promise<unknown>;
  onEvent(listener: (message: unknown) => void): () => void;
}
