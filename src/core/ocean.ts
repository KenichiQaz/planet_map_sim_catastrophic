// Wind-driven surface ocean currents and the sea-surface temperature they carry.
//
// 1. Open-ocean currents follow the zonal (east–west) wind: trade winds drive
//    westward equatorial currents, westerlies drive eastward drift. The meridional
//    wind is left out on purpose: basin-wide north–south transport smeared heat
//    into latitude bands; in real gyres it runs in narrow boundary currents.
// 2. At coasts the flow into land is removed and redirected along the shore as a
//    gyre would: poleward on the western side of an ocean basin (warm boundary
//    currents such as the Gulf Stream), equatorward on the eastern side (cold
//    currents such as the Humboldt), mirrored in the subpolar band.
// 3. Sea-surface temperature is advected along the currents and relaxed toward the
//    local equilibrium, so currents carry heat poleward and cold water equatorward.
// 4. The resulting anomaly is blown onshore by the wind, so coasts downwind of warm
//    water are milder and moister, and coasts beside cold currents cool and dry.

import type { WorldState } from './world.ts';
import { gridScale, type IcoGrid } from './icosphere.ts';

/** Fraction of each SST step that relaxes to the local equilibrium (vs. advected water). */
export const SST_RELAXATION = 0.04;
/** °C of cooling where eastern-boundary coastal upwelling brings up deep water. */
export const UPWELLING_COOLING = 7;
/** SST advection steps per tick (warm-started from the previous tick). */
export const SST_STEPS = 8;
/** SST advection steps when no previous field exists (first tick of an era). */
export const SST_COLD_START_STEPS = 40;
/** Fraction of the coastal anomaly kept per cell as it is blown inland. */
export const INLAND_CARRY = 0.6;
export const INLAND_STEPS = 4;
/** Latitude (degrees) where subtropical gyres give way to subpolar gyres. */
const GYRE_BOUNDARY = 50;
/**
 * Boundary-current speeds along coasts, in wind units. Western boundary currents
 * are intensified (Earth's rotation squeezes gyres against the ocean's western
 * edge), so they are stronger than eastern ones.
 */
export const WESTERN_BOUNDARY_CURRENT = 1.6;
export const EASTERN_BOUNDARY_CURRENT = 0.5;

export interface OceanState {
  /** Current velocity (world-space x, y, z) per cell; zero on land. */
  current: Float32Array;
  /** Sea-surface temperature anomaly relative to equilibrium (°C); land: onshore anomaly. */
  anomaly: Float32Array;
}

const sstCache = new WeakMap<WorldState, Float32Array>();

/** East/north unit vectors at a position (y-up sphere). */
function basis(px: number, py: number, pz: number, out: Float64Array): void {
  const cl = Math.hypot(px, pz);
  if (cl < 1e-6) {
    out.set([1, 0, 0, 0, 0, 1]);
    return;
  }
  out[0] = pz / cl; out[1] = 0; out[2] = -px / cl;
  out[3] = (-py * px) / cl; out[4] = cl; out[5] = (-py * pz) / cl;
}

export interface Currents {
  /** World-space current vector per cell (x, y, z); zero on land. */
  current: Float32Array;
  /** 0..1 coastal upwelling strength (eastern-boundary coasts of subtropical gyres). */
  upwelling: Float32Array;
}

