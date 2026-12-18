// The singular trigger event: plate fracture, canopy collapse, and the
// "fountains of the deep" erupting subterranean water along the cracks.

import { nearestCell, gridScale } from '../core/icosphere.ts';
import { Plate, syncPlateCells, type Vec3, type PlateTier } from '../core/plates.ts';
import { mulberry32, deriveSeed, randomUnitVector } from '../core/random.ts';
import { RockType, type SimParams } from '../core/types.ts';
import type { WorldState } from '../core/world.ts';
import { CANOPY_PRESSURE, CANOPY_TEMPERATURE } from './canopy.ts';
import { createNoise } from './noise.ts';

/** Angular speed (rad per tectonic time unit) of the fastest, most fractured plate. */
export const BASE_ANGULAR_SPEED = 0.009;
export const CANOPY_COLLAPSE_TICKS = 10;
/** Reference-grid hops over which crust shattering fades away from a crack (see gridScale). */
export const FRACTURE_FALLOFF_HOPS = 4;
/** Minor and micro plates per major plate (the Plates slider sets the majors). */
export const MINOR_PER_MAJOR = 2;
export const MICRO_PER_MAJOR = 4;
/** Share of the globe all minor plates together cover, and all micro plates (any slider value). */
export const MINOR_SHARE = 0.2;
export const MICRO_SHARE = 0.05;
/**
 * Share of a minor or micro plate's motion inherited from the major plates it was cut
 * from (the rest is its own crack push). Ringed by its own cracks, a small plate's
 * pushes mostly cancel; on its own it drifted any way and closed half its cracks.
 */
export const CARRIED_SHARE = 0.85;
/** Fraction of stored water a crack cell vents per tick (neighbors vent a gaussian share). */
export const CRACK_DRAIN = 0.25;
/** Fraction of stored water that migrates one cell toward the nearest crack per migration step (gridScale steps per tick). */
export const PRESSURE_MIGRATION = 0.55;
/** Metres of uplift per metre of water vented. */
export const CRACK_EMISSION_RATE = 0.01;

