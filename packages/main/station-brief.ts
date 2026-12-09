// SPDX-License-Identifier: GPL-3.0-or-later
// The active station as an extension may see it (QGD-HOM-0009, QGD-STN-0003).
//
// Built field by field rather than passed through, as personaBriefs is: an
// extension is given the name, the grid, and the position QG Storage derived
// from that grid in decimal degrees.
//
// Pure, so every case is a unit test.
import type { StationBrief } from '../extension-api/api-contract.js';
import type { StationsView } from '../storage/station-contract.js';

export function activeStationBrief(view: StationsView | undefined): StationBrief | null {
  if (!view || view.active === null) return null;
  const station = view.list.find(entry => entry.id === view.active);
  if (!station) return null;
  const grid = station.place.MY_GRIDSQUARE ?? station.place.MY_VUCC_GRIDS;
  const position = view.activePosition;
  return {
    name: station.name,
    ...(grid ? { grid } : {}),
    ...(position ? { latitude: position.latitude, longitude: position.longitude } : {})
  };
}
