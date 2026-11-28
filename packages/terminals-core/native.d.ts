// SPDX-License-Identifier: GPL-3.0-or-later
export interface TerminalEnvironment {
  home: string;
  lang?: string;
  lcAll?: string;
  xdgConfigHome?: string;
  userProfile?: string;
  appData?: string;
  localAppData?: string;
  systemRoot?: string;
  fixturePtyHex?: string;
}

export interface NativeTerminal {
  pid(): number;
  input(bytes: Uint8Array): boolean;
  resize(cols: number, rows: number): boolean;
  stop(grace: number): boolean;
  readPiece(): Uint8Array | null;
  drained(): boolean;
  exitStatus(): { code: number; signal?: string } | null;
  dispose(): void;
}

export interface NativeTerminals {
  TerminalProcess: new (path: string, args: string[], env: TerminalEnvironment, cols: number, rows: number, pieceBytes: number) => NativeTerminal;
}
