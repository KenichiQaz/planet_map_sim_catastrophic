// Simulation pipeline. A Simulation owns the world, its plates and clocks; its
// generators yield a SimProgress per era (and per animation frame on request) and
// take the possibly round-tripped WorldState back via next(state). sim-worker.ts
// drives it inside a Web Worker and keeps it alive to extend the run or strike it
// with meteors; tests drive runSimulation directly.

import { generateWorld } from '../src/generation/index.ts';
import {
  triggerCatastrophe,
  stepCanopyCollapse,
  stepFountains,
  CANOPY_COLLAPSE_TICKS,
} from '../src/generation/catastrophe.ts';
import { stepVolcanism } from '../src/core/volcanism.ts';
import { stepHydrology, sequesterExcessWater } from '../src/core/hydrology.ts';
import { stepErosion, stepLakeOutlets } from '../src/core/erosion.ts';
import { stepAtmosphere, assignBiomes } from '../src/core/atmosphere.ts';
import { stepTectonics, type Plate } from '../src/core/plates.ts';
import { impact, WINTER_DECAY, type ImpactRecord, type ImpactSize } from '../src/core/impacts.ts';
import { mulberry32, deriveSeed, randomUnitVector } from '../src/core/random.ts';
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
  // Ten eras over the original 420 ticks: the three 100-tick eras are split in two so plate
  // speed and erosion change in smaller steps (total plate motion within ~2%, erosion ~6%).
  { name: 'catastrophe', ticks: 10, tectonicSpeed: 50, erosionPhase: 0 },
  { name: 'rapid-tectonics', ticks: 60, tectonicSpeed: 50, erosionPhase: 0.1 },
  { name: 'rift-widening', ticks: 40, tectonicSpeed: 45, erosionPhase: 0.2 },
  { name: 'flood-recession', ticks: 50, tectonicSpeed: 20, erosionPhase: 0.3 },
  { name: 'tectonic-slowdown', ticks: 50, tectonicSpeed: 8, erosionPhase: 0.4 },
  { name: 'tectonic-settling', ticks: 50, tectonicSpeed: 3, erosionPhase: 0.5 },
  { name: 'climate-lock', ticks: 50, tectonicSpeed: 1, erosionPhase: 0.7 },
  { name: 'river-maturation', ticks: 50, tectonicSpeed: 0.3, erosionPhase: 0.85 },
  { name: 'valley-carving', ticks: 50, tectonicSpeed: 0.1, erosionPhase: 1.0 },
  { name: 'biome-assignment', ticks: 10, tectonicSpeed: 0, erosionPhase: 1.0 },
];

const eraIndex = (name: string): number => ERA_CONFIG.findIndex((e) => e.name === name);

/**
 * Index of the first era in which excess flood water returns to the mantle (climate-lock).
 * Starts after natural recession so default worlds are untouched; 150 ticks at 3%/tick
 * remove ~99% of any excess.
 */
export const SEQUESTRATION_ERA_INDEX = eraIndex('climate-lock');
/** Index of the first era from which the climate is considered stable enough for biomes. */
export const BIOME_ERA_INDEX = eraIndex('climate-lock');
/** Calendar days advanced per tick (5 ticks per simulated year cycle of seasons). */
export const DAYS_PER_TICK = 73;
/** Fountains stop once stored water falls below this fraction of the original. */
const FOUNTAIN_CUTOFF = 0.005;

/** Extra era the user can request after the run: slow drift, full erosion. */
export const EXTRA_ERA: EraConfig = { name: 'deep-time', ticks: 100, tectonicSpeed: 5, erosionPhase: 1.0 };
/** Short era after a requested meteor strike, so the crater settles on screen. */
export const AFTERMATH_ERA: EraConfig = { name: 'impact-aftermath', ticks: 30, tectonicSpeed: 1, erosionPhase: 1.0 };
/** Random strikes per tick at meteorFrequency 1 (≈3 in a full run). */
export const METEOR_RATE = 1 / 140;
/** Animation frames: one progress yield every this many ticks (worker default). */
export const FRAME_TICKS = 5;

export interface EraStats {
  seaLevel: number;
  landFraction: number;
  maxElevation: number;
  eruptions: number;
  /** Meteor strikes so far in this era. */
  impacts: number;
  elapsedMs: number;
}

export interface SimProgress {
  /** Number of completed eras (counts the current one once it ends). */
  era: number;
  totalEras: number;
  eraName: string;
  /** 'frame' mid-era (animation), 'era' when an era completes. */
  kind: 'frame' | 'era';
  /** Ticks done in the current era, and its length. */
  eraTick: number;
  eraTicks: number;
  /** True on the last progress of the current command (start, extend or impact). */
  final: boolean;
  /** Meteor strikes since the previous progress. */
  newImpacts: ImpactRecord[];
  state: WorldState;
  stats: EraStats;
}

export function eraSchedule(params: SimParams): readonly EraConfig[] {
  const count = Math.max(1, Math.min(ERA_CONFIG.length, Math.round(params.eraCount || ERA_CONFIG.length)));
  return ERA_CONFIG.slice(0, count);
}

function randomSize(r: number): ImpactSize {
  return r < 0.75 ? 'small' : r < 0.97 ? 'large' : 'cataclysmic';
}

/**
 * A running world: state, plates and clocks survive between commands, so the
 * worker can extend a finished run or strike it with a meteor.
 */