/**
 * Shatter the supercontinent into plates and collapse the canopy: params.plateCount
 * major plates, then MINOR_PER_MAJOR× as many minor and MICRO_PER_MAJOR× as many
 * micro plates carved out of them, mostly along the major boundaries.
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
  // 2b. Minor, then micro plates, carved over what is there. They form along the
  //     major cracks, where the crust is most broken (Earth's sit between the big ones).
  const tiers: PlateTier[] = seeds.map(() => 'major');
  const majorOf = Int32Array.from(plateId);
  const majorHops = crackDistances(state);
  const res = gridScale(grid);
  carvePlates(state, seeds, tiers, majorHops, 'minor', count * MINOR_PER_MAJOR, MINOR_SHARE, 2 * res, mulberry32(deriveSeed(params.seed, 12)));
  carvePlates(state, seeds, tiers, majorHops, 'micro', count * MICRO_PER_MAJOR, MICRO_SHARE, 1.5 * res, mulberry32(deriveSeed(params.seed, 13)));
  keepConnectedComponents(state, seeds);
  const total = seeds.length;

  // 3. Velocities: every crack drives the plates on both sides apart ("ridge push"),
  //    harder where more water burst through it. A plate moves and turns with the
  //    net push of all its cracks: each crack cell adds a torque x × F, with F
  //    pointing from the crack into its own plate. (Launching every plate straight
  //    out from one centre, a single "crack", spread the pieces into a ring of land
  //    around one ocean.)
  const plates: Plate[] = [];
  const sumP = new Float64Array(total);
  const cnt = new Float64Array(total);
  const cont = new Float64Array(total);
  for (let i = 0; i < n; i++) {
    const p = plateId[i];
    sumP[p] += state.subsurfacePressure[i];
    cnt[p]++;
    if (state.rockType[i] !== RockType.Oceanic) cont[p]++;
  }
  // Fracture intensity: crack length per unit plate area, weighted by the water
  // pressure that burst through those cracks. Smaller, harder-hit plates shatter
  // more; they move faster and their broken crust erodes faster.
  const crackP = new Float64Array(total);
  const crackHops = crackDistances(state);
  for (let i = 0; i < n; i++) {
    if (crackHops[i] === 0) crackP[plateId[i]] += 0.5 + state.subsurfacePressure[i] / Math.max(1e-9, maxP);
  }
  const fracture = new Float64Array(total);
  let maxF = 0;
  for (let p = 0; p < total; p++) {
    fracture[p] = cnt[p] ? crackP[p] / Math.sqrt(cnt[p]) : 0;
    if (tiers[p] === 'major') maxF = Math.max(maxF, fracture[p]);
  }
  // Scaled by the most fractured major plate: small plates are all edge, so they
  // would otherwise set the scale and stall the big ones. They cap at 1 (fastest).
  for (let p = 0; p < total; p++) fracture[p] = maxF > 0 ? Math.min(1, fracture[p] / maxF) : 0;
  // Per cell: the plate's intensity, strongest along the cracks themselves.
  for (let i = 0; i < n; i++) {
    state.fracture[i] = fracture[plateId[i]] * (0.4 + 0.6 * Math.exp(-crackHops[i] / (FRACTURE_FALLOFF_HOPS * gridScale(grid))));
  }

  const torque = new Float64Array(total * 3);
  const pushSum = new Float64Array(total); // sum of |torque| contributions
  for (let i = 0; i < n; i++) {
    if (crackHops[i] !== 0) continue;
    const p = plateId[i];
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    // Only venting cracks push: dry (oceanic) cracks have no fountain behind them.
    const w = state.subsurfacePressure[i] / Math.max(1e-9, maxP);
    if (w <= 0) continue;
    for (const j of grid.neighbors[i]) {
      if (plateId[j] === p) continue;
      // Away from the crack, in the tangent plane at x.
      let dx = x - pos[j * 3], dy = y - pos[j * 3 + 1], dz = z - pos[j * 3 + 2];
      const d0 = dx * x + dy * y + dz * z;
      dx -= d0 * x; dy -= d0 * y; dz -= d0 * z;
      const dl = Math.hypot(dx, dy, dz) || 1;
      dx = (dx / dl) * w; dy = (dy / dl) * w; dz = (dz / dl) * w;
      torque[p * 3] += y * dz - z * dy;
      torque[p * 3 + 1] += z * dx - x * dz;
      torque[p * 3 + 2] += x * dy - y * dx;
      pushSum[p] += w;
    }
  }

  // Water pressure, like fracture, is scaled by the major plates (a micro plate on a
  // reservoir would otherwise set the scale).
  let maxAvg = 0;
  for (let q = 0; q < total; q++) if (tiers[q] === 'major') maxAvg = Math.max(maxAvg, cnt[q] ? sumP[q] / cnt[q] : 0);
  for (let p = 0; p < total; p++) {
    let ax = torque[p * 3], ay = torque[p * 3 + 1], az = torque[p * 3 + 2];
    let tl = Math.hypot(ax, ay, az);
    // Balance: 1 when all of a plate's cracks push the same way, ~0 when they
    // cancel (a plate squeezed from every side barely moves).
    const balance = pushSum[p] > 0 ? Math.min(1, tl / pushSum[p]) : 0;
    if (tl < 1e-9) {
      [ax, ay, az] = randomUnitVector(rng);
      tl = 1;
    }
    ax /= tl; ay /= tl; az /= tl;
    const avg = cnt[p] ? sumP[p] / cnt[p] : 0;
    const speed =
      BASE_ANGULAR_SPEED *
      (0.3 + 0.55 * fracture[p] + 0.15 * (maxAvg > 0 ? Math.min(1, avg / maxAvg) : 0)) *
      (0.8 + 0.2 * Math.sqrt(balance)) *
      Math.sqrt(params.subSurfaceWaterMultiplier) *
      (0.85 + 0.3 * rng());
    const velocity: Vec3 = [ax * speed, ay * speed, az * speed];
    plates.push(new Plate(p, velocity, cont[p] * 2 >= cnt[p] ? 'continental' : 'oceanic', tiers[p]));
  }
  // Small plates ride with the major plates they were cut from.
  const carried = new Float64Array(total * 3);
  for (let i = 0; i < n; i++) {
    const p = plateId[i];
    if (tiers[p] === 'major') continue;
    const v = plates[majorOf[i]].velocity;
    carried[p * 3] += v[0]; carried[p * 3 + 1] += v[1]; carried[p * 3 + 2] += v[2];
  }
  for (let p = 0; p < total; p++) {
    if (tiers[p] === 'major' || !cnt[p]) continue;
    const v = plates[p].velocity;
    for (let k = 0; k < 3; k++) v[k] = CARRIED_SHARE * (carried[p * 3 + k] / cnt[p]) + (1 - CARRIED_SHARE) * v[k];
  }
  syncPlateCells(state, plates);

  state.canopyActive = false;
  state.canopyCollapseProgress = 0;
  return plates;
}

/**
 * Carve `count` plates of one tier over the existing ones. Each is a noise-warped cap
 * around a seed (sizes vary ×0.5–1.5 around an even share of `share` of the globe);
 * seeds favour cells near the major cracks (`hops`, falling off over `reach` hops) and
 * never take another plate's seed cell. Appends to seeds and tiers.
 */
