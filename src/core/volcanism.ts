// Volcanism: subduction-fed magma chambers and eruptions, mantle hotspots
// (fixed in the mantle frame, so moving plates drag island chains away), and
// rift volcanism that maintains mid-ocean ridges.

import { cellsWithinHops, nearestCell, gridScale } from './icosphere.ts';
import type { BoundaryMap } from './plates.ts';
import { randomUnitVector, type Rng } from './random.ts';
import { BoundaryType, RockType } from './types.ts';
import type { WorldState } from './world.ts';

export const MAGMA_RATE = 0.025; // per tectonic time unit at an overriding boundary
export const MAGMA_DECAY = 0.995;
export const ERUPTION_THRESHOLD = 1.0;
export const ERUPTION_SCALE = 300; // metres per unit of magma pressure
export const ERUPTION_MAX = 500;
// Eruption footprint, in reference-grid spacings (~220 km; see gridScale).
export const ERUPTION_SIGMA = 1.0;
export const ERUPTION_RADIUS = 3;
export const TEPHRA_RADIUS = 5;
export const TEPHRA_FRACTION = 0.03; // metres of tephra per metre of eruption, at the vent
export const HOTSPOT_RATE = 150; // metres per tick at the plume centre
export const HOTSPOT_MAX_ELEVATION = 2200;
/**
 * Share of a continental hotspot swell that subsides per tick once the crust has
 * moved off the plume. Under oceans a plume builds volcanic rock (permanent island
 * chains); under continents it only lifts the crust thermally, so a passing
 * continent keeps a dome over the plume, not a straight ridge along its track.
 */
export const SWELL_DECAY = 0.06;
export const RIDGE_TARGET = -1800;
export const RIDGE_RELAXATION = 0.1;
/** Spreading rate (cells per tick) at which rift volcanism reaches full strength. */
export const RIDGE_FULL_SPREAD = 0.05;

/** Mantle plume positions (3–6), biased to sit under ocean. */
export function createHotspots(state: WorldState, rng: Rng): Float32Array {
  const count = 3 + Math.floor(rng() * 4);
  const out = new Float32Array(count * 3);
  let placed = 0;
  for (let attempt = 0; placed < count && attempt < 1000; attempt++) {
    const [x, y, z] = randomUnitVector(rng);
    const c = nearestCell(state.grid, x, y, z);
    const underOcean = state.rockType[c] === RockType.Oceanic;
    if (!underOcean && rng() > 0.2 && attempt < 900) continue;
    out[placed * 3] = x;
    out[placed * 3 + 1] = y;
    out[placed * 3 + 2] = z;
    placed++;
  }
  return out.subarray(0, placed * 3).slice();
}

/** Unit wind vector (3D, tangent) at a cell from state.windU/windV. */
function windAt(state: WorldState, i: number, out: Float64Array): void {
  const p = state.grid.positions;
  const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
  const cl = Math.hypot(x, z);
  // East = (z, 0, -x)/cosLat; North = (-y·x, cosLat², -y·z)/cosLat (for y-up spheres).
  let ex = 1, ey = 0, ez = 0, nx = 0, ny = 0, nz = 1;
  if (cl > 1e-6) {
    ex = z / cl; ey = 0; ez = -x / cl;
    nx = (-y * x) / cl; ny = cl; nz = (-y * z) / cl;
  }
  const u = state.windU[i];
  const v = state.windV[i];
  out[0] = u * ex + v * nx;
  out[1] = u * ey + v * ny;
  out[2] = u * ez + v * nz;
  const l = Math.hypot(out[0], out[1], out[2]);
  if (l > 1e-9) {
    out[0] /= l; out[1] /= l; out[2] /= l;
  }
}

