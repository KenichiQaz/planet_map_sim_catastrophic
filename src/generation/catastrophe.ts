// The singular trigger event: plate fracture, canopy collapse, and the
// "fountains of the deep" erupting subterranean water along the cracks.

import { nearestCell } from '../core/icosphere.ts';
import { Plate, syncPlateCells, type Vec3 } from '../core/plates.ts';
import { mulberry32, deriveSeed, randomUnitVector } from '../core/random.ts';
import { RockType, type SimParams } from '../core/types.ts';
import type { WorldState } from '../core/world.ts';
import { CANOPY_PRESSURE, CANOPY_TEMPERATURE } from './canopy.ts';
import { createNoise } from './noise.ts';

/** Angular speed (rad per tectonic time unit) of the fastest, most fractured plate. */
export const BASE_ANGULAR_SPEED = 0.009;
export const CANOPY_COLLAPSE_TICKS = 10;
/** Hops over which crust shattering fades away from a crack. */
export const FRACTURE_FALLOFF_HOPS = 4;
/** Fraction of stored water a crack cell vents per tick (neighbors vent a gaussian share). */
export const CRACK_DRAIN = 0.25;
/** Fraction of stored water that migrates one cell toward the nearest crack per tick. */
export const PRESSURE_MIGRATION = 0.55;
/** Metres of uplift per metre of water vented. */
export const CRACK_EMISSION_RATE = 0.01;

/**
 * Shatter the supercontinent into plates and collapse the canopy.
 * Mutates state (plateId, canopy scalars) and returns the plates with their
 * initial Euler-pole velocities.
 */
