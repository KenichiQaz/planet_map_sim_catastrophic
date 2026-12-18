// Pre-event supercontinent: one connected landmass with gentle relief, a
// shallow surrounding ocean, and pressurized water beneath the interior.

import { MinHeap } from '../core/heap.ts';
import { nearestCell, gridScale } from '../core/icosphere.ts';
import { mulberry32, deriveSeed, randomUnitVector } from '../core/random.ts';
import { RockType, type SimParams } from '../core/types.ts';
import type { WorldState } from '../core/world.ts';
import { createNoise } from './noise.ts';

export const CONTINENT_COVERAGE = 0.6;
export const MIN_LAND_ELEVATION = 50;
export const MAX_LAND_ELEVATION = 560;
export const OCEAN_BASE_DEPTH = -150;
/**
 * Subsurface water stored beneath the continent, in metres of water spread over
 * the whole planet (so total = this × cellCount × subSurfaceWaterMultiplier).
 * Tuned so the post-flood oceans fill the new basins and leave ~30–45% land.
 */
export const SUBSURFACE_WATER_PER_CELL = 1500;
/** Separate subsurface water reservoirs under the supercontinent. */
export const RESERVOIR_COUNT = 6;
/** Reservoir radius (radians, gaussian sigma; ~1,300 km). */
export const RESERVOIR_RADIUS = 0.2;

export function buildSupercontinent(state: WorldState, params: SimParams): void {
  const grid = state.grid;
  const n = grid.cellCount;
  const pos = grid.positions;
  const rng = mulberry32(deriveSeed(params.seed, 1));
  const shapeNoise = createNoise(deriveSeed(params.seed, 2));
  const reliefNoise = createNoise(deriveSeed(params.seed, 3));

  // 1. Continent mask: priority flood from a random seed point, where the
  //    priority is the noise-perturbed angular distance. Connected by construction.
  const [sx, sy, sz] = randomUnitVector(rng);
  const start = nearestCell(grid, sx, sy, sz);
  const isLand = new Uint8Array(n);
  const queued = new Uint8Array(n);
  const heap = new MinHeap(n);
  const priority = (i: number) => {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const ang = Math.acos(Math.max(-1, Math.min(1, x * sx + y * sy + z * sz)));
    return ang * (1 + 0.55 * shapeNoise.fbm(x * 1.8, y * 1.8, z * 1.8, 4));
  };
  heap.push(priority(start), start);
  queued[start] = 1;
  const target = Math.round(n * CONTINENT_COVERAGE);
  let landCount = 0;
  while (heap.size > 0 && landCount < target) {
    const c = heap.pop();
    isLand[c] = 1;
    landCount++;
    for (const j of grid.neighbors[c]) {
      if (!queued[j]) {
        queued[j] = 1;
        heap.push(priority(j), j);
      }
    }
  }

  // 2. Hop distance from the coast, for both land (inland) and ocean (offshore).
  const coastDist = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  for (let i = 0; i < n; i++) {
    for (const j of grid.neighbors[i]) {
      if (isLand[j] !== isLand[i]) {
        coastDist[i] = 0;
        queue[qt++] = i;
        break;
      }
    }
  }
  while (qh < qt) {
    const c = queue[qh++];
    for (const j of grid.neighbors[c]) {
      if (coastDist[j] < 0) {
        coastDist[j] = coastDist[c] + 1;
        queue[qt++] = j;
      }
    }
  }
  let maxInland = 1;
  for (let i = 0; i < n; i++) if (isLand[i]) maxInland = Math.max(maxInland, coastDist[i]);

  // 3. Elevation, rock type, subsurface pressure. The water sits in several
  //    separate reservoirs, not one dome under the middle of the continent: each
  //    reservoir bursts through its own cracks and drives plates its own way.
  const chamberRng = mulberry32(deriveSeed(params.seed, 4));
  const landCells: number[] = [];
  for (let i = 0; i < n; i++) if (isLand[i]) landCells.push(i);
  const chambers: number[] = []; // x, y, z, strength
  for (let k = 0; k < RESERVOIR_COUNT && landCells.length; k++) {
    const c = landCells[Math.floor(chamberRng() * landCells.length)];
    chambers.push(pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2], 0.5 + chamberRng());
  }
  const sigma2 = 2 * RESERVOIR_RADIUS * RESERVOIR_RADIUS;
  let pressureSum = 0;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (isLand[i]) {
      const relief = 0.5 + 0.5 * reliefNoise.fbm(x * 3, y * 3, z * 3, 3);
      const taper = Math.min(1, (coastDist[i] + 1) / (4 * gridScale(grid))); // ~4 reference cells
      // Inland depressions are filled up to MIN_LAND_ELEVATION (shallow lowland basins).
      state.elevation[i] = Math.min(
        MAX_LAND_ELEVATION,
        Math.max(MIN_LAND_ELEVATION, MIN_LAND_ELEVATION + 400 * relief * taper),
      );
      state.rockType[i] = RockType.Continental;
      let p = 0.1 + 0.3 * Math.pow((coastDist[i] + 1) / (maxInland + 1), 0.8);
      for (let k = 0; k < chambers.length; k += 4) {
        const d = Math.acos(Math.max(-1, Math.min(1, x * chambers[k] + y * chambers[k + 1] + z * chambers[k + 2])));
        p += chambers[k + 3] * Math.exp(-(d * d) / sigma2);
      }
      state.subsurfacePressure[i] = p;
      pressureSum += p;
    } else {
      state.elevation[i] = OCEAN_BASE_DEPTH + 50 * reliefNoise.fbm(x * 4 + 7, y * 4, z * 4, 3);
      state.rockType[i] = RockType.Oceanic;
      state.subsurfacePressure[i] = 0;
    }
  }
  const reservoir = SUBSURFACE_WATER_PER_CELL * n * params.subSurfaceWaterMultiplier;
  const scale = reservoir / pressureSum;
  for (let i = 0; i < n; i++) state.subsurfacePressure[i] *= scale;
  state.initialSubsurfaceVolume = reservoir;

  // 4. Initial ocean water fills the basins up to sea level 0.
  let water = 0;
  for (let i = 0; i < n; i++) {
    const d = -state.elevation[i];
    if (d > 0) {
      water += d;
      state.waterDepth[i] = d;
    } else {
      state.waterDepth[i] = 0;
    }
  }
  state.totalWaterVolume = water;
  state.seaLevel = 0;
}