export class Simulation {
  state: WorldState;
  readonly params: SimParams;
  readonly plates: Plate[];
  globalTick = 0;
  completedEras = 0;
  impacts: ImpactRecord[] = [];
  private fountains = true;
  private readonly meteorRng: () => number;
  private readonly lakeRng: () => number;
  private readonly t0 = performance.now();

  constructor(params: SimParams) {
    this.params = params;
    this.state = generateWorld(params);
    this.plates = triggerCatastrophe(this.state, params);
    this.meteorRng = mulberry32(deriveSeed(params.seed, 600));
    this.lakeRng = mulberry32(deriveSeed(params.seed, 700));
  }

  /** Strike now. With no position, a random point is chosen (seeded). */
  strike(size: ImpactSize, at?: [number, number, number]): ImpactRecord {
    const rng = this.meteorRng;
    const p = at ?? randomUnitVector(rng);
    const rec = impact(this.state, p[0], p[1], p[2], size);
    this.impacts.push(rec);
    return rec;
  }

  /** The planned eras of the run. */
  *runSchedule(frameTicks = 0): Generator<SimProgress, WorldState, WorldState | undefined> {
    const eras = eraSchedule(this.params);
    for (let e = 0; e < eras.length; e++) {
      yield* this.runEra(eras[e], eras.length, frameTicks, e === eras.length - 1);
    }
    return this.state;
  }

  /**
   * Run one era. Yields a frame every `frameTicks` ticks (0 = none) and once at the
   * end; the caller may hand a round-tripped state back through next(state).
   */
  *runEra(era: EraConfig, totalEras: number, frameTicks = 0, final = true): Generator<SimProgress, void, WorldState | undefined> {
    const e = this.completedEras;
    const params = this.params;
    this.state.eraIndex = e;
    const dt = (era.tectonicSpeed / 50) * (params.tectonicSpeedMultiplier / 50);
    const meteorChance = METEOR_RATE * Math.max(0, params.meteorFrequency ?? 0);
    let eruptions = 0;
    let impactCount = 0;
    let pending: ImpactRecord[] = [];
    for (let t = 0; t < era.ticks; t++) {
      const state = this.state;
      if (this.globalTick < CANOPY_COLLAPSE_TICKS) stepCanopyCollapse(state, this.globalTick);
      else state.canopyCollapseProgress = 1;
      if (this.fountains) {
        stepFountains(state);
        if (totalSubsurface(state) < state.initialSubsurfaceVolume * FOUNTAIN_CUTOFF) this.fountains = false;
      }
      if (meteorChance > 0 && this.meteorRng() < meteorChance) {
        pending.push(this.strike(randomSize(this.meteorRng())));
        impactCount++;
      }
      const boundaries = stepTectonics(state, this.plates, dt);
      eruptions += stepVolcanism(state, boundaries, dt);
      if (e >= SEQUESTRATION_ERA_INDEX) sequesterExcessWater(state);
      const hydro = stepHydrology(state);
      stepErosion(state, era.erosionPhase, hydro.order);
      stepLakeOutlets(state, era.erosionPhase, this.lakeRng);
      stepAtmosphere(state, (this.globalTick * DAYS_PER_TICK) % 365);
      state.impactWinter *= WINTER_DECAY;
      state.simulationYear += 1;
      this.globalTick++;
      const last = t === era.ticks - 1;
      if (!last && frameTicks > 0 && (t + 1) % frameTicks === 0) {
        const returned: WorldState | undefined = yield this.progress(era, e, totalEras, 'frame', t + 1, false, pending, eruptions, impactCount);
        pending = [];
        if (returned) this.state = returned;
      }
    }
    // Refresh water and drainage after the era's last erosion pass.
    stepHydrology(this.state);
    if (e >= BIOME_ERA_INDEX || final) assignBiomes(this.state);
    this.completedEras++;
    const returned: WorldState | undefined = yield this.progress(era, e, totalEras, 'era', era.ticks, final, pending, eruptions, impactCount);
    if (returned) this.state = returned;
  }

  private progress(
    era: EraConfig,
    index: number,
    totalEras: number,
    kind: 'frame' | 'era',
    eraTick: number,
    final: boolean,
    newImpacts: ImpactRecord[],
    eruptions: number,
    impacts: number,
  ): SimProgress {
    const state = this.state;
    let land = 0;
    let maxE = -Infinity;
    for (let i = 0; i < state.grid.cellCount; i++) {
      if (state.elevation[i] >= state.seaLevel) land++;
      maxE = Math.max(maxE, state.elevation[i] - state.seaLevel);
    }
    return {
      era: kind === 'era' ? index + 1 : index,
      totalEras,
      eraName: era.name,
      kind,
      eraTick,
      eraTicks: era.ticks,
      final,
      newImpacts,
      state,
      stats: {
        seaLevel: state.seaLevel,
        landFraction: land / state.grid.cellCount,
        maxElevation: maxE,
        eruptions,
        impacts,
        elapsedMs: performance.now() - this.t0,
      },
    };
  }
}

/** The full planned run, yielding once per era (or per frame with frameTicks > 0). */
export function* runSimulation(params: SimParams, frameTicks = 0): Generator<SimProgress, WorldState, WorldState | undefined> {
  return yield* new Simulation(params).runSchedule(frameTicks);
}
