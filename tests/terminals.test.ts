// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import { fitsTerminal, terminalPanelSizing } from '../packages/renderer/panel-sizing.js';
import { refuseTerminalEscapes, terminalSizing } from '../packages/renderer/terminal-display.js';
import { isProgramLimits, parseProgramRegister } from '../packages/terminals/program-register.js';
import {
  DEFAULT_PANEL, isFromTerminals, isPanelSettings, isTerminalCommand, isTerminalEvent, isToTerminals
} from '../packages/terminals/terminal-contract.js';
import { DEFAULT_SETTINGS, readSettings, validateSettingsCommand } from '../packages/main/settings-contract.js';

const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const id = 'a0000000-0000-4000-8000-000000000000';

describe('the closed programs register', () => {
  it('accepts the pinned row and refuses a command, platform, argument or additional key outside it', () => {
    const source = json('data/programs.json');
    const row = parseProgramRegister(source);
    expect(row.id).toBe('qg-dxc');
    expect(row.version).toBe('0.7.1');
    expect(row.args).toEqual(['tui']);
    expect(row.minimum).toEqual({ cols: 80, rows: 24 });
    expect(Object.keys(row.assets)).toEqual(['linux-arm64', 'linux-x64', 'mac-arm64', 'win-x64']);
    for (const value of [
      [], [row, row], [{ ...row, file: '/tmp/qg-dxc' }], [{ ...row, args: ['tui', '--call', 'Q9XYZ'] }],
      [{ ...row, assets: { ...row.assets, 'win-arm64': row.assets['win-x64'] } }],
      [{ ...row, assets: { ...row.assets, 'linux-x64': { ...row.assets['linux-x64'], file: '../qg-dxc' } } }]
    ]) expect(() => parseProgramRegister(value)).toThrow();
  });

  it('requires exactly two positive, bounded integer dimensions', () => {
    const row = parseProgramRegister(json('data/programs.json'));
    const { minimum, ...missing } = row;
    expect(() => parseProgramRegister([missing])).toThrow('The QG DX Cluster program row is invalid.');
    for (const value of [null, [], {}, { cols: 80 }, { rows: 24 }, { ...minimum, pixels: 800 }]) {
      expect(() => parseProgramRegister([{ ...row, minimum: value }])).toThrow('The QG DX Cluster program row is invalid.');
    }
    for (const [key, max] of [['cols', 500], ['rows', 300]] as const) {
      for (const value of [1, max]) {
        expect(parseProgramRegister([{ ...row, minimum: { ...minimum, [key]: value } }]).minimum[key]).toBe(value);
      }
      for (const value of [-1, 0, 1.5, max + 1, '24', Infinity]) {
        expect(() => parseProgramRegister([{ ...row, minimum: { ...minimum, [key]: value } }])).toThrow();
      }
    }
  });

  it('checks the limits and refuses an unbounded queue or an unbounded stop', () => {
    const limits = json('data/program-limits.json');
    expect(limits).toEqual({ terminals: 4, scrollback: 5000, stopGraceMs: 3000, pieceBytes: 65536, drawIntervalMs: 16 });
    if (!isProgramLimits(limits)) throw new Error('limits are invalid');
    for (const change of [{ terminals: 5 }, { scrollback: 5001 }, { stopGraceMs: 3001 }, { pieceBytes: 65537 }, { drawIntervalMs: 0 }]) {
      expect(isProgramLimits({ ...limits, ...change })).toBe(false);
    }
  });
});

describe('terminal and settings boundaries', () => {
  const start = { type: 'start', id, cols: 80, rows: 24 };
  const output = { type: 'output', id, run: 3, seq: 1, bytes: new Uint8Array(65536) };

  it('rejects an executable, unknown row, wrong data type, oversized output and stale-shaped acknowledgment', () => {
    expect(isTerminalCommand(start)).toBe(true);
    expect(isTerminalCommand({ ...start, binary: '/tmp/qg-dxc' })).toBe(false);
    expect(isTerminalCommand({ ...start, rows: '24' })).toBe(false);
    expect(isTerminalCommand({ type: 'create', program: 'shell' })).toBe(false);
    expect(isTerminalCommand({ type: 'ack', id, run: 3, seq: 0 })).toBe(false);
    expect(isToTerminals({ ...start, run: 3, program: 'qg-dxc' })).toBe(true);
    expect(isToTerminals({ ...start, run: 3, program: 'qg-dxc', env: { PATH: '/tmp' } })).toBe(false);
    expect(isFromTerminals(output)).toBe(true);
    expect(isTerminalEvent(output)).toBe(true);
    expect(isFromTerminals({ ...output, bytes: Array(40).fill(65) })).toBe(false);
    expect(isTerminalEvent({ ...output, bytes: new Uint8Array(65537) })).toBe(false);
    expect(isFromTerminals({ type: 'started', id, run: 3, pid: 0 })).toBe(false);
    expect(isTerminalCommand(JSON.parse(`{"type":"start","id":"${id}","cols":80,"rows":24,"__proto__":{}}`))).toBe(false);
  });

  it('keeps saved height, tab and names, and refuses a persisted launch or a test fixture', () => {
    const settings = { layout: { height: 400, tab: 'ports' }, entries: [{ id, program: 'qg-dxc', name: 'Spots' }] };
    expect(isPanelSettings(settings)).toBe(true);
    expect(readSettings({ ...DEFAULT_SETTINGS, panel: settings }).panel).toEqual(settings);
    expect(readSettings({}).panel).toEqual(DEFAULT_PANEL);
    expect(isPanelSettings({ ...settings, entries: [{ ...settings.entries[0], state: 'running' }] })).toBe(false);
    expect(isPanelSettings({ ...settings, entries: [{ ...settings.entries[0], program: 'terminal-test' }] })).toBe(false);
    expect(isPanelSettings({ ...settings, entries: [settings.entries[0], settings.entries[0]] })).toBe(false);
    expect(validateSettingsCommand({ type: 'write', key: 'panel', value: settings })).toBe(false);
  });

  it('requires the program minimum in a renderer view', () => {
    const { id, name, version, minimum, connects, screenReader } = parseProgramRegister(json('data/programs.json'));
    const info = { id, name, version, connects, screenReader };
    const view = { ...DEFAULT_PANEL, revision: 0, limits: json('data/program-limits.json'), screenReader: false, renderer: 'auto' as const };
    const receives = (program: unknown) => isTerminalEvent({ type: 'view', view: { ...view, programs: [program] } });
    expect(receives({ ...info, minimum })).toBe(true);
    expect(receives(info)).toBe(false);
    expect(receives({ ...info, minimum: { cols: 501, rows: 24 } })).toBe(false);
  });
});