/** Surface currents from the stored wind. */
export function computeCurrents(state: WorldState): Currents {
  const grid = state.grid;
  const n = grid.cellCount;
  const pos = grid.positions;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const elev = state.elevation;
  const sea = state.seaLevel;
  const b = new Float64Array(6);
  let cur = new Float32Array(n * 3);
  const upwelling = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (elev[i] >= sea) continue;
    const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
    basis(px, py, pz, b);
    let u = state.windU[i];
    let v = 0;
    // Coast: average direction toward land neighbours.
    let lx = 0, ly = 0, lz = 0;
    for (let k = off[i], e = off[i + 1]; k < e; k++) {
      const j = list[k];
      if (elev[j] < sea) continue;
      lx += pos[j * 3] - px; ly += pos[j * 3 + 1] - py; lz += pos[j * 3 + 2] - pz;
    }
    const ll = Math.hypot(lx, ly, lz);
    if (ll > 0) {
      // Land normal in east/north components.
      const ne = (lx * b[0] + ly * b[1] + lz * b[2]) / ll;
      const nn = (lx * b[3] + ly * b[4] + lz * b[5]) / ll;
      const nl = Math.hypot(ne, nn) || 1;
      const into = (u * ne + v * nn) / nl;
      // Along-shore tangent, oriented by the gyre rule.
      let te = -nn / nl, tn = ne / nl;
      const latDeg = (Math.asin(Math.max(-1, Math.min(1, py))) * 180) / Math.PI;
      const poleward = latDeg >= 0 ? 1 : -1;
      const westernSide = ne < 0; // land lies to the west: western side of the ocean
      const subtropical = Math.abs(latDeg) < GYRE_BOUNDARY;
      const want = (westernSide === subtropical ? 1 : -1) * poleward; // + north
      if (tn * want < 0) { te = -te; tn = -tn; }
      if (into > 0) {
        // Flow into the coast turns along it.
        u -= (into * ne) / nl;
        v -= (into * nn) / nl;
        u += into * te;
        v += into * tn;
      }
      // Gyre boundary current, strongest on north–south coasts and fading at the poles.
      const facing = Math.abs(ne) / nl;
      const polar = Math.max(0, 1 - Math.abs(latDeg) / 75);
      const speed = (westernSide ? WESTERN_BOUNDARY_CURRENT : EASTERN_BOUNDARY_CURRENT) * facing * polar;
      u += speed * te;
      v += speed * tn;
      if (!westernSide && subtropical) upwelling[i] = facing * polar;
    }
    cur[i * 3] = u * b[0] + v * b[3];
    cur[i * 3 + 1] = u * b[1] + v * b[4];
    cur[i * 3 + 2] = u * b[2] + v * b[5];
  }
  // Smooth into coherent streams (ocean neighbours only); gridScale² passes keep the
  // same physical smoothing on a finer grid.
  const res = gridScale(grid);
  for (let pass = 0; pass < 2 * res * res; pass++) {
    const next = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      if (elev[i] >= sea) continue;
      let sx = 0, sy = 0, sz = 0, c = 0;
      for (let k = off[i], e = off[i + 1]; k < e; k++) {
        const j = list[k];
        if (elev[j] >= sea) continue;
        sx += cur[j * 3]; sy += cur[j * 3 + 1]; sz += cur[j * 3 + 2]; c++;
      }
      let x = cur[i * 3], y = cur[i * 3 + 1], z = cur[i * 3 + 2];
      if (c > 0) {
        x = 0.65 * x + (0.35 * sx) / c; y = 0.65 * y + (0.35 * sy) / c; z = 0.65 * z + (0.35 * sz) / c;
      }
      // Keep it tangent to the sphere.
      const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
      const d = x * px + y * py + z * pz;
      next[i * 3] = x - d * px; next[i * 3 + 1] = y - d * py; next[i * 3 + 2] = z - d * pz;
    }
    cur = next;
  }
  return { current: cur, upwelling };
}

const inwardCache = new WeakMap<IcoGrid, Float32Array>();

/**
 * For every CSR neighbour entry k of cell i (neighbour j), the unit vector from j
 * toward i. Fixed per grid, so it is computed once.
 */
export function inwardDirections(grid: IcoGrid): Float32Array {
  const hit = inwardCache.get(grid);
  if (hit) return hit;
  const pos = grid.positions;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const out = new Float32Array(list.length * 3);
  for (let i = 0; i < grid.cellCount; i++) {
    for (let k = off[i], e = off[i + 1]; k < e; k++) {
      const j = list[k];
      const dx = pos[i * 3] - pos[j * 3], dy = pos[i * 3 + 1] - pos[j * 3 + 1], dz = pos[i * 3 + 2] - pos[j * 3 + 2];
      const dl = Math.hypot(dx, dy, dz) || 1;
      out[k * 3] = dx / dl; out[k * 3 + 1] = dy / dl; out[k * 3 + 2] = dz / dl;
    }
  }
  inwardCache.set(grid, out);
  return out;
}

