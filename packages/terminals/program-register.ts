// SPDX-License-Identifier: GPL-3.0-or-later
const releaseAssets = {
  'linux-arm64': 'linux-arm64.tar.gz',
  'linux-x64': 'linux-x86_64.tar.gz',
  'mac-arm64': 'macos-arm64.tar.gz',
  'win-x64': 'windows-x86_64.zip'
} as const;

export type ProgramPlatform = keyof typeof releaseAssets;
interface Asset { file: string; sha256: string }
export const MAX_TERMINAL_COLS = 500;
export const MAX_TERMINAL_ROWS = 300;
export interface TerminalSize { cols: number; rows: number }
export interface ProgramInfo {
  id: 'qg-dxc' | 'terminal-test'; name: string; version: string;
  minimum: TerminalSize; connects: string; screenReader: string;
}
export interface Program extends ProgramInfo { id: 'qg-dxc'; args: ['tui']; assets: Record<ProgramPlatform, Asset> }
export interface ProgramLimits { terminals: number; scrollback: number; stopGraceMs: number; pieceBytes: number; drawIntervalMs: number }

export function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
export const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
export const line = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value);

export function isProgramMinimum(value: unknown): value is TerminalSize {
  return fields(value, ['cols', 'rows']) && integer(value.cols, 1, MAX_TERMINAL_COLS)
    && integer(value.rows, 1, MAX_TERMINAL_ROWS);
}

export function parseProgramRegister(value: unknown): Program {
  if (!Array.isArray(value) || value.length !== 1) throw new Error('The program register must contain QG DX Cluster.');
  const row: unknown = value[0];
  const platforms = Object.keys(releaseAssets) as ProgramPlatform[];
  if (!fields(row, ['id', 'name', 'version', 'args', 'minimum', 'connects', 'screenReader', 'assets'])
    || row.id !== 'qg-dxc' || row.name !== 'QG DX Cluster' || row.version !== '0.7.1'
    || !Array.isArray(row.args) || row.args.length !== 1 || row.args[0] !== 'tui'
    || !isProgramMinimum(row.minimum) || !line(row.connects, 1000) || !line(row.screenReader, 1000)) {
    throw new Error('The QG DX Cluster program row is invalid.');
  }
  const assets = row.assets;
  if (!fields(assets, platforms)) throw new Error('The QG DX Cluster platforms are invalid.');
  for (const platform of platforms) {
    const asset = assets[platform];
    if (!fields(asset, ['file', 'sha256']) || asset.file !== `qg-dxc-${row.version}-${releaseAssets[platform]}`
      || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)) {
      throw new Error('A QG DX Cluster release asset is invalid.');
    }
  }
  return row as unknown as Program;
}

export function isProgramLimits(value: unknown): value is ProgramLimits {
  return fields(value, ['terminals', 'scrollback', 'stopGraceMs', 'pieceBytes', 'drawIntervalMs'])
    && integer(value.terminals, 1, 4) && integer(value.scrollback, 1, 5000)
    && integer(value.stopGraceMs, 1, 3000) && integer(value.pieceBytes, 1, 65536)
    && integer(value.drawIntervalMs, 16, 1000);
}

export const programBinary = (platform: string) => platform === 'win32' ? 'qg-dxc.exe' : 'qg-dxc';