describe('program panel growth', () => {
  function panel({ height = 300, heightLimit = 650, maxHeight = 725, cols = 91, split = false } = {}) {
    const minimum = { cols: 80, rows: 24 };
    let saved = height;
    let growth: number | 'maximized' | undefined;
    const displayedHeight = () => growth === 'maximized' ? maxHeight : Math.min(growth ?? saved, heightLimit);
    const grid = () => ({ cols: split ? Math.floor(cols / 2) : cols, rows: Math.floor((displayedHeight() - 40) / 16) });
    const measure = async () => grid();
    const showAlone = vi.fn(async () => { split = false; return grid(); });
    const save = vi.fn(async (next: number) => { saved = next; });
    const sizing = terminalPanelSizing(next => { growth = next; }, save);
    return { grid, minimum, displayedHeight, save, showAlone, savedHeight: () => saved,
      grow: () => sizing.grow({ size: grid(), minimum, height: displayedHeight(), heightLimit,
        maximized: growth === 'maximized', showAlone: split ? showAlone : undefined, measure }),
      restore: sizing.restore, resize: sizing.resize };
  }

  it('keeps the current height and split when the starting terminal already fits', async () => {
    const view = panel({ height: 460, cols: 180, split: true });
    await view.grow();
    expect(view.displayedHeight()).toBe(460);
    expect(view.grid()).toEqual({ cols: 90, rows: 26 });
    expect(view.showAlone).not.toHaveBeenCalled();
  });

  it('grows to the first pixel that fits the minimum rows', async () => {
    const view = panel();
    await view.grow();
    expect(view.displayedHeight()).toBe(424);
    expect(view.grid()).toEqual({ cols: 91, rows: 24 });
  });

  it.each([{ heightLimit: 400, maxHeight: 500 }, { heightLimit: 350, maxHeight: 410 }, { cols: 79, maxHeight: 725 }])(
    'caps growth at the maximized height with %o', async options => {
      const view = panel(options);
      await view.grow();
      expect(view.displayedHeight()).toBe(options.maxHeight);
      expect(fitsTerminal(view.grid(), view.minimum)).toBe(options.maxHeight === 500);
    }
  );

  it.each([300, 460])('shows the starting terminal alone when the split is too narrow at %i pixels', async height => {
    const view = panel({ height, split: true });
    await view.grow();
    expect(view.showAlone).toHaveBeenCalledTimes(1);
    expect(view.grid().cols).toBe(91);
    expect(view.displayedHeight()).toBe(Math.max(height, 424));
  });

  it('keeps the saved height through growth and restore, and saves a manual resize', async () => {
    const view = panel();
    await view.grow();
    expect(view.save).not.toHaveBeenCalled();
    expect(view.savedHeight()).toBe(300);
    view.restore();
    expect(view.displayedHeight()).toBe(300);
    await view.grow();
    await view.resize(390);
    expect(view.save.mock.calls).toEqual([[390]]);
    expect(view.savedHeight()).toBe(390);
    expect(view.displayedHeight()).toBe(390);
  });
});

