// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type { NativeLibrary } from '../packages/library-core/native.js';

type Bounds = ReturnType<NativeLibrary['gridBounds']>;
type Position = ReturnType<NativeLibrary['gridCentre']>;
type Precision = Parameters<NativeLibrary['gridOf']>[2];

const grids = createRequire(import.meta.url)('../dist/native/library.node') as NativeLibrary;
const vectors: {
  seed: number;
  locators: [string, Bounds, Position][];
  positions: [number, number, Precision, string | null][];
  positionLists: [string, Position][];
} = JSON.parse(readFileSync(new URL('./fixtures/grid-vectors.json', import.meta.url), 'utf8'));

// The baseline records the old answers, including these values the library refuses.
const refusedLocators = new Set(['DN 3', 'DN13tp4 ', 'DN\t3', 'DN\u00a03', 'Dı13', 'DN13ſp']);
const refusedLists = new Set(['DN13,DN 3', 'Dı13,DN13']);

function close(actual: Record<string, number> | null, expected: Record<string, number> | null, label: string) {
  if (expected === null) {
    assert.equal(actual, null, label);
    return;
  }
  assert.ok(actual, label);
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), label);
  for (const [axis, degrees] of Object.entries(expected)) {
    assert.ok(Math.abs(actual[axis] - degrees) <= 1e-9, `${label} ${axis}`);
  }
}

describe('library.node against the TypeScript grid baseline', () => {
  it('matches every field and square, and the sampled subsquares and extended squares', () => {
    expect(vectors.seed).toBe(230);
    expect(vectors.locators).toHaveLength(34_738);
    for (const length of [2, 4]) {
      const valid = vectors.locators.filter(([grid, bounds]) => grid.length === length && bounds && !refusedLocators.has(grid));
      expect(new Set(valid.map(([grid]) => grid)).size).toBe(length === 2 ? 324 : 32_400);
    }
    for (const [grid, bounds, centre] of vectors.locators) {
      if (refusedLocators.has(grid)) {
        assert.ok(bounds && centre, `legacy acceptance of ${JSON.stringify(grid)}`);
        assert.equal(grids.gridBounds(grid), null, JSON.stringify(grid));
        assert.equal(grids.gridCentre(grid), null, JSON.stringify(grid));
      } else {
        close(grids.gridBounds(grid), bounds, `bounds of ${JSON.stringify(grid)}`);
        close(grids.gridCentre(grid), centre, `centre of ${JSON.stringify(grid)}`);
      }
    }
    expect(vectors.locators.filter(([grid]) => refusedLocators.has(grid))).toHaveLength(refusedLocators.size);
  });

  it('matches the grid holding sampled positions, poles, date-line points and cell edges', () => {
    expect(vectors.positions).toHaveLength(2_160);
    for (const [latitude, longitude, precision, grid] of vectors.positions) {
      assert.equal(grids.gridOf(latitude, longitude, precision), grid, `${latitude}, ${longitude} at ${precision}`);
    }
  });

  it('matches the positions of grid lists and refuses a list with an invalid grid', () => {
    expect(vectors.positionLists).toHaveLength(19);
    for (const [list, position] of vectors.positionLists) {
      if (refusedLists.has(list)) assert.ok(position, `legacy acceptance of ${JSON.stringify(list)}`);
      close(grids.gridPosition(list), refusedLists.has(list) ? null : position, JSON.stringify(list));
    }
    expect(vectors.positionLists.filter(([list]) => refusedLists.has(list))).toHaveLength(refusedLists.size);
  });

  it.each([
    ['JJ', 5, 10], ['DN13', 43.5, -117], ['DN13sm', 43.5208, -116.4583], ['FN31pr', 41.7292, -72.7083],
    ['QF56od', -33.8542, 151.2083], ['dn13SM', 43.5208, -116.4583], ['DN13sm46', 43.5271, -116.4625]
  ])('%s is centred at %d, %d', (grid, latitude, longitude) => {
    const centre = grids.gridCentre(grid);
    expect(centre?.latitude).toBeCloseTo(latitude, 3);
    expect(centre?.longitude).toBeCloseTo(longitude, 3);
  });

  it.each([
    [41.7148, -72.7272, 6, 'FN31pr'], [43.6458, -116.375, 6, 'DN13tp'], [-33.8688, 151.2093, 6, 'QF56od'],
    [43.6458, -116.375, 4, 'DN13'], [43.6458, -116.375, 2, 'DN'], [43.5271, -116.4625, 8, 'DN13sm46'],
    [90, 180, 4, 'RR99'], [-90, -180, 4, 'AA00']
  ] as const)('%d, %d to %d characters is %s', (latitude, longitude, precision, grid) => {
    expect(grids.gridOf(latitude, longitude, precision)).toBe(grid);
  });
});
