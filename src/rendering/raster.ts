// Pure (DOM-free) rasterization for the map exporter:
//  1. upsample level-5 WorldState fields to the level-7 icosphere by repeated
//     edge-midpoint averaging (exact barycentric interpolation on level-5 faces),
//     adding fine fbm detail so coasts and ridges aren't faceted;
//  2. project onto a W×H raster in any projection (projections.ts), finding each
//     pixel's nearest level-7 cell with a coherent greedy walk and blending its
//     neighborhood. Pixels outside the projection's outline are NaN / inside = 0.

import { subdivide, nearestCell, type IcoGrid } from '../core/icosphere.ts';
import type { WorldState } from '../core/world.ts';
import { createNoise } from '../generation/noise.ts';
import { deriveSeed } from '../core/random.ts';
import { getProjection, type Projection } from './projections.ts';

const EARTH_RADIUS = 6_371_000;

export const EXPORT_GRID_LEVEL = 7;

export interface Upsampled {
  grid: IcoGrid;
  elevation: Float32Array;
  biome: Float32Array;
  lakeDepth: Float32Array;
}

export interface MapRaster {
  width: number;
  height: number;
  seaLevel: number;
  /** Datum elevation per pixel (metres). */
  elevation: Float32Array;
  /** BiomeType per pixel, -1 for ocean. */
  biome: Int8Array;
  /** Lake water depth per pixel (0 where no lake). */
  lake: Float32Array;
  /** 1 where the pixel is on the map, 0 outside the projection's outline. */
  inside: Uint8Array;
  /** Ground metres per pixel along page x and y, for slope and hillshade. */
  mppX: Float32Array;
  mppY: Float32Array;
  projection: Projection;
}

