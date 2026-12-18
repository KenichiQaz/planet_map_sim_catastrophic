// Climate: insolation from axial tilt -> temperature -> wind -> moisture
// transport and orographic precipitation -> Whittaker biomes.
// Axial tilt (state.axialTilt, degrees) drives every calculation here.

import { cellLatitude, gridScale } from './icosphere.ts';
import { BiomeType, NO_BIOME } from './types.ts';
import type { WorldState } from './world.ts';
import { stepOcean, inwardDirections } from './ocean.ts';

export const S0 = 1361; // W/m²
export const LAPSE_RATE = 0.0065; // °C per metre
export const TEMP_OFFSET = -45; // °C at zero insolation
export const TEMP_PER_WATT = 0.17; // °C per W/m² of annual-mean insolation
export const SHOCK_FACTOR = 2.5; // post-canopy temperature-gradient amplification
/** Eras under the shock: catastrophe, rapid tectonics, rift widening (the first 110 ticks). */
export const SHOCK_ERAS = 3;
export const PRECIP_TO_MM = 3000; // precipitation index -> mm/year for biome lookup
export const PRECIP_SMOOTHING = 0.2; // EMA weight of each tick's precipitation
/** °C of warming per unit of descent in the lee of a range (dry minus moist lapse, per km). */
export const FOEHN_WARMING = 3.3;
/** Wind speed is divided by 1 + height above sea / WIND_ROUGHNESS_HEIGHT. */
export const WIND_ROUGHNESS_HEIGHT = 4000;
/** Relief (m) at which a range blocks the uphill wind component completely. */
export const WIND_BLOCK_RELIEF = 2500;
/** Moisture transport hops per tick on the reference grid (× gridScale on finer ones). */
const MOISTURE_ITERATIONS = 6;
const CORIOLIS_STRENGTH = 1.0;

/** Noon insolation, per the plan's core formula (kept for reference and tests). */
export function solarInsolation(latRad: number, dayOfYear: number, tiltRad: number): number {
  const declination = tiltRad * Math.sin((2 * Math.PI * dayOfYear) / 365.25);
  const cosZ = Math.sin(latRad) * Math.sin(declination) + Math.cos(latRad) * Math.cos(declination);
  return Math.max(0, S0 * cosZ);
}

/**
 * Daily-mean top-of-atmosphere insolation (W/m²), integrating over the hour angle.
 * Unlike the noon formula this handles polar day/night, so high tilts warm the poles.
 */
export function dailyInsolation(latRad: number, dayOfYear: number, tiltRad: number): number {
  const dec = tiltRad * Math.sin((2 * Math.PI * dayOfYear) / 365.25);
  const x = -Math.tan(latRad) * Math.tan(dec);
  let h0: number;
  if (x >= 1) h0 = 0; // polar night
  else if (x <= -1) h0 = Math.PI; // polar day
  else h0 = Math.acos(x);
  const q =
    (S0 / Math.PI) *
    (h0 * Math.sin(latRad) * Math.sin(dec) + Math.cos(latRad) * Math.cos(dec) * Math.sin(h0));
  return Math.max(0, q);
}

/** Annual mean insolation: sample every ~10 days (36 samples). */
export function annualInsolation(latRad: number, tiltRad: number): number {
  let sum = 0;
  for (let k = 0; k < 36; k++) sum += dailyInsolation(latRad, (k + 0.5) * (365.25 / 36), tiltRad);
  return sum / 36;
}

export function insolationToTemperature(insolation: number): number {
  return TEMP_OFFSET + insolation * TEMP_PER_WATT;
}

const baseTempCache = new Map<string, Float32Array>();

/** Sea-level annual-mean temperature per cell for a tilt (memoized; geometry is fixed). */
export function baseTemperatures(state: WorldState): Float32Array {
  const key = `${state.grid.level}:${state.axialTilt}`;
  const hit = baseTempCache.get(key);
  if (hit) return hit;
  const n = state.grid.cellCount;
  const tilt = (state.axialTilt * Math.PI) / 180;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = insolationToTemperature(annualInsolation(cellLatitude(state.grid, i), tilt));
  baseTempCache.set(key, out);
  return out;
}

/** East/north unit vectors at a cell (y-up sphere). */
function basis(px: number, py: number, pz: number, out: Float64Array): void {
  const cl = Math.hypot(px, pz);
  if (cl < 1e-6) {
    out.set([1, 0, 0, 0, 0, 1]);
    return;
  }
  out[0] = pz / cl; out[1] = 0; out[2] = -px / cl; // east
  out[3] = (-py * px) / cl; out[4] = cl; out[5] = (-py * pz) / cl; // north
}

