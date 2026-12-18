// Simulation pipeline as a generator: yields a SimProgress after each era and
// expects the (possibly round-tripped) WorldState back via next(state).
// sim-worker.ts drives it inside a Web Worker; tests drive it directly.

import { generateWorld } from '../src/generation/index.ts';
import {
  triggerCatastrophe,
  stepCanopyCollapse,
  stepFountains,
  CANOPY_COLLAPSE_TICKS,
} from '../src/generation/catastrophe.ts';
import { stepTectonics } from '../src/core/plates.ts';
import { stepVolcanism } from '../src/core/volcanism.ts';
import { stepHydrology, sequesterExcessWater } from '../src/core/hydrology.ts';
import { stepErosion } from '../src/core/erosion.ts';
import { stepAtmosphere, assignBiomes } from '../src/core/atmosphere.ts';
import type { SimParams } from '../src/core/types.ts';
import { totalSubsurface, type WorldState } from '../src/core/world.ts';

export interface EraConfig {
  name: string;
  ticks: number;
  /** Plate speed for the era; 50 = full speed (tectonic dt 1.0 at multiplier 50). */
  tectonicSpeed: number;
  /** Erosion rate scale, 0..1. */
  erosionPhase: number;
}

export const ERA_CONFIG: readonly EraConfig[] = [
  { name: 'catastrophe', ticks: 10, tectonicSpeed: 50, erosionPhase: 0 },
  { name: 'rapid-tectonics', ticks: 100, tectonicSpeed: 50, erosionPhase: 0.1 },
  { name: 'flood-recession', ticks: 50, tectonicSpeed: 20, erosionPhase: 0.3 },
  { name: 'tectonic-slowdown', ticks: 100, tectonicSpeed: 5, erosionPhase: 0.5 },
  { name: 'climate-lock', ticks: 50, tectonicSpeed: 1, erosionPhase: 0.8 },
  { name: 'river-maturation', ticks: 100, tectonicSpeed: 0.1, erosionPhase: 1.0 },
  { name: 'biome-assignment', ticks: 10, tectonicSpeed: 0, erosionPhase: 1.0 },
];

/**
 * Index of the first era in which excess flood water returns to the mantle (climate-lock).
 * Starts after natural recession so default worlds are untouched; 150 ticks at 3%/tick
 * remove ~99% of any excess.
 */
export const SEQUESTRATION_ERA_INDEX = 4;
/** Index of the first era from which the climate is considered stable enough for biomes. */
export const BIOME_ERA_INDEX = 4;
/** Calendar days advanced per tick (5 ticks per simulated year cycle of seasons). */
export const DAYS_PER_TICK = 73;
/** Fountains stop once stored water falls below this fraction of the original. */
const FOUNTAIN_CUTOFF = 0.005;

export interface EraStats {
  seaLevel: number;
  landFraction: number;
  maxElevation: number;
  eruptions: number;
  elapsedMs: number;
}

export interface SimProgress {
  /** 1-based number of completed eras. */
  era: number;
  totalEras: number;
  eraName: string;
  state: WorldState;
  stats: EraStats;
}

export function eraSchedule(params: SimParams): readonly EraConfig[] {
  const count = Math.max(1, Math.min(ERA_CONFIG.length, Math.round(params.eraCount || ERA_CONFIG.length)));
  return ERA_CONFIG.slice(0, count);
}

export function* runSimulation(params: SimParams): Generator<SimProgress, WorldState, WorldState | undefined> {
  const t0 = performance.now();
  let state = generateWorld(params);
  const plates = triggerCatastrophe(state, params);
  const eras = eraSchedule(params);
  let globalTick = 0;
  let fountains = true;

  for (let e = 0; e < eras.length; e++) {
    const era = eras[e];
    state.eraIndex = e;
    const dt = (era.tectonicSpeed / 50) * (params.tectonicSpeedMultiplier / 50);
    let eruptions = 0;
    for (let t = 0; t < era.ticks; t++) {
      if (globalTick < CANOPY_COLLAPSE_TICKS) stepCanopyCollapse(state, globalTick);
      else state.canopyCollapseProgress = 1;
      if (fountains) {
        stepFountains(state);
        if (totalSubsurface(state) < state.initialSubsurfaceVolume * FOUNTAIN_CUTOFF) fountains = false;
      }
      const boundaries = stepTectonics(state, plates, dt);
      eruptions += stepVolcanism(state, boundaries, dt);
      if (e >= SEQUESTRATION_ERA_INDEX) sequesterExcessWater(state);
      const hydro = stepHydrology(state);
      stepErosion(state, era.erosionPhase, hydro.order);
      stepAtmosphere(state, (globalTick * DAYS_PER_TICK) % 365);
      state.simulationYear += 1;
      globalTick++;
    }
    // Refresh water and drainage after the era's last erosion pass.
    stepHydrology(state);
    const last = e === eras.length - 1;
    if (e >= BIOME_ERA_INDEX || last) assignBiomes(state);

    let land = 0;
    let maxE = -Infinity;
    for (let i = 0; i < state.grid.cellCount; i++) {
      if (state.elevation[i] >= state.seaLevel) land++;
      maxE = Math.max(maxE, state.elevation[i] - state.seaLevel);
    }
    const returned: WorldState | undefined = yield {
      era: e + 1,
      totalEras: eras.length,
      eraName: era.name,
      state,
      stats: {
        seaLevel: state.seaLevel,
        landFraction: land / state.grid.cellCount,
        maxElevation: maxE,
        eruptions,
        elapsedMs: performance.now() - t0,
      },
    };
    if (returned) state = returned;
  }
  return state;
}
