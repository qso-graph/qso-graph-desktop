// SPDX-License-Identifier: GPL-3.0-or-later
import type { IParser, Terminal } from '@xterm/xterm';

export function refuseTerminalEscapes(parser: IParser): void {
  const refuse = () => true;
  // Title, links, clipboard, and palette commands (including color queries).
  // The parser handles BEL, ST and sequences split across IPC messages.
  for (const osc of [0, 1, 2, 4, 8, 10, 11, 12, 52, 104, 110, 111, 112]) parser.registerOscHandler(osc, refuse);
  for (const id of [
    { final: 't' }, { final: 'c' }, { prefix: '>', final: 'c' },
    { final: 'n' }, { prefix: '?', final: 'n' }, { intermediates: '$', final: 'p' },
    { prefix: '?', intermediates: '$', final: 'p' }
  ]) parser.registerCsiHandler(id, refuse);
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
export function openTerminal(terminal: Terminal, host: HTMLElement): () => void {
  const document = host.ownerDocument;
  const sheets = new Set<CSSStyleSheet>();
  const original = document.createElement;
  const descriptor = Object.getOwnPropertyDescriptor(document, 'createElement');
  const nativeCreate = original.bind(document);
  function create(tag: string, options?: ElementCreationOptions): HTMLElement {
    const element = nativeCreate(tag === 'style' ? 'template' : tag, options);
    if (tag === 'style') {
      const sheet = new CSSStyleSheet();
      sheets.add(sheet);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      Object.defineProperty(element, 'textContent', { set: (css: string) => sheet.replaceSync(css) });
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
  // The viewport uses the original window document while open() creates it.
  // Restrict that override to this synchronous call.
  Object.defineProperty(document, 'createElement', { configurable: true, value: create });
  function dispose(): void {
    terminal.dispose();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => !sheets.has(sheet));
  }
  try { terminal.open(host); }
  catch (error) { dispose(); throw error; }
  finally {
    if (descriptor) Object.defineProperty(document, 'createElement', descriptor);
    else Reflect.deleteProperty(document, 'createElement');
  }
  return dispose;
}

export interface TerminalScreenPort {
  focus(): void;
  reset(): void;
  write(bytes: Uint8Array, done: () => void): void;
  size(): { cols: number; rows: number };
}