export function triggerCatastrophe(state: WorldState, params: SimParams): Plate[] {
  const grid = state.grid;
  const n = grid.cellCount;
  const pos = grid.positions;
  const rng = mulberry32(deriveSeed(params.seed, 10));
  const warp = createNoise(deriveSeed(params.seed, 11));
  const count = Math.max(2, Math.round(params.plateCount));

  // 1. Plate seeds, biased toward the pressurized continental interior.
  let maxP = 0;
  for (let i = 0; i < n; i++) maxP = Math.max(maxP, state.subsurfacePressure[i]);
  const minSep = 0.55 * Math.sqrt((4 * Math.PI) / count);
  const seeds: number[] = [];
  for (let attempt = 0; seeds.length < count && attempt < 20000; attempt++) {
    const [x, y, z] = randomUnitVector(rng);
    const c = nearestCell(grid, x, y, z);
    const accept = 0.15 + 0.85 * (maxP > 0 ? state.subsurfacePressure[c] / maxP : 0);
    if (rng() > accept) continue;
    const sep = attempt < 15000 ? minSep : 0;
    let ok = true;
    for (const s of seeds) {
      const d = pos[s * 3] * x + pos[s * 3 + 1] * y + pos[s * 3 + 2] * z;
      if (Math.acos(Math.min(1, d)) < sep || s === c) { ok = false; break; }
    }
    if (ok) seeds.push(c);
  }
  for (let i = 0; seeds.length < count; i++) if (!seeds.includes(i)) seeds.push(i);

  // 2. Nearest seed by great-circle distance on a noise-warped sphere (organic boundaries).
  const plateId = state.plateId;
  for (let i = 0; i < n; i++) {
    let x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    x += 0.22 * warp.fbm(x * 2.5, y * 2.5, z * 2.5, 3);
    y += 0.22 * warp.fbm(x * 2.5 + 31, y * 2.5, z * 2.5, 3);
    z += 0.22 * warp.fbm(x * 2.5, y * 2.5 + 57, z * 2.5, 3);
    let best = -Infinity;
    let bi = 0;
    for (let p = 0; p < seeds.length; p++) {
      const s = seeds[p];
      const d = pos[s * 3] * x + pos[s * 3 + 1] * y + pos[s * 3 + 2] * z;
      if (d > best) { best = d; bi = p; }
    }
    plateId[i] = bi;
  }
  keepConnectedComponents(state, seeds);

  // 3. Velocities: radially outward from the continent centroid, scaled by pressure.
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    if (state.rockType[i] !== RockType.Oceanic) {
      cx += pos[i * 3]; cy += pos[i * 3 + 1]; cz += pos[i * 3 + 2];
    }
  }
  const cl = Math.hypot(cx, cy, cz) || 1;
  cx /= cl; cy /= cl; cz /= cl;

  const plates: Plate[] = [];
  const sumP = new Float64Array(count);
  const cnt = new Float64Array(count);
  const cont = new Float64Array(count);
  const centroid = new Float64Array(count * 3);
  for (let i = 0; i < n; i++) {
    const p = plateId[i];
    sumP[p] += state.subsurfacePressure[i];
    cnt[p]++;
    if (state.rockType[i] !== RockType.Oceanic) cont[p]++;
    centroid[p * 3] += pos[i * 3];
    centroid[p * 3 + 1] += pos[i * 3 + 1];
    centroid[p * 3 + 2] += pos[i * 3 + 2];
  }
  // Fracture intensity: crack length per unit plate area, weighted by the water
  // pressure that burst through those cracks. Smaller, harder-hit plates shatter
  // more; they move faster and their broken crust erodes faster.
  const crackP = new Float64Array(count);
  const crackHops = crackDistances(state);
  for (let i = 0; i < n; i++) {
    if (crackHops[i] === 0) crackP[plateId[i]] += 0.5 + state.subsurfacePressure[i] / Math.max(1e-9, maxP);
  }
  const fracture = new Float64Array(count);
  let maxF = 0;
  for (let p = 0; p < count; p++) {
    fracture[p] = cnt[p] ? crackP[p] / Math.sqrt(cnt[p]) : 0;
    maxF = Math.max(maxF, fracture[p]);
  }
  for (let p = 0; p < count; p++) fracture[p] = maxF > 0 ? fracture[p] / maxF : 0;
  // Per cell: the plate's intensity, strongest along the cracks themselves.
  for (let i = 0; i < n; i++) {
    state.fracture[i] = fracture[plateId[i]] * (0.4 + 0.6 * Math.exp(-crackHops[i] / FRACTURE_FALLOFF_HOPS));
  }

  for (let p = 0; p < count; p++) {
    let px = centroid[p * 3], py = centroid[p * 3 + 1], pz = centroid[p * 3 + 2];
    const pl = Math.hypot(px, py, pz) || 1;
    px /= pl; py /= pl; pz /= pl;
    // Tangent direction at the plate centroid pointing away from the continent centroid.
    let tx = px - cx, ty = py - cy, tz = pz - cz;
    const dot = tx * px + ty * py + tz * pz;
    tx -= dot * px; ty -= dot * py; tz -= dot * pz;
    let tl = Math.hypot(tx, ty, tz);
    if (tl < 1e-4) {
      const [rx, ry, rz] = randomUnitVector(rng);
      const d2 = rx * px + ry * py + rz * pz;
      tx = rx - d2 * px; ty = ry - d2 * py; tz = rz - d2 * pz;
      tl = Math.hypot(tx, ty, tz) || 1;
    }
    tx /= tl; ty /= tl; tz /= tl;
    // ω = c × t makes the surface velocity ω × c point along t.
    const ax = py * tz - pz * ty;
    const ay = pz * tx - px * tz;
    const az = px * ty - py * tx;
    const avg = cnt[p] ? sumP[p] / cnt[p] : 0;
    let maxAvg = 0;
    for (let q = 0; q < count; q++) maxAvg = Math.max(maxAvg, cnt[q] ? sumP[q] / cnt[q] : 0);
    const speed =
      BASE_ANGULAR_SPEED *
      (0.3 + 0.55 * fracture[p] + 0.15 * (maxAvg > 0 ? avg / maxAvg : 0)) *
      Math.sqrt(params.subSurfaceWaterMultiplier) *
      (0.85 + 0.3 * rng());
    const velocity: Vec3 = [ax * speed, ay * speed, az * speed];
    plates.push(new Plate(p, velocity, cont[p] * 2 >= cnt[p] ? 'continental' : 'oceanic'));
  }
  syncPlateCells(state, plates);

  state.canopyActive = false;
  state.canopyCollapseProgress = 0;
  return plates;
}

