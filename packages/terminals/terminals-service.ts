// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NativeTerminal, NativeTerminals, TerminalEnvironment } from '../terminals-core/native.js';
import { isProgramLimits, parseProgramRegister, programBinary } from './program-register.js';
import { isToTerminals, type FromTerminals, type TerminalExit } from './terminal-contract.js';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const native = require(join(here, '..', 'native', 'terminals.node')) as NativeTerminals;
const data = join(here, '..', '..', 'data');
const limits: unknown = JSON.parse(readFileSync(join(data, 'program-limits.json'), 'utf8'));
if (!isProgramLimits(limits)) throw new Error('Invalid program limits.');
const policy = limits;
const program = parseProgramRegister(JSON.parse(readFileSync(join(data, 'programs.json'), 'utf8')));
const parent = process.parentPort;
const post = (message: FromTerminals) => parent.postMessage(message);
const [root, mode, home] = process.argv.slice(2);
const fixtureEnabled = mode === 'test';
const fixture = process.platform === 'win32' ? 'qg-terminal-fixture.exe' : 'qg-terminal-fixture';
const report = fixtureEnabled && process.env.QG_DESKTOP_TERMINAL_REPORT;
const environment: TerminalEnvironment = { home, lang: process.env.LANG, lcAll: process.env.LC_ALL,
  xdgConfigHome: process.env.XDG_CONFIG_HOME, userProfile: process.env.USERPROFILE, appData: process.env.APPDATA,
  localAppData: process.env.LOCALAPPDATA, systemRoot: process.env.SystemRoot };

interface Session {
  run: number;
  pty: NativeTerminal;
  seq: number;
  waiting: boolean;
  exit: TerminalExit | null;
}
const sessions = new Map<string, Session>();
let closing = false;
let timer: ReturnType<typeof setInterval> | undefined;

function programPath(test: boolean): string {
  if (!root || !isAbsolute(root)) throw new Error('Invalid program directory.');
  const base = test ? realpathSync(join(here, '..', '..')) : realpathSync(join(root, '..'));
  const file = test ? join(base, 'packages', 'terminals-core', 'target', 'release', 'examples', fixture)
    : join(base, basename(root), programBinary(process.platform));
  if (realpathSync(file) !== file) throw new Error('Invalid program path.');
  return file;
}

function pump(): void {
  for (const [id, session] of sessions) {
    const { pty, run } = session;
    session.exit ??= pty.exitStatus();
    if (!session.waiting && !closing) {
      const bytes = pty.readPiece();
      if (bytes) {
        session.waiting = true;
        post({ type: 'output', id, run, seq: ++session.seq, bytes });
      }
    }
    if (session.exit && (closing || (!session.waiting && pty.drained()))) {
      const { code, signal } = session.exit;
      pty.dispose();
      sessions.delete(id);
      post({ type: 'exit', id, run, exit: typeof signal === 'string' ? { code, signal } : { code } });
    }
  }
  if (sessions.size === 0) {
    clearInterval(timer);
    timer = undefined;
    if (closing) post({ type: 'closed' });
  }
}

parent.on('message', event => {
  const message: unknown = event.data;
  if (!isToTerminals(message) || closing) return;
  if (message.type === 'shutdown') {
    closing = true;
    for (const { pty } of sessions.values()) pty.stop(policy.stopGraceMs);
    pump();
    return;
  }
  const { id, run } = message;
  const session = sessions.get(id);
  if (message.type === 'start') {
    if (session || sessions.size >= policy.terminals || (message.program !== program.id && !fixtureEnabled)) return;
    const test = message.program === 'terminal-test';
    try {
      const env = test && report ? { ...environment, fixturePtyHex: join(report, `${id}-${run}.hex`) } : environment;
      const pty = new native.TerminalProcess(programPath(test), test ? ['tui'] : program.args, env,
        message.cols, message.rows, policy.pieceBytes);
      sessions.set(id, { run, pty, seq: 0, waiting: false, exit: null });
      post({ type: 'started', id, run, pid: pty.pid() });
      timer ??= setInterval(pump, policy.drawIntervalMs);
    } catch {
      post({ type: 'failed', id, run });
    }
    return;
  }
  if (!session || session.run !== run) return;
  switch (message.type) {
    case 'input': session.pty.input(Buffer.from(message.bytes)); break;
    case 'resize': session.pty.resize(message.cols, message.rows); break;
    case 'stop': session.pty.stop(policy.stopGraceMs); break;
    case 'ack': if (message.seq === session.seq) session.waiting = false; break;
  }
});