describe('terminal geometry', () => {
  it('waits for a measurable fit and starts at the grid after growth', async () => {
    const screen = new Terminal();
    const send = vi.fn();
    let proposed: { cols: number; rows: number } | undefined;
    let run = 0;
    const sizing = terminalSizing(id, screen, () => proposed, () => run, send);
    try {
      const prepare = vi.fn(async () => { proposed = { cols: 93, rows: 24 }; });
      sizing.start(prepare);
      expect(send).not.toHaveBeenCalled();
      proposed = { cols: 93, rows: 13 };
      sizing.fit();
      expect(prepare.mock.calls).toEqual([[{ cols: 93, rows: 13 }]]);
      expect(send).not.toHaveBeenCalled();
      await Promise.resolve();
      expect(send.mock.calls).toEqual([[{ type: 'start', id, ...proposed }]]);
      expect([screen.cols, screen.rows]).toEqual([93, 24]);

      proposed = { cols: 81, rows: 11 };
      sizing.fit(); // the broker has yet to assign the run
      run = 3;
      sizing.report();
      sizing.fit(); // unchanged grid still reaches the PTY
      proposed = { cols: 680, rows: 425 };
      sizing.fit();
      expect(send.mock.calls.slice(1)).toEqual([
        [{ type: 'resize', id, run, cols: 81, rows: 11 }],
        [{ type: 'resize', id, run, cols: 81, rows: 11 }],
        [{ type: 'resize', id, run, cols: 500, rows: 300 }]
      ]);
      expect([screen.cols, screen.rows]).toEqual([500, 300]);
    } finally { screen.dispose(); }
  });

  it('reasserts the fitted grid when ConPTY announces a foreign size across two pieces', async () => {
    const screen = new Terminal({ allowProposedApi: true });
    const send = vi.fn();
    const sizing = terminalSizing(id, screen, () => ({ cols: 91, rows: 14 }), () => 4, send);
    const write = (bytes: string) => new Promise<void>(done => screen.write(bytes, done));
    try {
      sizing.fit();
      send.mockClear();
      refuseTerminalEscapes(screen, sizing.report);
      await write('\x1b[?9001h\x1b[?1004h\x1b[18t\x1b[8;14;91t\x1b[8;120;');
      expect(send).not.toHaveBeenCalled();
      await write('240t');
      expect(send.mock.calls).toEqual([[{ type: 'resize', id, run: 4, cols: 91, rows: 14 }]]);
      expect([screen.cols, screen.rows]).toEqual([91, 14]);
      expect(screen.modes.sendFocusMode).toBe(false);
    } finally { screen.dispose(); }
  });
});

describe('xterm display-only escape handling', () => {
  it('drops earlier rows after a flood reaches the configured scrollback limit', async () => {
    const limits = json('data/program-limits.json');
    if (!isProgramLimits(limits)) throw new Error('limits are invalid');
    const screen = new Terminal({ allowProposedApi: true, rows: 12, scrollback: limits.scrollback });
    try {
      for (let first = 0; first < 6000; first += 1000) {
        const piece = Array.from({ length: 1000 }, (_, row) => `QG flood ${first + row}\r\n`).join('');
        await new Promise<void>(done => screen.write(piece, done));
      }
      const buffer = screen.buffer.active;
      expect(buffer.length).toBe(limits.scrollback + screen.rows);
      expect(buffer.getLine(0)?.translateToString(true)).not.toBe('QG flood 0');
      expect(buffer.getLine(buffer.length - 2)?.translateToString(true)).toBe('QG flood 5999');
    } finally { screen.dispose(); }
  });

  it('answers the queries a screen library asks at start, to the program only', async () => {
    const screen = new Terminal({ allowProposedApi: true });
    const data = vi.fn();
    screen.onData(data);
    refuseTerminalEscapes(screen);
    const write = (part: string) => new Promise<void>(done => screen.write(part, done));
    try {
      await write('QG\x1b[6n\x1b[5n\x1b[c');
      const replies = data.mock.calls.map(([reply]) => reply).join('');
      expect(replies).toContain('\x1b[1;3R');
      expect(replies).toContain('\x1b[0n');
      expect(replies).toMatch(/\x1b\[\?[\d;]+c/);
    } finally { screen.dispose(); }
  });

  it('consumes OSC 8, OSC 52 and both title commands before other parser handlers', async () => {
    const screen = new Terminal({ allowProposedApi: true });
    const fallback = vi.fn(() => true);
    const title = vi.fn();
    const data = vi.fn();
    for (const osc of [0, 2, 8, 52]) screen.parser.registerOscHandler(osc, fallback);
    screen.onTitleChange(title);
    screen.onData(data);
    refuseTerminalEscapes(screen);
    const write = (part: string) => new Promise<void>(done => screen.write(part, done));
    try {
      await write('\x1b]0;Bad title\x07\x1b]2;Bad title\x1b\\\x1b]8;;https://exam');
      await write('ple.invalid/\x07QG sample link\x1b]8;;\x07\x1b]52;c;dGVzdA==\x07\x1b[8;120;240t\x1b[6n');
      expect(fallback, 'OSC 8 must not reach a link handler').not.toHaveBeenCalled();
      expect(title).not.toHaveBeenCalled();
      // The cursor-position query alone is answered, to the program.
      expect(data.mock.calls.map(([reply]) => reply)).toEqual(['\x1b[1;15R']);
      expect(screen.buffer.active.getLine(0)?.translateToString(true)).toBe('QG sample link');
      expect(screen.rows).toBe(24);
    } finally { screen.dispose(); }
  });
});