/** Fire an eruption at cell i. Returns the eruption magnitude in metres. */
export function erupt(state: WorldState, i: number): number {
  const grid = state.grid;
  const pos = grid.positions;
  const magnitude = Math.min(ERUPTION_MAX, state.magmaPressure[i] * ERUPTION_SCALE);
  state.magmaPressure[i] = 0;
  const cells: number[] = [];
  const res = gridScale(grid);
  cellsWithinHops(grid, i, Math.ceil(Math.max(ERUPTION_RADIUS, TEPHRA_RADIUS) * res), cells);
  const wind = new Float64Array(3);
  windAt(state, i, wind);
  const hasWind = wind[0] !== 0 || wind[1] !== 0 || wind[2] !== 0;
  const sx = pos[i * 3], sy = pos[i * 3 + 1], sz = pos[i * 3 + 2];
  const tephra = magnitude * TEPHRA_FRACTION;
  for (const j of cells) {
    const jx = pos[j * 3], jy = pos[j * 3 + 1], jz = pos[j * 3 + 2];
    const ang = Math.acos(Math.min(1, sx * jx + sy * jy + sz * jz));
    const d = ang / (grid.spacing * res); // reference spacings
    if (d <= ERUPTION_RADIUS + 0.5) {
      state.elevation[j] += magnitude * Math.exp(-(d * d) / (2 * ERUPTION_SIGMA * ERUPTION_SIGMA));
    }
    if (j !== i && hasWind && d <= TEPHRA_RADIUS + 0.5) {
      const dx = jx - sx, dy = jy - sy, dz = jz - sz;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const downwind = (dx * wind[0] + dy * wind[1] + dz * wind[2]) / dl;
      if (downwind > 0) state.sediment[j] += tephra * downwind * Math.exp(-d / 2.5);
    }
  }
  return magnitude;
}

/**
 * Advance volcanism by one tick. `dt` is tectonic time (subduction-fed magma
 * scales with it); hotspots and ridges run on elapsed ticks.
 * Returns the number of eruptions fired.
 */
export function stepVolcanism(state: WorldState, boundaries: BoundaryMap, dt: number): number {
  const grid = state.grid;
  const n = grid.cellCount;
  const magma = state.magmaPressure;
  const elev = state.elevation;
  const res = gridScale(grid);

  // 1. Magma accumulation at overriding convergent margins; slow decay elsewhere.
  for (let i = 0; i < n; i++) {
    if (boundaries.type[i] === BoundaryType.Convergent && boundaries.overriding[i]) {
      // A finer grid has gridScale times as many margin cells per km of arc.
      magma[i] += (MAGMA_RATE / res) * dt * (0.5 + Math.min(1.5, boundaries.convergence[i] * 5));
    } else {
      magma[i] *= MAGMA_DECAY;
    }
  }

  // 2. Eruptions.
  let eruptions = 0;
  for (let i = 0; i < n; i++) {
    if (magma[i] > ERUPTION_THRESHOLD) {
      erupt(state, i);
      eruptions++;
    }
  }

  // 3. Hotspots: plume heads fixed in the mantle frame.
  const swell = state.swell;
  for (let i = 0; i < n; i++) {
    if (swell[i] <= 0) continue;
    const d = swell[i] * SWELL_DECAY;
    swell[i] -= d;
    elev[i] -= d;
  }
  const raise = (j: number, amount: number) => {
    elev[j] += amount;
    if (state.rockType[j] !== RockType.Oceanic) swell[j] += amount;
    else state.edifice[j] += amount;
  };
  const hs = state.hotspots;
  const ring: number[] = [];
  for (let h = 0; h < hs.length; h += 3) {
    const c = nearestCell(grid, hs[h], hs[h + 1], hs[h + 2], 0);
    if (elev[c] < HOTSPOT_MAX_ELEVATION) raise(c, HOTSPOT_RATE);
    // The plume's flank: one reference spacing around the centre.
    cellsWithinHops(grid, c, res, ring);
    for (const j of ring) {
      if (j !== c && elev[j] < HOTSPOT_MAX_ELEVATION * 0.6) raise(j, HOTSPOT_RATE * 0.35);
    }
  }

  // 4. Rift volcanism keeps mid-ocean ridges near their equilibrium depth, in
  //    proportion to how fast they spread: a stalled ridge cools and subsides
  //    instead of staying a shallow line across the ocean.
  for (let i = 0; i < n; i++) {
    if (boundaries.type[i] === BoundaryType.Divergent && state.rockType[i] === RockType.Oceanic) {
      const spread = Math.min(1, Math.max(0, -boundaries.convergence[i]) / RIDGE_FULL_SPREAD);
      elev[i] += (RIDGE_TARGET - elev[i]) * RIDGE_RELAXATION * spread;
    }
  }
  return eruptions;
}
