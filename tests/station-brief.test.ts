// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { activeStationBrief } from '../packages/main/station-brief.js';
import { fromAdifLocation, type GridPosition, type StationsView } from '../packages/storage/station-contract.js';
import { isStorageReply, validateStorageCommand } from '../packages/storage/storage-contract.js';

const ID = '0b6f4a2e-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const view = (place: Record<string, string>, activePosition?: GridPosition, active: string | null = ID): StationsView =>
  ({ list: [{ id: ID, name: 'Home', place, notes: 'Gate code 4417' }], defaults: {}, active, activePosition, checked: true });

describe('the active station for an extension', () => {
  it('forwards Storage’s grid and position and omits the notes and other fields', () => {
    const position = { latitude: 43.5, longitude: -117 };
    expect(activeStationBrief(view({ MY_GRIDSQUARE: 'DN13', MY_STATE: 'ID' }, position)))
      .toEqual({ name: 'Home', grid: 'DN13', ...position });
  });

  it('forwards the position of a grid line across the date line', () => {
    const position = { latitude: 0.5, longitude: 180 };
    expect(activeStationBrief(view({ MY_VUCC_GRIDS: 'RJ90,AJ00' }, position)))
      .toEqual({ name: 'Home', grid: 'RJ90,AJ00', ...position });
  });

  it('omits the position when absent from Storage’s view', () => {
    expect(activeStationBrief(view({ MY_GRIDSQUARE: 'DN13' }))).toEqual({ name: 'Home', grid: 'DN13' });
    expect(activeStationBrief(view({ MY_POTA_REF: 'US-0001' }))).toEqual({ name: 'Home' });
    expect(activeStationBrief(view({ MY_GRIDSQUARE: 'DN13' }, undefined, null))).toBeNull();
    expect(activeStationBrief(undefined)).toBeNull();
  });
});

describe('grid results crossing the Storage boundary', () => {
  it('requires a typed, bounded grid-area command', () => {
    expect(validateStorageCommand({ type: 'grid-area', grid: 'DN13' })).toBe(true);
    for (const grid of [13, 'D'.repeat(101), 'DN\t3', '<DN13>']) {
      expect(validateStorageCommand({ type: 'grid-area', grid })).toBe(false);
    }
    expect(validateStorageCommand({ type: 'grid-area', grid: 'DN13', south: 43 })).toBe(false);
  });

  it('accepts ordered, finite bounds or a refused grid', () => {
    const reply = { ok: true, status: { state: 'ready' }, gridArea: { south: 43, west: -118, north: 44, east: -116 } };
    expect(isStorageReply(reply)).toBe(true);
    expect(isStorageReply({ ...reply, gridArea: null })).toBe(true);
    for (const extra of [{ south: NaN }, { west: '-118' }, { north: 42 }, { east: -115 }, { extra: 0 }]) {
      expect(isStorageReply({ ...reply, gridArea: { ...reply.gridArea, ...extra } })).toBe(false);
    }
  });

  it('requires an active Location and geographic coordinates for a supplied position', () => {
    const reply = (stations: StationsView) => ({ ok: true, status: { state: 'ready', stations } });
    expect(isStorageReply(reply(view({ MY_VUCC_GRIDS: 'RJ90,AJ00' }, { latitude: 0.5, longitude: 180 })))).toBe(true);
    expect(isStorageReply(reply(view({}, { latitude: 91, longitude: 0 })))).toBe(false);
    expect(isStorageReply(reply(view({}, { latitude: 43, longitude: -117 }, null)))).toBe(false);
  });
});

describe('ADIF’s Location', () => {
  it('reads ADIF’s XDDD MM.MMM', () => {
    expect(fromAdifLocation('N043 37.500')).toBeCloseTo(43.625, 6);
    expect(fromAdifLocation('S033 52.128')).toBeCloseTo(-33.8688, 4);
    expect(fromAdifLocation('W000 00.006')).toBeCloseTo(-0.0001, 6);
    for (const bad of ['N091 00.000', 'X043 37.500', '43.625', 'N043 60.000', undefined]) expect(fromAdifLocation(bad)).toBeUndefined();
  });
});
