// Shared enums and parameter types.
// Enums are `as const` objects (not TS `enum`) so the code runs under Node's
// type-stripping test runner as well as Vite.

export const RockType = {
  Continental: 0,
  Oceanic: 1,
  Sedimentary: 2,
} as const;
export type RockType = (typeof RockType)[keyof typeof RockType];

/** 12 Whittaker biomes. Ocean cells carry NO_BIOME. */
export const BiomeType = {
  Ice: 0,
  Tundra: 1,
  Taiga: 2,
  ColdDesert: 3,
  TemperateGrassland: 4,
  Shrubland: 5,
  TemperateDeciduousForest: 6,
  TemperateRainforest: 7,
  HotDesert: 8,
  Savanna: 9,
  TropicalSeasonalForest: 10,
  TropicalRainforest: 11,
} as const;
export type BiomeType = (typeof BiomeType)[keyof typeof BiomeType];
export const NO_BIOME = -1;
export const BIOME_COUNT = 12;

export const BIOME_NAMES: readonly string[] = [
  'Ice',
  'Tundra',
  'Taiga',
  'Cold Desert',
  'Temperate Grassland',
  'Shrubland',
  'Temperate Deciduous Forest',
  'Temperate Rainforest',
  'Hot Desert',
  'Savanna',
  'Tropical Seasonal Forest',
  'Tropical Rainforest',
];

export const BoundaryType = {
  None: 0,
  Convergent: 1,
  Divergent: 2,
  Transform: 3,
} as const;
export type BoundaryType = (typeof BoundaryType)[keyof typeof BoundaryType];

export interface SimParams {
  seed: number;
  /** Degrees, 0–90. */
  axialTilt: number;
  plateCount: number;
  subSurfaceWaterMultiplier: number;
  canopyWaterMass: number;
  tectonicSpeedMultiplier: number;
  eraCount: number;
  /** Random meteor strikes during the eras: 0 = none, 1 = a few per run, 3 = frequent. */
  meteorFrequency: number;
}

export const DEFAULT_PARAMS: SimParams = {
  seed: 1,
  axialTilt: 0,
  plateCount: 12,
  subSurfaceWaterMultiplier: 1.0,
  canopyWaterMass: 0.15,
  tectonicSpeedMultiplier: 50,
  eraCount: 10,
  meteorFrequency: 1,
};
