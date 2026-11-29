// SPDX-License-Identifier: GPL-3.0-or-later
import { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';
import type { TerminalCommand } from '../terminals/terminal-contract.js';
import { MAX_TERMINAL_COLS, MAX_TERMINAL_ROWS, type TerminalSize } from '../terminals/program-register.js';

type PrepareStart = (size: TerminalSize) => Promise<void>;
export type TerminalSizeCommand = Extract<TerminalCommand, { type: 'start' | 'resize' }>;

export function terminalSizing(id: string, screen: Pick<Terminal, 'cols' | 'rows' | 'resize' | 'refresh'>,
  propose: () => TerminalSize | undefined, run: () => number, send: (command: TerminalSizeCommand) => void) {
  let startRequested: PrepareStart | 'preparing' | 'ready' | undefined;
  let fitted = false;
  function report(): void {
    const generation = run();
    if (fitted && generation) send({ type: 'resize', id, run: generation, cols: screen.cols, rows: screen.rows });
  }
  function measure(): TerminalSize | undefined {
    const size = propose();
    if (!size || !Number.isInteger(size.cols) || !Number.isInteger(size.rows) || size.cols < 2 || size.rows < 1) return;
    return { cols: Math.min(MAX_TERMINAL_COLS, size.cols), rows: Math.min(MAX_TERMINAL_ROWS, size.rows) };
  }
  function fit(): void {
    const size = measure();
    if (!size || startRequested === 'preparing') return;
    if (typeof startRequested === 'function') {
      const prepare = startRequested;
      startRequested = 'preparing';
      void prepare(size).then(() => {
        startRequested = 'ready';
        fit();
      });
      return;
    }
    screen.resize(size.cols, size.rows);
    screen.refresh(0, screen.rows - 1);
    fitted = true;
    if (startRequested === 'ready') {
      startRequested = undefined;
      send({ type: 'start', id, cols: screen.cols, rows: screen.rows });
    } else report();
  }
  return { fit, measure, report, start(prepare: PrepareStart) {
    if (startRequested === undefined) { startRequested = prepare; fit(); }
  } };
}

export function refuseTerminalEscapes(screen: Terminal, onWindowResize?: () => void): void {
  const parser = screen.parser;
  const refuse = () => true;
  // Title, links, clipboard, and palette commands (including color queries).
  // The parser handles BEL, ST and sequences split across IPC messages.
  for (const osc of [0, 1, 2, 4, 8, 10, 11, 12, 52, 104, 110, 111, 112]) parser.registerOscHandler(osc, refuse);
  // Queries a program asks about its own terminal (cursor position, device
  // status and attributes, mode reports) are answered as any terminal answers
  // them: the reply goes to that program alone and has no other effect. A
  // screen library waits for them at start; refused, `qg-dxc` timed out with
  // "The cursor position could not be read within a normal duration".
  parser.registerCsiHandler({ final: 't' }, values => {
    if (values[0] === 8 && (values[1] !== screen.rows || values[2] !== screen.cols)) onWindowResize?.();
    return true;
  });
  // xterm filters CSI 8 t before even a registered handler sees it. Route
  // it to the consuming handler above only when the PTY needs correction.
  if (onWindowResize) screen.options.windowOptions = { setWinSizeChars: true };
  parser.registerDcsHandler({ intermediates: '$', final: 'q' }, refuse);
  // Terminals send no reports about focus or pointer activity.
  parser.registerCsiHandler({ prefix: '?', final: 'h' }, values =>
    values.some(value => typeof value === 'number' && value >= 1000 && value <= 1016)
    || values.includes(9));
}

function setTerminalAttribute(this: HTMLElement, name: string, value: string): void {
  if (name === 'style') this.style.cssText = value;
  else Element.prototype.setAttribute.call(this, name, value);
}

// xterm's DOM renderer writes its computed styles to style elements and
// attributes. Use CSSOM for those same styles under Desktop's style-src policy.
export function openTerminal(terminal: Terminal, host: HTMLElement, webglWanted = true): () => void {
  const document = host.ownerDocument;
  const sheets = new Set<CSSStyleSheet>();
  function create(tag: string, options?: ElementCreationOptions): HTMLElement {
    const element = document.createElement(tag === 'style' ? 'template' : tag, options);
    if (tag === 'style') {
      const sheet = new CSSStyleSheet();
      sheets.add(sheet);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      Object.defineProperty(element, 'textContent', { set: (css: string) => sheet.replaceSync(css) });
      Object.defineProperty(element, 'remove', { value: () => {
        element.parentNode?.removeChild(element);
        sheets.delete(sheet);
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(active => active !== sheet);
      } });
    } else if (tag === 'span') {
      Object.defineProperty(element, 'setAttribute', { value: setTerminalAttribute });
    }
    return element;
  }
  terminal.options.documentOverride = new Proxy(document, {
    get(target, key) {
      if (key === 'createElement') return create;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) as unknown : value;
    }
  });
  function dispose(): void {
    try { terminal.dispose(); }
    finally { document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => !sheets.has(sheet)); }
  }
  try { terminal.open(host); }
  catch (error) { dispose(); throw error; }
  if (!webglWanted) return dispose;
  const webgl = new WebglAddon();
  try {
    terminal.loadAddon(webgl);
    webgl.onContextLoss(() => webgl.dispose());
  } catch {
    // xterm keeps its DOM renderer when WebGL initialization fails.
    webgl.dispose();
  }
  return dispose;
}

export interface TerminalScreenPort {
  focus(): void;
  reset(): void;
  write(bytes: Uint8Array, done: () => void): void;
  measure(): TerminalSize | undefined;
  start(prepare: PrepareStart): void;
}