function hash(v: number): number {
  let h = Math.imul(v ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export function upsample(state: WorldState, level = EXPORT_GRID_LEVEL): Upsampled {
  const src = state.grid;
  const grid = subdivide(level);
  const n0 = src.cellCount;
  const n = grid.cellCount;
  if (src.level > level) throw new Error('cannot upsample to a coarser grid');
  const mp = grid.midParents;
  const elevation = new Float32Array(n);
  const biome = new Float32Array(n);
  const lakeDepth = new Float32Array(n);
  elevation.set(state.elevation);
  biome.set(state.biome);
  for (let i = 0; i < n0; i++) {
    lakeDepth[i] = state.elevation[i] >= state.seaLevel ? state.waterDepth[i] : 0;
  }
  for (let v = n0; v < n; v++) {
    const a = mp[(v - 12) * 2];
    const b = mp[(v - 12) * 2 + 1];
    elevation[v] = 0.5 * (elevation[a] + elevation[b]);
    lakeDepth[v] = 0.5 * (lakeDepth[a] + lakeDepth[b]);
    let pick = hash(v) & 1 ? a : b;
    if (biome[pick] < 0) pick = pick === a ? b : a; // prefer a land biome at coasts
    biome[v] = biome[pick];
  }
  // Fine detail: stronger in high relief, gentle near the coast.
  const noise = createNoise(deriveSeed(state.seed, 77));
  const sea = state.seaLevel;
  const p = grid.positions;
  for (let v = 0; v < n; v++) {
    const h = Math.abs(elevation[v] - sea);
    const amp = Math.min(450, 70 + 0.12 * h);
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    elevation[v] += amp * noise.fbm(x * 14, y * 14, z * 14, 4, 2.1, 0.5);
  }
  return { grid, elevation, biome, lakeDepth };
}

export function rasterize(
  state: WorldState,
  up: Upsampled,
  width: number,
  height: number,
  proj: Projection = getProjection('equirectangular'),
): MapRaster {
  const { grid, elevation, biome, lakeDepth } = up;
  const pos = grid.positions;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const size = width * height;
  const outE = new Float32Array(size).fill(NaN);
  const outB = new Int8Array(size).fill(-1);
  const outL = new Float32Array(size);
  const inside = new Uint8Array(size);
  const mppX = new Float32Array(size);
  const mppY = new Float32Array(size);
  const sigma = grid.spacing * 0.75;
  const inv2s = 1 / (sigma * sigma);
  // Biomes are categorical: look them up at a domain-warped position so their
  // boundaries meander instead of tracing the level-7 cell outlines.
  const warp = createNoise(deriveSeed(state.seed, 78));
  const warpAmp = grid.spacing * 1.6;
  const ll = new Float64Array(2);
  // Unit vectors of the previous and current row, for metres-per-pixel.
  let prevRow = new Float64Array(width * 3).fill(NaN);
  let curRow = new Float64Array(width * 3).fill(NaN);
  const fallbackMpp = (2 * Math.PI * EARTH_RADIUS) / width;
  let hint = 0;
  let biomeHint = 0;
  for (let py = 0; py < height; py++) {
    curRow.fill(NaN);
    for (let px = 0; px < width; px++) {
      if (!proj.inverse((px + 0.5) / width, (py + 0.5) / height, ll)) continue;
      const lat = ll[0];
      const lon = ll[1];
      const cl = Math.cos(lat);
      const x = cl * Math.sin(lon);
      const y = Math.sin(lat);
      const z = cl * Math.cos(lon);
      curRow[px * 3] = x; curRow[px * 3 + 1] = y; curRow[px * 3 + 2] = z;
      const c = nearestCell(grid, x, y, z, hint);
      hint = c;
      // Gaussian blend over the nearest cell and its ring of neighbors.
      let ws = 0, es = 0, ls = 0;
      const dc = 1 - (pos[c * 3] * x + pos[c * 3 + 1] * y + pos[c * 3 + 2] * z);
      let w = Math.exp(-2 * dc * inv2s);
      ws += w; es += w * elevation[c]; ls += w * lakeDepth[c];
      for (let k = off[c], e = off[c + 1]; k < e; k++) {
        const j = list[k];
        // 1 - cos(a) ≈ a²/2 for small angles.
        const dj = 1 - (pos[j * 3] * x + pos[j * 3 + 1] * y + pos[j * 3 + 2] * z);
        w = Math.exp(-2 * dj * inv2s);
        ws += w; es += w * elevation[j]; ls += w * lakeDepth[j];
      }
      const idx = py * width + px;
      inside[idx] = 1;
      outE[idx] = es / ws;
      outL[idx] = ls / ws;
      const wf = 9;
      let bx = x + warpAmp * warp.noise3(x * wf, y * wf, z * wf);
      let by = y + warpAmp * warp.noise3(x * wf + 17, y * wf, z * wf);
      let bz = z + warpAmp * warp.noise3(x * wf, y * wf + 31, z * wf);
      const bl = Math.hypot(bx, by, bz);
      bx /= bl; by /= bl; bz /= bl;
      biomeHint = nearestCell(grid, bx, by, bz, biomeHint || c);
      let b = biome[biomeHint];
      if (b < 0) b = biome[c]; // warped into the sea: fall back to the local cell
      outB[idx] = b;
      // Ground distance to the left and upper pixels (chord ≈ arc at pixel scale);
      // 0 when that neighbour is off the map, filled from the other side below.
      if (px > 0 && curRow[px * 3 - 3] === curRow[px * 3 - 3]) {
        mppX[idx] = Math.hypot(x - curRow[px * 3 - 3], y - curRow[px * 3 - 2], z - curRow[px * 3 - 1]) * EARTH_RADIUS;
      }
      if (prevRow[px * 3] === prevRow[px * 3]) {
        mppY[idx] = Math.hypot(x - prevRow[px * 3], y - prevRow[px * 3 + 1], z - prevRow[px * 3 + 2]) * EARTH_RADIUS;
      }
    }
    // Pixels with no left neighbour take the distance to their right neighbour.
    for (let px = width - 2; px >= 0; px--) {
      const i = py * width + px;
      if (inside[i] && mppX[i] === 0) mppX[i] = mppX[i + 1] || fallbackMpp;
    }
    const t = prevRow; prevRow = curRow; curRow = t;
  }
  // Pixels with no upper neighbour take the distance to the pixel below.
  for (let py = height - 2; py >= 0; py--) {
    for (let px = 0; px < width; px++) {
      const i = py * width + px;
      if (inside[i] && mppY[i] === 0) mppY[i] = mppY[i + width] || fallbackMpp;
    }
  }
  for (let i = 0; i < size; i++) {
    if (!inside[i]) continue;
    if (mppX[i] === 0) mppX[i] = fallbackMpp;
    if (mppY[i] === 0) mppY[i] = fallbackMpp;
  }
  return { width, height, seaLevel: state.seaLevel, elevation: outE, biome: outB, lake: outL, inside, mppX, mppY, projection: proj };
}

/** Project a unit vector to equirectangular pixel coordinates. */
export function projectXYZ(x: number, y: number, z: number, width: number, height: number): [number, number] {
  const lon = Math.atan2(x, z);
  const lat = Math.asin(Math.max(-1, Math.min(1, y)));
  return [((lon + Math.PI) / (2 * Math.PI)) * width, ((Math.PI / 2 - lat) / Math.PI) * height];
}
