// SPDX-License-Identifier: GPL-3.0-or-later
export interface NativeLibrary {
  gridBounds(grid: string, countyPreview?: boolean): {
    south: number; west: number; north: number; east: number;
  } | null;
  gridCentre(grid: string): { latitude: number; longitude: number } | null;
  gridOf(latitude: number, longitude: number, length: 2 | 4 | 6 | 8): string | null;
  gridPosition(grids: string): { latitude: number; longitude: number } | null;
}
