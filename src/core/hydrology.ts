// Hydrology: global sea level from water volume, priority-flood flow routing
// with depression filling (lakes), flow accumulation and slope.
// River incision and sediment transport live in erosion.ts so they run once per tick.

import { MinHeap } from './heap.ts';
import { gridScale, type IcoGrid } from './icosphere.ts';
import type { WorldState } from './world.ts';

export const EARTH_RADIUS_M = 6_371_000;
/** Vertical exaggeration applied when converting elevation drops to slope angles. */
export const VERTICAL_EXAGGERATION = 60;
/**
 * Upstream drainage above which a cell is a river. Each land cell contributes
 * 0.25 + precipitation (~0.4–0.8), so 5 ≈ 8–12 upstream cells at level 5
 * (~2000 km of drainage; post-catastrophe continents are too narrow for 50).
 */
export const RIVER_THRESHOLD = 5;

/** RIVER_THRESHOLD for a grid: drainage counts cells, so it scales with cell area. */
export function riverThreshold(grid: IcoGrid): number {
  return RIVER_THRESHOLD * gridScale(grid) ** 2;
}
const FILL_EPSILON = 0.01;
const LAKE_MIN_DEPTH = 1;

/**
 * Find the sea level whose flooded basin volume equals `volume`:
 * sum over cells of max(0, seaLevel - elevation) == volume (equal-area cells).
 */
export function solveSeaLevel(elevation: Float32Array, volume: number): number {
  const n = elevation.length;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) {
    if (elevation[i] < lo) lo = elevation[i];
    if (elevation[i] > hi) hi = elevation[i];
  }
  hi += volume / n + 1;
  for (let it = 0; it < 40; it++) {
    const mid = (lo + hi) / 2;
    let v = 0;
    for (let i = 0; i < n; i++) {
      const d = mid - elevation[i];
      if (d > 0) v += d;
    }
    if (v > volume) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

/** Distance in metres between two neighboring cells. */
export function cellDistanceMeters(state: WorldState, a: number, b: number): number {
  const p = state.grid.positions;
  const d = p[a * 3] * p[b * 3] + p[a * 3 + 1] * p[b * 3 + 1] + p[a * 3 + 2] * p[b * 3 + 2];
  return Math.acos(Math.min(1, Math.max(-1, d))) * EARTH_RADIUS_M;
}

/** Slope angle (radians, exaggerated) for an elevation drop over a horizontal distance. */
export function slopeAngle(drop: number, distanceMeters: number): number {
  return Math.atan((drop * VERTICAL_EXAGGERATION) / distanceMeters);
}

/** Minimum land fraction the post-flood world drains toward (see sequesterExcessWater). */
export const MIN_LAND_FRACTION = 0.25;
/** Share of the excess water returned to the mantle per tick. */
export const SEQUESTRATION_RATE = 0.06;

/**
 * Mantle hydration: subducting slabs carry flood water back into the mantle.
 * Only water above the volume that would leave MIN_LAND_FRACTION of the planet dry
 * counts as excess; a share of it is removed each tick. Returns the volume removed.
 * Without this, settings that open few new basins (slow plates, extra water) stay
 * permanently drowned.
 */
export function sequesterExcessWater(state: WorldState, rate = SEQUESTRATION_RATE): number {
  const elev = state.elevation;
  const n = elev.length;
  const sorted = Float32Array.from(elev).sort();
  const limit = sorted[Math.min(n - 1, Math.floor(n * (1 - MIN_LAND_FRACTION)))];
  let capacity = 0;
  for (let i = 0; i < n; i++) {
    const d = limit - elev[i];
    if (d > 0) capacity += d;
  }
  const excess = state.totalWaterVolume - capacity;
  if (excess <= 0) return 0;
  const removed = excess * rate;
  state.totalWaterVolume -= removed;
  return removed;
}

export interface HydrologyResult {
  /** Cells in the order they were removed from the priority queue (low to high). */
  order: Int32Array;
  /** Depression-filled surface. */
  filled: Float32Array;
}

export function stepHydrology(state: WorldState): HydrologyResult {
  const grid = state.grid;
  const n = grid.cellCount;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const elev = state.elevation;

  // 1. Sea level and ocean flooding.
  const sea = solveSeaLevel(elev, state.totalWaterVolume);
  state.seaLevel = sea;

  // 2. Priority flood from every ocean cell.
  const filled = new Float32Array(n);
  const order = new Int32Array(n);
  const done = new Uint8Array(n);
  const flowDir = state.flowDir;
  const heap = new MinHeap(n);
  for (let i = 0; i < n; i++) {
    if (elev[i] < sea) {
      filled[i] = elev[i];
      flowDir[i] = -1;
      done[i] = 1;
      heap.push(elev[i], i);
    }
  }
  if (heap.size === 0) {
    // No ocean at all: drain to the lowest cell.
    let lowest = 0;
    for (let i = 1; i < n; i++) if (elev[i] < elev[lowest]) lowest = i;
    filled[lowest] = elev[lowest];
    flowDir[lowest] = -1;
    done[lowest] = 1;
    heap.push(elev[lowest], lowest);
  }
  let oc = 0;
  while (heap.size > 0) {
    const c = heap.pop();
    order[oc++] = c;
    const fc = filled[c];
    for (let k = off[c], e = off[c + 1]; k < e; k++) {
      const j = list[k];
      if (done[j]) continue;
      done[j] = 1;
      // Cells with no lower outlet are raised to their spill level (lakes).
      filled[j] = Math.max(elev[j], fc + FILL_EPSILON);
      flowDir[j] = c;
      heap.push(filled[j], j);
    }
  }

  // 3. Standing water: ocean below sea level, lakes in filled depressions.
  const water = state.waterDepth;
  for (let i = 0; i < n; i++) {
    if (elev[i] < sea) water[i] = sea - elev[i];
    else {
      const lake = filled[i] - elev[i];
      water[i] = lake > LAKE_MIN_DEPTH ? lake : 0;
    }
  }

  // 4. Flow accumulation, from the highest cells down, weighted by precipitation.
  const acc = state.flowAccumulation;
  for (let i = 0; i < n; i++) acc[i] = elev[i] < sea ? 0 : 0.25 + state.precipitation[i];
  for (let k = n - 1; k >= 0; k--) {
    const c = order[k];
    const d = flowDir[c];
    if (d >= 0 && elev[d] >= sea) acc[d] += acc[c];
  }

  // 5. Slope toward the downstream neighbor.
  const slope = state.slope;
  for (let i = 0; i < n; i++) {
    const d = flowDir[i];
    if (d < 0) {
      slope[i] = 0;
      continue;
    }
    const drop = Math.max(0, elev[i] - Math.max(elev[d], sea));
    slope[i] = slopeAngle(drop, cellDistanceMeters(state, i, d));
  }
  return { order, filled };
}

/** Whether a cell carries a river at the current threshold. */
export function isRiver(state: WorldState, i: number): boolean {
  return state.elevation[i] >= state.seaLevel && state.flowAccumulation[i] > riverThreshold(state.grid);
}
