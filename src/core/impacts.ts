// Meteor impacts: a bowl-shaped crater with a raised rim and a central peak,
// an ejecta blanket, shock-melted crust feeding volcanism (large impacts), and a
// dust-and-soot "impact winter" that cools the whole planet for a while.
//
// Sizes are in grid spacings (~220 km at level 5) so craters stay visible on the
// simulation grid; real craters this wide are very rare, but this is a fantasy map.

import { cellsWithinHops, nearestCell, gridScale } from './icosphere.ts';
import { RockType } from './types.ts';
import type { WorldState } from './world.ts';

export interface ImpactSpec {
  /** Crater radius, in reference-grid spacings (~220 km; see gridScale). */
  radius: number;
  /** Floor depth below the pre-impact surface (m). */
  depth: number;
  /** Rim height above the pre-impact surface (m). */
  rim: number;
  /** Global cooling right after impact (°C); decays each tick. */
  winter: number;
  /** Magma pressure added at ground zero (eruption threshold is 1). */
  magma: number;
}

export const IMPACT_SIZES = {
  small: { radius: 1.6, depth: 1400, rim: 500, winter: 1.5, magma: 0 },
  large: { radius: 3, depth: 3000, rim: 1100, winter: 5, magma: 1.2 },
  cataclysmic: { radius: 5, depth: 5000, rim: 1800, winter: 12, magma: 3 },
} as const satisfies Record<string, ImpactSpec>;

export type ImpactSize = keyof typeof IMPACT_SIZES;
export const IMPACT_SIZE_NAMES: ImpactSize[] = ['small', 'large', 'cataclysmic'];

/** Fraction of the impact winter that remains after each tick. */
export const WINTER_DECAY = 0.92;

export interface ImpactRecord {
  /** Degrees. */
  lat: number;
  lon: number;
  size: ImpactSize;
  /** Simulation year of the impact. */
  year: number;
  /** True if it struck the ocean. */
  ocean: boolean;
}

/** Strike the planet at unit vector (x, y, z). Returns what happened. */
export function impact(state: WorldState, x: number, y: number, z: number, size: ImpactSize): ImpactRecord {
  const spec: ImpactSpec = IMPACT_SIZES[size];
  const grid = state.grid;
  const pos = grid.positions;
  const l = Math.hypot(x, y, z) || 1;
  x /= l; y /= l; z /= l;
  const centre = nearestCell(grid, x, y, z);
  const ocean = state.elevation[centre] < state.seaLevel;
  const R = spec.radius * gridScale(grid); // in this grid's spacings
  const cells: number[] = [];
  cellsWithinHops(grid, centre, Math.ceil(R * 2.6) + 1, cells);
  for (const i of cells) {
    const dot = Math.min(1, pos[i * 3] * x + pos[i * 3 + 1] * y + pos[i * 3 + 2] * z);
    const r = Math.acos(dot) / grid.spacing / R; // distance in crater radii
    let dz: number;
    if (r < 1) {
      // Bowl rising to the rim, plus a central peak.
      dz = -spec.depth * (1 - r * r) + spec.rim * r ** 4 + 0.3 * spec.depth * Math.exp(-((r / 0.22) ** 2));
      state.rockType[i] = RockType.Sedimentary; // impact breccia
      state.sediment[i] = 0;
    } else {
      // Rim falling off into an ejecta blanket.
      dz = spec.rim * Math.exp(-(((r - 1) / 0.35) ** 2)) + 0.18 * spec.rim * r ** -3;
    }
    state.elevation[i] += dz;
    if (spec.magma > 0) state.magmaPressure[i] += spec.magma * Math.exp(-(r * r) / 0.5);
  }
  state.impactWinter = Math.max(state.impactWinter, spec.winter);
  return {
    lat: (Math.asin(y) * 180) / Math.PI,
    lon: (Math.atan2(x, z) * 180) / Math.PI,
    size,
    year: state.simulationYear,
    ocean,
  };
}

/** Unit vector for a latitude/longitude in degrees (globe convention). */
export function unitVector(latDeg: number, lonDeg: number): [number, number, number] {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
}