function carvePlates(
  state: WorldState, seeds: number[], tiers: PlateTier[], hops: Int32Array,
  tier: PlateTier, count: number, share: number, reach: number, rng: () => number,
): void {
  const grid = state.grid;
  const n = grid.cellCount;
  const pos = grid.positions;
  const plateId = state.plateId;
  const warp = createNoise(Math.floor(rng() * 2 ** 31));
  // Cap of area fraction f: angular radius 2·asin(√f).
  const meanR = 2 * Math.asin(Math.sqrt(share / count));
  const taken = new Uint8Array(n);
  for (const s of seeds) taken[s] = 1;
  const older = taken.slice(); // older plates' seed cells stay theirs
  const first = seeds.length;
  const radius: number[] = [];
  for (let attempt = 0; seeds.length < first + count && attempt < 40000; attempt++) {
    const c = Math.floor(rng() * n);
    if (taken[c] || rng() > Math.exp(-hops[c] / reach)) continue;
    const r = 2 * Math.asin(Math.sqrt((share / count) * (0.5 + rng())));
    const x = pos[c * 3], y = pos[c * 3 + 1], z = pos[c * 3 + 2];
    let ok = true;
    for (let k = 0; k < seeds.length; k++) {
      const s = seeds[k];
      const d = Math.acos(Math.min(1, pos[s * 3] * x + pos[s * 3 + 1] * y + pos[s * 3 + 2] * z));
      // Apart from each other by their radii; off older plates' seeds by this radius.
      const need = k >= first ? 0.9 * (r + radius[k - first]) : r;
      if (d < need && attempt < 30000) { ok = false; break; }
    }
    if (!ok) continue;
    seeds.push(c);
    tiers.push(tier);
    radius.push(r);
    taken[c] = 1;
  }
  // Assign: the cap a cell's warped position falls deepest into (relative to its radius).
  const freq = 0.9 / meanR;
  const amp = 0.6 * meanR;
  const own = seeds.slice(first);
  for (let i = 0; i < n; i++) {
    if (older[i]) continue;
    let x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    x += amp * warp.fbm(x * freq, y * freq, z * freq, 3);
    y += amp * warp.fbm(x * freq + 31, y * freq, z * freq, 3);
    z += amp * warp.fbm(x * freq, y * freq + 57, z * freq, 3);
    const l = Math.hypot(x, y, z);
    let best = 1;
    let bi = -1;
    for (let k = 0; k < own.length; k++) {
      const s = own[k];
      const d = Math.acos(Math.min(1, (pos[s * 3] * x + pos[s * 3 + 1] * y + pos[s * 3 + 2] * z) / l)) / radius[k];
      if (d < best) { best = d; bi = k; }
    }
    if (bi >= 0) plateId[i] = first + bi;
  }
  for (let k = 0; k < own.length; k++) plateId[own[k]] = first + k;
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

  // Migration toward cracks, one cell per step: a finer grid takes gridScale steps
  // per tick so the water travels the same distance.
  const res = gridScale(grid);
  const delta = new Float32Array(n);
  for (let step = 0; step < res; step++) {
    delta.fill(0);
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
  }

  // Venting: crack cells and those within one reference spacing (gaussian weight).
  let vented = 0;
  for (let i = 0; i < n; i++) {
    const d = dist[i];
    if (d > res || press[i] <= 0) continue;
    const frac = CRACK_DRAIN * Math.exp(-0.5 * (d / res) ** 2);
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
