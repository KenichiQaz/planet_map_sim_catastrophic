// Erosion: stream-power river incision with sediment transport and deposition,
// thermal slope collapse, coastal wave erosion and soil creep.
// `eraPhase` (0..1, from ERA_CONFIG.erosionPhase) scales the water-driven rates:
// low during rapid tectonics, full during river maturation.

import { cellDistanceMeters, slopeAngle, VERTICAL_EXAGGERATION, RIVER_THRESHOLD } from './hydrology.ts';
import { RockType } from './types.ts';
import type { WorldState } from './world.ts';

export const EROSION_COEFFICIENT = 0.0012; // stream power: fraction of drop per sqrt(drainage)
export const MAX_INCISION_FRACTION = 0.3; // never cut more than this share of the drop per tick
export const DEPOSITION_SLOPE = 0.05; // radians; flatter than this, sediment settles
export const DEPOSITION_RATE = 0.3;
export const SEDIMENT_RETAIN = 0.3; // share of a cell's load that stays put each tick
export const MAX_STABLE_SLOPE = 1.15; // radians (~66°) with vertical exaggeration: ~6 km of drop between 220 km cells
export const THERMAL_TRANSFER = 0.25;
export const THERMAL_PASSES = 2;
export const WAVE_EROSION_RATE = 0.6; // metres per tick at full phase
export const COASTAL_BAND = 50; // metres around sea level
export const SOIL_CREEP = 0.003;
/** Extra erodibility of fully shattered crust (fracture = 1): rivers and waves cut ×(1 + this). */
export const FRACTURE_ERODIBILITY = 1.5;

/** Hydraulic + thermal + coastal erosion for one tick. Pass hydrology's order to skip a sort. */
export function stepErosion(state: WorldState, eraPhase: number, order?: Int32Array): void {
  const grid = state.grid;
  const n = grid.cellCount;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const elev = state.elevation;
  const sea = state.seaLevel;
  const flowDir = state.flowDir;
  const acc = state.flowAccumulation;
  const sed = state.sediment;
  const precip = state.precipitation;

  // Cells from highest to lowest so sediment cascades downstream within one tick.
  let desc: Int32Array;
  if (order) {
    desc = order;
  } else {
    const idx = Array.from({ length: n }, (_, i) => i);
    idx.sort((a, b) => elev[a] - elev[b]);
    desc = Int32Array.from(idx);
  }

  // 1. Hydraulic erosion and deposition.
  const K = EROSION_COEFFICIENT * eraPhase;
  for (let k = n - 1; k >= 0; k--) {
    const i = desc[k];
    if (elev[i] < sea) continue;
    const d = flowDir[i];
    if (d < 0) continue;
    const base = Math.max(elev[d], sea);
    const drop = elev[i] - base;
    let eroded = 0;
    if (K > 0 && drop > 0) {
      const power = K * Math.sqrt(acc[i]) * (0.3 + precip[i]) * (1 + FRACTURE_ERODIBILITY * state.fracture[i]);
      eroded = Math.min(MAX_INCISION_FRACTION * drop, power * drop);
      elev[i] -= eroded;
    }
    let load = sed[i] + eroded;
    const dist = cellDistanceMeters(state, i, d);
    const s = slopeAngle(Math.max(0, elev[i] - base), dist);
    state.slope[i] = s;
    if (s < DEPOSITION_SLOPE && load > 0) {
      // Never build a cell more than a little above its outlet (keeps drainage intact).
      const room = Math.max(0, base + 5 - elev[i]) + load * 0.05;
      const dep = Math.min(load * DEPOSITION_RATE, room);
      elev[i] += dep;
      load -= dep;
      if (dep > 1 && state.rockType[i] !== RockType.Oceanic) state.rockType[i] = RockType.Sedimentary;
    }
    sed[i] = load * SEDIMENT_RETAIN;
    const pass = load - sed[i];
    if (elev[d] < sea) {
      // River mouth: build a delta up to 1 m below sea level; never lower the floor.
      if (elev[d] < sea - 1) elev[d] = Math.min(sea - 1, elev[d] + pass * 0.5);
    } else {
      sed[d] += pass;
    }
  }

  // 2. Thermal erosion: slopes steeper than MAX_STABLE_SLOPE slump to their lowest neighbor.
  const delta = new Float32Array(n);
  const tanMax = Math.tan(MAX_STABLE_SLOPE) / VERTICAL_EXAGGERATION;
  for (let pass = 0; pass < THERMAL_PASSES; pass++) {
    delta.fill(0);
    for (let i = 0; i < n; i++) {
      if (elev[i] < sea - 500) continue;
      let low = -1;
      let lowE = elev[i];
      for (let q = off[i], e = off[i + 1]; q < e; q++) {
        const j = list[q];
        if (elev[j] < lowE) { lowE = elev[j]; low = j; }
      }
      if (low < 0) continue;
      const maxDrop = tanMax * cellDistanceMeters(state, i, low);
      const excess = elev[i] - lowE - maxDrop;
      if (excess > 0) {
        const m = excess * THERMAL_TRANSFER;
        delta[i] -= m;
        delta[low] += m;
      }
    }
    for (let i = 0; i < n; i++) elev[i] += delta[i];
  }

  if (eraPhase <= 0) return;

  // 3. Coastal erosion: waves wear down low, river-less coasts into gentle beaches.
  for (let i = 0; i < n; i++) {
    if (Math.abs(elev[i] - sea) > COASTAL_BAND || acc[i] > RIVER_THRESHOLD * 0.1) continue;
    let coastal = false;
    for (let q = off[i], e = off[i + 1]; q < e; q++) if (elev[list[q]] < sea) { coastal = true; break; }
    if (coastal) elev[i] -= WAVE_EROSION_RATE * eraPhase * (1 + FRACTURE_ERODIBILITY * state.fracture[i]);
  }

  // 4. Soil creep: mass-conserving diffusion. Each land cell sheds material to its
  //    lower neighbors in proportion to the height difference; what one loses the
  //    others gain, so total rock is unchanged.
  const creep = SOIL_CREEP * eraPhase;
  delta.fill(0);
  for (let i = 0; i < n; i++) {
    if (elev[i] < sea) continue;
    const deg = off[i + 1] - off[i];
    for (let q = off[i], e = off[i + 1]; q < e; q++) {
      const j = list[q];
      const diff = elev[i] - elev[j];
      if (diff <= 0) continue;
      const f = (creep * diff) / deg;
      delta[i] -= f;
      delta[j] += f;
    }
  }
  for (let i = 0; i < n; i++) elev[i] += delta[i];
}