/** Upslope wind lift at a cell: (downwind height − own height) / 1000 m; negative in lee. */
export function orographicLift(state: WorldState, i: number, scratch?: Float64Array): number {
  const grid = state.grid;
  const p = grid.positions;
  const b = scratch ?? new Float64Array(6);
  basis(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], b);
  const u = state.windU[i], v = state.windV[i];
  const wx = u * b[0] + v * b[3], wy = u * b[1] + v * b[4], wz = u * b[2] + v * b[5];
  const wl = Math.hypot(wx, wy, wz);
  if (wl < 1e-9) return 0;
  let best = 0;
  let down = -1;
  for (const j of grid.neighbors[i]) {
    const dx = p[j * 3] - p[i * 3], dy = p[j * 3 + 1] - p[i * 3 + 1], dz = p[j * 3 + 2] - p[i * 3 + 2];
    const d = (dx * wx + dy * wy + dz * wz) / (wl * (Math.hypot(dx, dy, dz) || 1));
    if (d > best) { best = d; down = j; }
  }
  if (down < 0) return 0;
  const sea = state.seaLevel;
  const hi = Math.max(state.elevation[i], sea);
  const hd = Math.max(state.elevation[down], sea);
  // Height difference per reference-grid spacing (see gridScale), so a slope lifts
  // the air the same on any grid.
  return ((hd - hi) / 1000) * best * gridScale(grid);
}

/** Latitude-band precipitation factor: wet ITCZ, dry subtropical highs, wet mid-latitude fronts. */
function bandFactor(latDeg: number): number {
  const a = Math.abs(latDeg);
  return (
    0.55 +
    0.7 * Math.exp(-((latDeg / 10) ** 2)) -
    0.4 * Math.exp(-(((a - 27) / 9) ** 2)) +
    0.3 * Math.exp(-(((a - 55) / 12) ** 2))
  );
}

/** Idealized three-cell circulation (trades, westerlies, polar easterlies). */
function zonalWind(latDeg: number): [number, number] {
  const a = Math.abs(latDeg);
  const sgn = latDeg >= 0 ? 1 : -1;
  if (a < 30) {
    const s = Math.sin((a / 30) * Math.PI);
    return [-s, -sgn * 0.5 * s];
  }
  if (a < 60) {
    const s = Math.sin(((a - 30) / 30) * Math.PI);
    return [s, sgn * 0.3 * s];
  }
  const s = Math.sin(((a - 60) / 30) * Math.PI);
  return [-0.5 * s, -sgn * 0.25 * s];
}