/** Per neighbour entry: how strongly a vector field at j carries toward i (≥ 0). */
function inflowWeights(grid: IcoGrid, field: Float32Array, out: Float32Array): void {
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const dir = inwardDirections(grid);
  for (let i = 0; i < grid.cellCount; i++) {
    for (let k = off[i], e = off[i + 1]; k < e; k++) {
      const j = list[k];
      const w = field[j * 3] * dir[k * 3] + field[j * 3 + 1] * dir[k * 3 + 1] + field[j * 3 + 2] * dir[k * 3 + 2];
      out[k] = w > 0 ? w : 0;
    }
  }
}

/**
 * Advance the ocean: currents from the stored wind, then SST advection.
 * `equilibrium` is each cell's temperature without ocean transport (ocean cells used).
 */
export function stepOcean(state: WorldState, equilibrium: Float32Array): OceanState {
  const grid = state.grid;
  const n = grid.cellCount;
  const pos = grid.positions;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const elev = state.elevation;
  const sea = state.seaLevel;
  const { current, upwelling } = computeCurrents(state);
  // Target temperature: equilibrium, cooled where deep water upwells.
  const target = new Float32Array(n);
  for (let i = 0; i < n; i++) target[i] = equilibrium[i] - UPWELLING_COOLING * upwelling[i];

  let sst = sstCache.get(state);
  // Steps advect one hop each: a finer grid takes gridScale times as many, each
  // relaxing proportionally less, so water travels and relaxes over the same km.
  const res = gridScale(grid);
  const relax = 1 - (1 - SST_RELAXATION) ** (1 / res);
  let steps = SST_STEPS * res;
  if (!sst || sst.length !== n) {
    sst = Float32Array.from(target);
    steps = SST_COLD_START_STEPS * res;
  }
  // Upstream weights: how strongly neighbour j's water flows toward cell i
  // (land neighbours contribute nothing: their current is zero).
  const w = new Float32Array(list.length);
  inflowWeights(grid, current, w);
  let next: Float32Array = new Float32Array(n);
  for (let s = 0; s < steps; s++) {
    for (let i = 0; i < n; i++) {
      if (elev[i] >= sea) { next[i] = equilibrium[i]; continue; }
      let acc = 0.3 * sst[i];
      let ws = 0.3;
      for (let k = off[i], e = off[i + 1]; k < e; k++) {
        const wk = w[k];
        if (wk === 0) continue;
        acc += wk * sst[list[k]];
        ws += wk;
      }
      next[i] = relax * target[i] + (1 - relax) * (acc / ws);
    }
    const t = sst; sst = next; next = t;
  }
  sstCache.set(state, sst);

  // Anomaly: ocean from SST (mean removed: currents move heat, they don't make it);
  // land from onshore wind carrying it inland.
  let anomaly: Float32Array = new Float32Array(n);
  let am = 0, ac = 0;
  for (let i = 0; i < n; i++) if (elev[i] < sea) { am += sst[i] - equilibrium[i]; ac++; }
  am = ac ? am / ac : 0;
  for (let i = 0; i < n; i++) if (elev[i] < sea) anomaly[i] = sst[i] - equilibrium[i] - am;
  const b = new Float64Array(6);
  const wind = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    basis(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], b);
    const u = state.windU[i], v = state.windV[i];
    wind[i * 3] = u * b[0] + v * b[3];
    wind[i * 3 + 1] = u * b[1] + v * b[4];
    wind[i * 3 + 2] = u * b[2] + v * b[5];
  }
  inflowWeights(grid, wind, w);
  const carry = INLAND_CARRY ** (1 / res);
  for (let s = 0; s < INLAND_STEPS * res; s++) {
    const nextA = Float32Array.from(anomaly);
    for (let i = 0; i < n; i++) {
      if (elev[i] < sea) continue;
      let acc = 0, ws = 0;
      for (let k = off[i], e = off[i + 1]; k < e; k++) {
        acc += w[k] * anomaly[list[k]];
        ws += w[k];
      }
      nextA[i] = ws > 1e-3 ? (carry * acc) / ws : 0;
    }
    anomaly = nextA;
  }
  return { current, anomaly };
}