/** Each plate keeps only the component containing its seed; orphans join a neighbor. */
function keepConnectedComponents(state: WorldState, seeds: number[]): void {
  const grid = state.grid;
  const n = grid.cellCount;
  const plateId = state.plateId;
  const reached = new Uint8Array(n);
  const queue = new Int32Array(n);
  let qt = 0;
  for (const s of seeds) {
    reached[s] = 1;
    queue[qt++] = s;
  }
  let qh = 0;
  while (qh < qt) {
    const c = queue[qh++];
    for (const j of grid.neighbors[c]) {
      if (!reached[j] && plateId[j] === plateId[c]) {
        reached[j] = 1;
        queue[qt++] = j;
      }
    }
  }
  // Grow reached regions into orphaned cells.
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < n; i++) {
      if (reached[i]) continue;
      for (const j of grid.neighbors[i]) {
        if (reached[j]) {
          plateId[i] = plateId[j];
          reached[i] = 2;
          changed = true;
          break;
        }
      }
    }
    for (let i = 0; i < n; i++) if (reached[i] === 2) reached[i] = 1;
  }
}

/**
 * Canopy collapse, one tick. Over the first CANOPY_COLLAPSE_TICKS ticks the
 * atmosphere depressurizes and the canopy rains out uniformly (equal-area cells).
 * Returns true while the collapse is still in progress.
 */
export function stepCanopyCollapse(state: WorldState, tick: number): boolean {
  if (tick >= CANOPY_COLLAPSE_TICKS) {
    state.canopyCollapseProgress = 1;
    state.atmosphericPressure = 1.0;
    return false;
  }
  const t = (tick + 1) / CANOPY_COLLAPSE_TICKS;
  state.atmosphericPressure = CANOPY_PRESSURE + (1.0 - CANOPY_PRESSURE) * t;
  const rain = state.canopyWaterRemaining / (CANOPY_COLLAPSE_TICKS - tick);
  state.canopyWaterRemaining -= rain;
  state.totalWaterVolume += rain;
  const perCell = rain / state.grid.cellCount;
  for (let i = 0; i < state.grid.cellCount; i++) {
    state.waterDepth[i] += perCell;
    state.precipitation[i] = Math.min(1.5, state.precipitation[i] + 0.1);
  }
  state.canopyCollapseProgress = t;
  state.uniformTemperature = CANOPY_TEMPERATURE;
  return true;
}

/**
 * Fountains of the deep, one tick. Stored water migrates toward the nearest
 * plate crack and vents there, raising the crack and adding to surface water.
 * Returns the volume vented this tick (metre·cells).
 */
export function stepFountains(state: WorldState): number {
  const grid = state.grid;
  const n = grid.cellCount;
  const press = state.subsurfacePressure;

  // Hop distance to the nearest crack (plate boundary cell).
  const dist = crackDistances(state);

  // Migration toward cracks.
  const delta = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = press[i];
    if (p <= 0 || dist[i] <= 0) continue;
    let target = -1;
    for (const j of grid.neighbors[i]) {
      if (dist[j] === dist[i] - 1) { target = j; break; }
    }
    if (target < 0) continue;
    const m = p * PRESSURE_MIGRATION;
    delta[i] -= m;
    delta[target] += m;
  }
  for (let i = 0; i < n; i++) press[i] = Math.max(0, press[i] + delta[i]);

  // Venting: crack cells and their immediate neighbors (gaussian weight, radius 1).
  const neighborShare = CRACK_DRAIN * Math.exp(-0.5);
  let vented = 0;
  for (let i = 0; i < n; i++) {
    const d = dist[i];
    if (d > 1 || press[i] <= 0) continue;
    const frac = d === 0 ? CRACK_DRAIN : neighborShare;
    const out = press[i] * frac;
    press[i] -= out;
    vented += out;
    state.waterDepth[i] += out;
    state.elevation[i] += out * CRACK_EMISSION_RATE;
  }
  state.totalWaterVolume += vented;
  return vented;
}

/** Hop distance from every cell to the nearest crack (plate boundary cell). */
export function crackDistances(state: WorldState): Int32Array {
  const grid = state.grid;
  const n = grid.cellCount;
  const plate = state.plateId;
  const dist = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let qt = 0;
  for (let i = 0; i < n; i++) {
    for (const j of grid.neighbors[i]) {
      if (plate[j] !== plate[i]) {
        dist[i] = 0;
        queue[qt++] = i;
        break;
      }
    }
  }
  let qh = 0;
  while (qh < qt) {
    const c = queue[qh++];
    for (const j of grid.neighbors[c]) {
      if (dist[j] < 0) {
        dist[j] = dist[c] + 1;
        queue[qt++] = j;
      }
    }
  }
  return dist;
}