export function stepAtmosphere(state: WorldState, dayOfYear: number): void {
  const grid = state.grid;
  // Hop counts below are tuned on the reference grid; gridScale converts them.
  const res = gridScale(grid);
  const n = grid.cellCount;
  const pos = grid.positions;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const elev = state.elevation;
  const sea = state.seaLevel;
  // Seasonal solar declination (degrees): the ITCZ and wind belts follow it.
  const declDeg = state.axialTilt * Math.sin((2 * Math.PI * dayOfYear) / 365.25);

  // 1. Temperature: insolation, lapse rate, ocean moderation, heat carried by ocean
  //    currents, föhn warming in the lee of ranges, then mixing. Currents and föhn
  //    use the previous tick's wind (stored in state.windU/V).
  const base = baseTemperatures(state);
  let T = new Float32Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += base[i];
  mean /= n;
  for (let i = 0; i < n; i++) {
    let t = base[i] - LAPSE_RATE * Math.max(0, elev[i] - sea);
    if (elev[i] < sea) t = 0.8 * t + 0.2 * mean; // ocean heat capacity
    T[i] = t;
  }
  const b = new Float64Array(6);
  const { anomaly } = stepOcean(state, T);
  for (let i = 0; i < n; i++) {
    T[i] += anomaly[i];
    if (elev[i] >= sea) {
      const lift = orographicLift(state, i, b);
      if (lift < 0) T[i] += FOEHN_WARMING * Math.min(2, -lift);
    }
  }
  // Diffusion reach grows with the square root of the passes: gridScale² passes.
  for (let pass = 0; pass < 2 * res * res; pass++) {
    const nt = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = off[i], e = off[i + 1]; k < e; k++) s += T[list[k]];
      nt[i] = 0.5 * T[i] + (0.5 * s) / (off[i + 1] - off[i]);
    }
    T = nt;
  }
  const shock = state.eraIndex < SHOCK_ERAS ? SHOCK_FACTOR : 1;
  let tm = 0;
  for (let i = 0; i < n; i++) tm += T[i];
  tm /= n;
  const blend = state.canopyActive ? 0 : state.canopyCollapseProgress;
  for (let i = 0; i < n; i++) {
    const t = tm + (T[i] - tm) * shock;
    state.temperature[i] = state.uniformTemperature + (t - state.uniformTemperature) * blend - state.impactWinter;
  }
  const temp = state.temperature;

  // 2. Wind: three-cell circulation following the sun, plus thermal pressure
  //    gradients deflected by Coriolis; mountains block and slow it.
  // Pressure follows sea-level-equivalent temperature: a peak is cold because it
  // is high, not because a cold air mass sits there (as on surface pressure maps).
  const tsl = new Float32Array(n);
  let tmean = 0;
  for (let i = 0; i < n; i++) {
    tsl[i] = temp[i] + LAPSE_RATE * Math.max(0, elev[i] - sea);
    tmean += tsl[i];
  }
  tmean /= n;
  for (let i = 0; i < n; i++) {
    const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
    const lat = Math.asin(Math.max(-1, Math.min(1, py)));
    const latDeg = (lat * 180) / Math.PI;
    let [u, v] = zonalWind(latDeg - 0.5 * declDeg);
    // Pressure gradient force: warmer = lower pressure; air flows high -> low.
    basis(px, py, pz, b);
    const Pi = -(tsl[i] - tmean);
    let gx = 0, gy = 0, gz = 0;
    for (let k = off[i], e = off[i + 1]; k < e; k++) {
      const j = list[k];
      const Pj = -(tsl[j] - tmean);
      let dx = pos[j * 3] - px, dy = pos[j * 3 + 1] - py, dz = pos[j * 3 + 2] - pz;
      const dl = Math.hypot(dx, dy, dz) || 1;
      dx /= dl; dy /= dl; dz /= dl;
      gx += (Pj - Pi) * dx; gy += (Pj - Pi) * dy; gz += (Pj - Pi) * dz;
    }
    const fu = -(gx * b[0] + gy * b[1] + gz * b[2]) * 0.08;
    const fv = -(gx * b[3] + gy * b[4] + gz * b[5]) * 0.08;
    const theta = CORIOLIS_STRENGTH * Math.sin(lat); // + north: deflect right
    const c = Math.cos(theta), s = Math.sin(theta);
    u += fu * c + fv * s;
    v += -fu * s + fv * c;
    if (elev[i] >= sea) {
      // Terrain gradient (east/north, metres per neighbour step; only its direction is
      // used) and local relief.
      const hi = Math.max(elev[i], sea);
      let ge = 0, gn = 0, relief = 0;
      for (let k = off[i], e = off[i + 1]; k < e; k++) {
        const j = list[k];
        const dh = Math.max(elev[j], sea) - hi;
        relief = Math.max(relief, Math.abs(dh));
        let dx = pos[j * 3] - px, dy = pos[j * 3 + 1] - py, dz = pos[j * 3 + 2] - pz;
        const dl = Math.hypot(dx, dy, dz) || 1;
        dx /= dl; dy /= dl; dz /= dl;
        ge += dh * (dx * b[0] + dy * b[1] + dz * b[2]);
        gn += dh * (dx * b[3] + dy * b[4] + dz * b[5]);
      }
      const gl = Math.hypot(ge, gn);
      if (gl > 1e-6) {
        // Remove part of the component blowing uphill: air flows around ranges.
        const up = (u * ge + v * gn) / gl;
        if (up > 0) {
          const block = Math.min(0.85, (relief * res) / WIND_BLOCK_RELIEF); // relief per reference spacing
          u -= (block * up * ge) / gl;
          v -= (block * up * gn) / gl;
        }
      }
      const rough = 1 / (1 + (hi - sea) / WIND_ROUGHNESS_HEIGHT);
      u *= rough;
      v *= rough;
    }
    state.windU[i] = u;
    state.windV[i] = v;
  }

  // 3. Moisture transport and precipitation.
  const W = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    basis(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], b);
    const u = state.windU[i], v = state.windV[i];
    let wx = u * b[0] + v * b[3], wy = u * b[1] + v * b[4], wz = u * b[2] + v * b[5];
    const wl = Math.hypot(wx, wy, wz) || 1;
    wx /= wl; wy /= wl; wz /= wl;
    W[i * 3] = wx; W[i * 3 + 1] = wy; W[i * 3 + 2] = wz;
  }
  const rain = new Float32Array(n);
  const descent = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lift = elev[i] >= sea ? orographicLift(state, i, b) : 0;
    rain[i] = Math.min(0.85, 0.06 + 0.6 * Math.max(0, lift));
    descent[i] = Math.max(0, -lift);
  }
  // Wind inflow weight per neighbour entry (fixed during the moisture iterations).
  const dir = inwardDirections(grid);
  const inflow = new Float32Array(list.length);
  for (let i = 0; i < n; i++) {
    for (let k = off[i], e = off[i + 1]; k < e; k++) {
      const j = list[k];
      const w = W[j * 3] * dir[k * 3] + W[j * 3 + 1] * dir[k * 3 + 1] + W[j * 3 + 2] * dir[k * 3 + 2];
      inflow[k] = w > 0 ? w : 0;
    }
  }
  let H = state.humidity;
  // Rain-out per hop, so humidity is depleted per km the same on any grid.
  const keep = new Float32Array(n);
  for (let i = 0; i < n; i++) keep[i] = (1 - rain[i]) ** (1 / res);
  for (let it = 0; it < MOISTURE_ITERATIONS * res; it++) {
    const nh = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (elev[i] < sea) {
        nh[i] = Math.max(0.1, Math.min(1, 0.35 + (0.65 * (temp[i] + 5)) / 35));
        continue;
      }
      let acc = 0, wsum = 0, avg = 0;
      const deg = off[i + 1] - off[i];
      for (let k = off[i], e = off[i + 1]; k < e; k++) {
        const j = list[k];
        avg += H[j];
        const w = inflow[k];
        acc += w * H[j] * keep[j];
        wsum += w;
      }
      // Where the wind is calm, moisture spreads by mixing instead of advection.
      const mixed = avg / deg;
      const advected = wsum > 1e-3 ? acc / wsum : mixed;
      const calm = Math.max(0, 1 - wsum / 0.5);
      nh[i] = (1 - calm) * (0.8 * advected + 0.2 * mixed) + calm * mixed * keep[i];
    }
    H = nh;
  }
  state.humidity.set(H);
  for (let i = 0; i < n; i++) {
    const latDeg = (Math.asin(Math.max(-1, Math.min(1, pos[i * 3 + 1]))) * 180) / Math.PI;
    const t = temp[i];
    let p = H[i] * (0.8 + rain[i] * 2) * bandFactor(latDeg - 0.5 * declDeg);
    if (t > 18) p *= 1.2; // convective tropics
    p *= Math.max(0.4, 1 - 0.5 * descent[i]); // sinking lee air warms and dries
    p *= Math.max(0.25, Math.min(1, (t + 30) / 40)); // cold air holds little moisture
    state.precipitation[i] = state.precipitation[i] * (1 - PRECIP_SMOOTHING) + p * PRECIP_SMOOTHING;
  }
}

