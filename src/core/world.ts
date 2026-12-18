// World state: column-oriented Float32Array buffers, one per cell attribute,
// plus global scalars. No per-cell objects.

import { subdivide, type IcoGrid } from './icosphere.ts';
import { NO_BIOME } from './types.ts';

/** Every per-cell attribute. Order is stable; used for clone/transfer/upsample. */
export const CELL_ATTRIBUTES = [
  'elevation', // metres relative to the reference datum (initial sea level = 0)
  'plateId',
  'rockType', // RockType
  'waterDepth', // metres of standing water (ocean or lake)
  'subsurfacePressure', // metres of water column stored underground
  'temperature', // °C, annual mean
  'humidity', // 0..1 atmospheric moisture
  'sediment', // metres of loose sediment in transit / recently deposited
  'flowAccumulation', // upstream drainage, in precipitation-weighted cells
  'flowDir', // index of downstream neighbor, -1 for ocean cells
  'precipitation', // 0..~1.5 annual precipitation index
  'biome', // BiomeType, NO_BIOME for ocean
  'magmaPressure', // 0..eruption threshold
  'windU', // eastward wind component
  'windV', // northward wind component
  'slope', // radians toward downstream neighbor (with vertical exaggeration)
  'fracture', // 0..1 how shattered the crust is by the catastrophe (raises erodibility)
  'swell', // metres of thermal (hotspot) uplift in continental crust; subsides over time
  'edifice', // metres of volcanic rock built on oceanic crust (seamounts); survives cooling
] as const;

export type CellAttribute = (typeof CELL_ATTRIBUTES)[number];

export type CellBuffers = { [K in CellAttribute]: Float32Array };

export interface WorldScalars {
  seaLevel: number;
  /** Degrees. */
  axialTilt: number;
  simulationYear: number;
  /** Total surface water, in metre·cells (cell areas are ~equal on an icosphere). */
  totalWaterVolume: number;
  canopyActive: boolean;
  atmosphericPressure: number;
  uniformTemperature: number;
  /** Canopy water that has not yet fallen as rain (metre·cells). */
  canopyWaterRemaining: number;
  /** 0 = canopy intact, 1 = fully collapsed (temperature differentiation complete). */
  canopyCollapseProgress: number;
  /** Subsurface water at generation time (metre·cells); used for depletion stats. */
  initialSubsurfaceVolume: number;
  /** 0-based index of the era currently running. */
  eraIndex: number;
  seed: number;
  /** Global cooling (°C) from impact dust; decays each tick. */
  impactWinter: number;
}

export interface WorldState extends CellBuffers, WorldScalars {
  grid: IcoGrid;
  /** Mantle hotspot positions, xyz per hotspot, fixed in the mantle frame. */
  hotspots: Float32Array;
}

export function createWorldState(grid: IcoGrid): WorldState {
  const n = grid.cellCount;
  const buffers = {} as CellBuffers;
  for (const name of CELL_ATTRIBUTES) buffers[name] = new Float32Array(n);
  buffers.flowDir.fill(-1);
  buffers.biome.fill(NO_BIOME);
  return {
    grid,
    ...buffers,
    hotspots: new Float32Array(0),
    seaLevel: 0,
    axialTilt: 0,
    simulationYear: 0,
    totalWaterVolume: 0,
    canopyActive: true,
    atmosphericPressure: 1,
    uniformTemperature: 15,
    canopyWaterRemaining: 0,
    canopyCollapseProgress: 0,
    initialSubsurfaceVolume: 0,
    eraIndex: 0,
    seed: 0,
    impactWinter: 0,
  };
}

export function cloneWorldState(s: WorldState): WorldState {
  const out = { ...s };
  for (const name of CELL_ATTRIBUTES) out[name] = s[name].slice();
  out.hotspots = s.hotspots.slice();
  return out;
}

export function scalarsOf(s: WorldState): WorldScalars {
  return {
    seaLevel: s.seaLevel,
    axialTilt: s.axialTilt,
    simulationYear: s.simulationYear,
    totalWaterVolume: s.totalWaterVolume,
    canopyActive: s.canopyActive,
    atmosphericPressure: s.atmosphericPressure,
    uniformTemperature: s.uniformTemperature,
    canopyWaterRemaining: s.canopyWaterRemaining,
    canopyCollapseProgress: s.canopyCollapseProgress,
    initialSubsurfaceVolume: s.initialSubsurfaceVolume,
    eraIndex: s.eraIndex,
    seed: s.seed,
    impactWinter: s.impactWinter,
  };
}

/** Plain-data form of a WorldState, suitable for postMessage with transfer. */
export interface SerializedWorld {
  gridLevel: number;
  scalars: WorldScalars;
  buffers: CellBuffers;
  hotspots: Float32Array;
}

export function serializeWorldState(s: WorldState): { data: SerializedWorld; transfer: ArrayBuffer[] } {
  const buffers = {} as CellBuffers;
  const transfer: ArrayBuffer[] = [];
  for (const name of CELL_ATTRIBUTES) {
    buffers[name] = s[name];
    transfer.push(s[name].buffer as ArrayBuffer);
  }
  transfer.push(s.hotspots.buffer as ArrayBuffer);
  return {
    data: { gridLevel: s.grid.level, scalars: scalarsOf(s), buffers, hotspots: s.hotspots },
    transfer,
  };
}

export function deserializeWorldState(d: SerializedWorld, grid: IcoGrid = subdivide(d.gridLevel)): WorldState {
  return { grid, ...d.scalars, ...d.buffers, hotspots: d.hotspots };
}

export function landFraction(s: WorldState): number {
  let land = 0;
  for (let i = 0; i < s.grid.cellCount; i++) if (s.elevation[i] >= s.seaLevel) land++;
  return land / s.grid.cellCount;
}

export function totalSubsurface(s: WorldState): number {
  let t = 0;
  for (let i = 0; i < s.grid.cellCount; i++) t += s.subsurfacePressure[i];
  return t;
}
