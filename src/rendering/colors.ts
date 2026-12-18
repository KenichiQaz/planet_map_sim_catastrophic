// Color ramps shared by the globe preview and the map exporter.

import type { WorldState } from '../core/world.ts';
import { BIOME_COUNT } from '../core/types.ts';

export type RGB = [number, number, number];

export type GlobeColorMode = 'elevation' | 'biome' | 'temperature' | 'precipitation' | 'plates';

export function hex(h: string): RGB {
  const v = parseInt(h.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

function ramp(stops: [number, RGB][], v: number): RGB {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [v0, c0] = stops[i - 1];
      const [v1, c1] = stops[i];
      return lerpRGB(c0, c1, (v - v0) / (v1 - v0));
    }
  }
  return stops[stops.length - 1][1];
}

// Plan Step 2 bands: ocean blue gradient, 0–1000 m green, 1000–3000 m brown, >3000 m white.
// Heights are relative to the current sea level, not the fixed datum.
const OCEAN_RAMP: [number, RGB][] = [
  [-6000, hex('#0b1f3a')],
  [-3000, hex('#14386b')],
  [-500, hex('#2463a6')],
  [0, hex('#4a90c8')],
];
const LAND_RAMP: [number, RGB][] = [
  [0, hex('#5f9e4a')],
  [1000, hex('#3f7a35')],
  [1001, hex('#8a6d45')],
  [3000, hex('#6b4e31')],
  [3001, hex('#d9d6cf')],
  [6000, hex('#ffffff')],
];

export function elevationColor(heightAboveSea: number): RGB {
  return heightAboveSea < 0 ? ramp(OCEAN_RAMP, heightAboveSea) : ramp(LAND_RAMP, heightAboveSea);
}

/** Saturated-ish biome colors for the globe preview. */
export const GLOBE_BIOME_COLORS: RGB[] = [
  hex('#f4f8fb'), // Ice
  hex('#a9b49a'), // Tundra
  hex('#3d6b4f'), // Taiga
  hex('#b8ab8a'), // Cold Desert
  hex('#b5c46b'), // Temperate Grassland
  hex('#a39a52'), // Shrubland
  hex('#4f8f3a'), // Temperate Deciduous Forest
  hex('#2e6d4a'), // Temperate Rainforest
  hex('#e3c886'), // Hot Desert
  hex('#c7b052'), // Savanna
  hex('#5f9a2f'), // Tropical Seasonal Forest
  hex('#1f6b2a'), // Tropical Rainforest
];

/** Muted parchment-toned biome fills for the fantasy map (Step 11). */
export const MAP_BIOME_COLORS: RGB[] = [
  hex('#f2eee4'), // Ice — pale bone
  hex('#c9c3a6'), // Tundra — grey sage
  hex('#8c9670'), // Taiga — dark olive
  hex('#d4c4a0'), // Cold Desert — pale tan
  hex('#c8c083'), // Temperate Grassland — straw
  hex('#c2a98a'), // Shrubland — dusty rose-tan
  hex('#a1a66e'), // Temperate Deciduous Forest — olive
  hex('#7f8f66'), // Temperate Rainforest — deep olive
  hex('#e2c99a'), // Hot Desert — sand
  hex('#d1b77c'), // Savanna — ochre
  hex('#9aa463'), // Tropical Seasonal Forest — moss
  hex('#76895a'), // Tropical Rainforest — dark moss
];

if (GLOBE_BIOME_COLORS.length !== BIOME_COUNT || MAP_BIOME_COLORS.length !== BIOME_COUNT) {
  throw new Error('biome palette size mismatch');
}

const TEMP_RAMP: [number, RGB][] = [
  [-40, hex('#2b2d7c')],
  [-15, hex('#4a7bd0')],
  [0, hex('#bde0f0')],
  [12, hex('#f3e7a0')],
  [24, hex('#f08a3c')],
  [40, hex('#a3171c')],
];
const PRECIP_RAMP: [number, RGB][] = [
  [0, hex('#c9a26b')],
  [0.3, hex('#e8dca0')],
  [0.6, hex('#8cc48a')],
  [1.0, hex('#2f8f9d')],
  [1.5, hex('#1b3f8f')],
];

function plateColor(id: number): RGB {
  const h = ((id * 137.508) % 360) / 360;
  const s = 0.55;
  const l = 0.55;
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}

/** Fill `out` (3 floats per cell, 0..1) with the chosen color mode. */
export function fillCellColors(state: WorldState, mode: GlobeColorMode, out: Float32Array): void {
  const n = state.grid.cellCount;
  for (let i = 0; i < n; i++) {
    const h = state.elevation[i] - state.seaLevel;
    let c: RGB;
    if (mode === 'plates') {
      c = lerpRGB(plateColor(state.plateId[i]), h < 0 ? [20, 40, 80] : [255, 255, 255], 0.25);
    } else if (h < 0 && mode !== 'temperature') {
      c = elevationColor(h);
    } else if (mode === 'biome') {
      const b = state.biome[i];
      c = b >= 0 ? GLOBE_BIOME_COLORS[b] : elevationColor(h);
    } else if (mode === 'temperature') {
      c = ramp(TEMP_RAMP, state.temperature[i]);
    } else if (mode === 'precipitation') {
      c = ramp(PRECIP_RAMP, state.precipitation[i]);
    } else {
      c = elevationColor(h);
    }
    out[i * 3] = c[0] / 255;
    out[i * 3 + 1] = c[1] / 255;
    out[i * 3 + 2] = c[2] / 255;
  }
}