/** Whittaker biome from annual temperature (°C) and precipitation (mm/yr). */
export function whittaker(t: number, pmm: number, latDeg: number): BiomeType {
  if (Math.abs(latDeg) > 66 && t < 2) return t < -10 ? BiomeType.Ice : BiomeType.Tundra;
  if (t < -10) return BiomeType.Ice;
  if (t < 0) return BiomeType.Tundra;
  if (t < 6) return pmm < 200 ? BiomeType.ColdDesert : BiomeType.Taiga;
  if (t < 20) {
    if (pmm < 250) return t < 12 ? BiomeType.ColdDesert : BiomeType.HotDesert;
    if (pmm < 550) return t >= 13 ? BiomeType.Shrubland : BiomeType.TemperateGrassland;
    if (pmm < 2000) return BiomeType.TemperateDeciduousForest;
    return BiomeType.TemperateRainforest;
  }
  if (pmm < 300) return BiomeType.HotDesert;
  if (pmm < 1100) return BiomeType.Savanna;
  if (pmm < 2200) return BiomeType.TropicalSeasonalForest;
  return BiomeType.TropicalRainforest;
}

export function assignBiomes(state: WorldState): void {
  const n = state.grid.cellCount;
  for (let i = 0; i < n; i++) {
    if (state.elevation[i] < state.seaLevel) {
      state.biome[i] = NO_BIOME;
      continue;
    }
    const latDeg = (cellLatitude(state.grid, i) * 180) / Math.PI;
    state.biome[i] = whittaker(state.temperature[i], state.precipitation[i] * PRECIP_TO_MM, latDeg);
  }
}
