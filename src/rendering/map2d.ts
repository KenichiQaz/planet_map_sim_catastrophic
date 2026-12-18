// 2D map exporter. Paints, back to front:
//  1 ocean depth gradient · 2 land fills (biome or hypsometric) · 3 hillshade
//  4 offshore ripples + land contours (200 m) · 5 rivers · 6 coastline
//  7 mountain hachures · 8 paper texture — then graticule, outline, frame and an
//  optional title cartouche. Every layer is driven by a MapStyle, and the raster
//  can be laid out in any projection from projections.ts.

import type { WorldState } from '../core/world.ts';
import { isRiver } from '../core/hydrology.ts';
import { mulberry32, deriveSeed } from '../core/random.ts';
import { createNoise } from '../generation/noise.ts';
import { BiomeType } from '../core/types.ts';
import { MAP_BIOME_COLORS, hex, lerpRGB, type RGB } from './colors.ts';
import { marchingSquares, downsample } from './contours.ts';
import { upsample, rasterize, type MapRaster, type Upsampled } from './raster.ts';
import { getProjection, type Projection, type ProjectionId } from './projections.ts';

export const MAP_WIDTH = 4096;
export const MAP_HEIGHT = 2048;
/** Width the line weights and textures were designed at; other sizes scale from it. */
const DESIGN_WIDTH = 2048;
export const CONTOUR_INTERVAL = 200;
/** Vertical exaggeration for map hillshade and hachure slopes. */
export const MAP_RELIEF_EXAGGERATION = 40;
export const HACHURE_MIN_SLOPE_DEG = 15;
/** Hachures read slope with stronger exaggeration so ranges, not plains, get strokes. */
export const HACHURE_EXAGGERATION = 90;

// ---- styles -----------------------------------------------------------------

export type MapStyleId = 'parchment' | 'atlas' | 'satellite' | 'ink';

export interface MapStyle {
  id: MapStyleId;
  label: string;
  /** Background outside the map outline. */
  paper: RGB;
  /** Land fill from biome (-1 if none) and height above sea level (m). */
  land(biome: number, height: number): RGB;
  /** Ocean fill from depth below sea level (m, positive). */
  ocean(depth: number): RGB;
  lake: RGB;
  /** Hillshade strength on land and sea, 0..1. */
  relief: number;
  seaRelief: number;
  ripples: { color: string; alphas: [number, number] } | null;
  contours: { color: string; minor: number; major: number } | null;
  river: string;
  coast: { color: string; width: number } | null;
  hachures: { color: string; alpha: number } | null;
  /** Paper texture strength (0 = none) and darkened edges. */
  texture: number;
  vignette: boolean;
  graticule: string;
  outline: string;
  frame: string | null;
  cartouche: { fill: string; ink: string };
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
const stops = (s: [number, string][]): [number, RGB][] => s.map(([v, c]) => [v, hex(c)]);

const PARCHMENT_SEA = stops([[0, '#4a90b8'], [5500, '#1a3a5c']]);
const ATLAS_LAND = stops([[0, '#8fbc7f'], [400, '#b3cf8c'], [900, '#dcdb9c'], [1500, '#e3c88e'], [2200, '#c99c6c'], [3000, '#a5795a'], [3800, '#b9aca0'], [4500, '#f4f2ee']]);
const ATLAS_SEA = stops([[0, '#cfe8f4'], [200, '#b2d8ec'], [1500, '#86bddd'], [4000, '#5a9cc8'], [7000, '#3c7cb0']]);
const SAT_SEA = stops([[0, '#2f7fa8'], [150, '#1f6390'], [1200, '#163f6b'], [5000, '#0b2342']]);
const SAT_BIOME: RGB[] = [
  '#eef2f5', '#8c8b70', '#2f4a2c', '#a89878', '#8a9a4a', '#8f7f50',
  '#3f6a2a', '#2b5a2e', '#d2b47c', '#a69a52', '#4a7a2a', '#1f4f1f',
].map(hex);
const INK_SEA = stops([[0, '#ebe6d8'], [6000, '#ddd6c4']]);

export const MAP_STYLES: MapStyle[] = [
  {
    id: 'parchment',
    label: 'Parchment',
    paper: hex('#e9dcbc'),
    land: (b) => (b >= 0 ? MAP_BIOME_COLORS[b] : hex('#c8c083')),
    ocean: (d) => ramp(PARCHMENT_SEA, Math.sqrt(Math.min(1, d / 5500)) * 5500),
    lake: hex('#5d97bd'),
    relief: 0.6,
    seaRelief: 0.15,
    ripples: { color: '26, 58, 92', alphas: [0.35, 0.2] },
    contours: { color: '#5a4030', minor: 0.3, major: 0.55 },
    river: '#2a5080',
    coast: { color: '#2a1a0a', width: 1.5 },
    hachures: { color: '#3a2a1a', alpha: 0.8 },
    texture: 0.25,
    vignette: true,
    graticule: 'rgba(60, 40, 20, 0.18)',
    outline: '#2a1a0a',
    frame: '#2a1a0a',
    cartouche: { fill: 'rgba(244, 228, 190, 0.92)', ink: '#2a1a0a' },
  },
  {
    id: 'atlas',
    label: 'Atlas',
    paper: hex('#fbfaf6'),
    land: (b, h) => (b === BiomeType.Ice ? hex('#f7f9fb') : ramp(ATLAS_LAND, h)),
    ocean: (d) => ramp(ATLAS_SEA, d),
    lake: hex('#9fcbe6'),
    relief: 0.45,
    seaRelief: 0.08,
    ripples: null,
    contours: { color: '#7a6450', minor: 0.18, major: 0.35 },
    river: '#3a7fc0',
    coast: { color: '#35607f', width: 1 },
    hachures: null,
    texture: 0,
    vignette: false,
    graticule: 'rgba(60, 100, 140, 0.28)',
    outline: '#35607f',
    frame: '#3a3a3a',
    cartouche: { fill: 'rgba(255, 255, 255, 0.9)', ink: '#2c3e50' },
  },
  {
    id: 'satellite',
    label: 'Satellite',
    paper: hex('#05070c'),
    land: (b) => (b >= 0 ? SAT_BIOME[b] : hex('#7d7a5c')),
    ocean: (d) => ramp(SAT_SEA, d),
    lake: hex('#1d5c86'),
    relief: 0.8,
    seaRelief: 0.25,
    ripples: null,
    contours: null,
    river: 'rgba(40, 90, 140, 0.8)',
    coast: null,
    hachures: null,
    texture: 0,
    vignette: false,
    graticule: 'rgba(255, 255, 255, 0.1)',
    outline: 'rgba(255, 255, 255, 0.35)',
    frame: null,
    cartouche: { fill: 'rgba(8, 12, 20, 0.8)', ink: '#e8ecef' },
  },
  {
    id: 'ink',
    label: 'Ink',
    paper: hex('#f4efe2'),
    land: () => hex('#f7f3e8'),
    ocean: (d) => ramp(INK_SEA, d),
    lake: hex('#e3ddcd'),
    relief: 0.28,
    seaRelief: 0,
    ripples: { color: '20, 20, 20', alphas: [0.45, 0.25] },
    contours: { color: '#222222', minor: 0.15, major: 0.3 },
    river: '#1c1c1c',
    coast: { color: '#111111', width: 2 },
    hachures: { color: '#1a1a1a', alpha: 0.85 },
    texture: 0.12,
    vignette: false,
    graticule: 'rgba(0, 0, 0, 0.2)',
    outline: '#111111',
    frame: '#111111',
    cartouche: { fill: 'rgba(247, 243, 232, 0.95)', ink: '#111111' },
  },
];

export function getMapStyle(id: MapStyleId | string | undefined): MapStyle {
  return MAP_STYLES.find((s) => s.id === id) ?? MAP_STYLES[0];
}

export interface ExportOptions {
  width?: number;
  /** Defaults to width / projection aspect. */
  height?: number;
  /** Cartouche text; null or '' for no title. Defaults to "Planet <seed>". */
  title?: string | null;
  style?: MapStyleId;
  projection?: ProjectionId;
  /** Reuse a level-7 upsample across renders of the same world (previews). */
  upsampled?: Upsampled;
  onStage?: (stage: string) => void;
}

const nextFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Elevation gradient at a pixel in page axes (x right, y down), in metres per
 * metre of ground. Off-map neighbours count as flat.
 */
function gradientAt(r: MapRaster, px: number, py: number): { gx: number; gy: number } {
  const { width: w, height: h, elevation: E } = r;
  const wraps = r.projection.wraps;
  const x0 = px > 0 ? px - 1 : wraps ? w - 1 : px;
  const x1 = px < w - 1 ? px + 1 : wraps ? 0 : px;
  const y0 = Math.max(0, py - 1);
  const y1 = Math.min(h - 1, py + 1);
  const e = E[py * w + px];
  const at = (x: number, y: number) => {
    const v = E[y * w + x];
    return v === v ? v : e;
  };
  const i = py * w + px;
  const gx = x1 === x0 ? 0 : (at(x1, py) - at(x0, py)) / ((x1 > x0 ? x1 - x0 : 2) * (r.mppX[i] || 1));
  const gy = y1 === y0 ? 0 : (at(px, y1) - at(px, y0)) / ((y1 - y0) * (r.mppY[i] || 1));
  return { gx, gy };
}

export async function exportMap(state: WorldState, opts: ExportOptions = {}): Promise<HTMLCanvasElement> {
  const proj = getProjection(opts.projection);
  const style = getMapStyle(opts.style);
  const W = opts.width ?? MAP_WIDTH;
  const H = opts.height ?? Math.round(W / proj.aspect);
  const S = W / DESIGN_WIDTH; // pixel scale for strokes and textures
  const stage = async (s: string) => {
    opts.onStage?.(s);
    await nextFrame();
  };

  let up = opts.upsampled;
  if (!up) {
    await stage('Upsampling to level 7');
    up = upsample(state);
  }
  await stage('Projecting');
  const r = rasterize(state, up, W, H, proj);
  const sea = r.seaLevel;
  const E = r.elevation;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Layers 1–3: ocean, land fills, hillshade — per pixel.
  await stage('Painting terrain');
  const img = ctx.createImageData(W, H);
  const px = img.data;
  const zen = Math.PI / 4; // sun 45° above the horizon
  const az = (315 * Math.PI) / 180; // from the top-left of the page
  const cosZen = Math.cos(zen);
  const sinZen = Math.sin(zen);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let c: RGB;
      if (!r.inside[i]) {
        c = style.paper;
      } else {
        const h = E[i] - sea;
        const { gx, gy } = gradientAt(r, x, y);
        const slope = Math.atan(Math.hypot(gx, gy) * MAP_RELIEF_EXAGGERATION);
        // Aspect = direction the slope faces, clockwise from page-up. gy is d/d(down),
        // so the downslope vector in (right, up) is (-gx, +gy).
        const aspect = Math.atan2(-gx, gy);
        const shade = cosZen * Math.cos(slope) + sinZen * Math.sin(slope) * Math.cos(az - aspect);
        const f = Math.max(0, Math.min(1.2, shade / cosZen));
        let k: number;
        if (h < 0) {
          c = style.ocean(-h);
          k = 1 - style.seaRelief + style.seaRelief * f;
        } else if (r.lake[i] > 15) {
          c = style.lake;
          k = 1;
        } else {
          c = style.land(r.biome[i], h);
          k = 1 - style.relief + style.relief * f; // multiply-blend hillshade
        }
        c = [c[0] * k, c[1] * k, c[2] * k];
      }
      px[i * 4] = Math.min(255, c[0]);
      px[i * 4 + 1] = Math.min(255, c[1]);
      px[i * 4 + 2] = Math.min(255, c[2]);
      px[i * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  await stage('Drawing contours');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const cf = Math.max(1, Math.round(2 * S)); // contour sampling step, in pixels
  const half = downsample(E, W, H, cf);
  const wrap = proj.wraps;
  // Offshore ripple lines: classic engraved-coast look.
  if (style.ripples) {
    for (const [depth, alpha] of [[180, style.ripples.alphas[0]], [600, style.ripples.alphas[1]]] as const) {
      ctx.beginPath();
      marchingSquares(half.data, half.w, half.h, sea - depth, cf, (a, b, c2, d) => {
        ctx.moveTo(a, b);
        ctx.lineTo(c2, d);
      }, undefined, wrap);
      ctx.strokeStyle = `rgba(${style.ripples.color}, ${alpha})`;
      ctx.lineWidth = 0.7 * S;
      ctx.stroke();
    }
  }

  // Layer 4: land contours every 200 m (underwater contours skipped).
  if (style.contours) {
    let maxE = -Infinity;
    for (let i = 0; i < half.data.length; i++) if (half.data[i] > maxE) maxE = half.data[i];
    ctx.strokeStyle = style.contours.color;
    ctx.lineWidth = 0.5 * S;
    for (let lvl = sea + CONTOUR_INTERVAL; lvl < maxE; lvl += CONTOUR_INTERVAL) {
      const major = Math.round((lvl - sea) / CONTOUR_INTERVAL) % 5 === 0;
      ctx.globalAlpha = major ? style.contours.major : style.contours.minor;
      ctx.beginPath();
      marchingSquares(half.data, half.w, half.h, lvl, cf, (a, b, c2, d) => {
        ctx.moveTo(a, b);
        ctx.lineTo(c2, d);
      }, undefined, wrap);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // Layer 5: rivers along the simulation's flow graph.
  await stage('Tracing rivers');
  drawRivers(ctx, state, W, H, S, proj, style.river);

  // Layer 6: coastline at full resolution.
  if (style.coast) {
    await stage('Inking coastline');
    ctx.beginPath();
    marchingSquares(E, W, H, sea, 1, (a, b, c2, d) => {
      ctx.moveTo(a, b);
      ctx.lineTo(c2, d);
    }, undefined, wrap);
    ctx.strokeStyle = style.coast.color;
    ctx.lineWidth = style.coast.width * S;
    ctx.stroke();
  }

  // Layer 7: hachures.
  if (style.hachures) {
    await stage('Hachuring mountains');
    drawHachures(ctx, r, state.seed, S, style.hachures.color, style.hachures.alpha);
  }

  // Layer 8: paper.
  if (style.texture > 0 || style.vignette) {
    await stage('Ageing paper');
    drawPaper(ctx, W, H, state.seed, S, style.texture, style.vignette);
  }
  drawGraticule(ctx, W, H, S, proj, style);
  const title = opts.title === undefined ? `Planet ${state.seed}` : opts.title;
  drawFrame(ctx, W, H, title, S, style);
  await stage('Done');
  return canvas;
}

/** Page pixel position of a unit vector, or null if the projection hides it. */
function toPage(proj: Projection, x: number, y: number, z: number, W: number, H: number): [number, number] | null {
  const q = proj.forward(Math.asin(Math.max(-1, Math.min(1, y))), Math.atan2(x, z));
  return q ? [q[0] * W, q[1] * H] : null;
}

function drawRivers(
  ctx: CanvasRenderingContext2D,
  state: WorldState,
  W: number,
  H: number,
  S: number,
  proj: Projection,
  color: string,
): void {
  const grid = state.grid;
  const n = grid.cellCount;
  const p = grid.positions;
  const river = new Uint8Array(n);
  const hasUpstream = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (isRiver(state, i)) river[i] = 1;
  for (let i = 0; i < n; i++) {
    const d = state.flowDir[i];
    if (river[i] && d >= 0) hasUpstream[d] = 1;
  }
  const proj3 = (i: number) => toPage(proj, p[i * 3], p[i * 3 + 1], p[i * 3 + 2], W, H);
  const lonOf = (i: number) => Math.atan2(p[i * 3], p[i * 3 + 2]);
  const splits = (a: number, b: number) => proj.splits?.(lonOf(a), lonOf(b)) ?? false;
  const jump = W / 4; // a longer step crosses a map seam (antimeridian, hemisphere edge)
  const drawn = new Uint8Array(n);
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let s = 0; s < n; s++) {
    if (!river[s] || hasUpstream[s]) continue;
    // Walk downstream from a source; null marks a hidden point.
    const pts: ([number, number] | null)[] = [];
    const acc: number[] = [];
    let c = s;
    for (let guard = 0; guard < n; guard++) {
      pts.push(proj3(c));
      acc.push(state.flowAccumulation[c]);
      const d = state.flowDir[c];
      if (d < 0) break;
      if (splits(c, d)) {
        // The next step crosses a gap in the map: stop drawing this river.
        pts.push(null);
        acc.push(0);
        break;
      }
      if (state.elevation[d] < state.seaLevel) {
        // End at the coast: halfway to the ocean cell.
        const a = proj3(c);
        const b = proj3(d);
        if (a && b && Math.abs(b[0] - a[0]) < jump) pts.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        else pts.push(null);
        acc.push(state.flowAccumulation[c]);
        break;
      }
      if (drawn[c]) break;
      drawn[c] = 1;
      c = d;
    }
    if (pts.length < 2) continue;
    // Quadratic smoothing through segment midpoints; width grows downstream.
    const mid = (a: [number, number], b: [number, number]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    for (let k = 0; k < pts.length - 1; k++) {
      const pk = pts[k];
      const pn = pts[k + 1];
      const pp = k > 0 ? pts[k - 1] : null;
      if (!pk || !pn) continue;
      const start = k === 0 || !pp ? pk : mid(pp, pk);
      const end = k === pts.length - 2 ? pn : mid(pk, pn);
      if (Math.abs(end[0] - start[0]) > jump || Math.abs(pk[0] - start[0]) > jump || Math.abs(end[1] - start[1]) > jump) continue;
      ctx.lineWidth = S * Math.min(3, Math.max(0.9, Math.log(acc[k]) * 0.3));
      ctx.beginPath();
      ctx.moveTo(start[0], start[1]);
      if (start === pk) ctx.lineTo(end[0], end[1]);
      else ctx.quadraticCurveTo(pk[0], pk[1], end[0], end[1]);
      ctx.stroke();
    }
  }
}

function drawHachures(ctx: CanvasRenderingContext2D, r: MapRaster, seed: number, S: number, color: string, alpha: number): void {
  const { width: W, height: H, elevation: E, seaLevel: sea } = r;
  const rng = mulberry32(deriveSeed(seed, 91));
  const minSlope = (HACHURE_MIN_SLOPE_DEG * Math.PI) / 180;
  const step = Math.max(1, Math.round(4 * S));
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let y = step; y < H - step; y += step) {
    for (let x = 0; x < W; x += step) {
      const sx = Math.min(W - 1, Math.floor(x + rng() * step));
      const sy = Math.min(H - 1, Math.floor(y + rng() * step));
      if (!r.inside[sy * W + sx]) continue;
      const h = E[sy * W + sx] - sea;
      if (h < 150) continue;
      const { gx, gy } = gradientAt(r, sx, sy);
      const g = Math.hypot(gx, gy);
      const slope = Math.atan(g * HACHURE_EXAGGERATION);
      if (slope < minSlope) continue;
      // Density proportional to elevation.
      if (rng() > Math.min(1, 0.3 + h / 1800)) continue;
      // Stroke along the fall line (downslope), longer on steeper ground.
      const len = S * (3 + 7 * Math.min(1, (slope - minSlope) / (Math.PI / 4)));
      // Downslope in page coordinates (x right, y down) is -(gx, gy).
      const dx = -gx / g;
      const dy = -gy / g;
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + dx * len, sy + dy * len);
    }
  }
  ctx.lineWidth = 0.9 * S;
  ctx.globalAlpha = alpha;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawPaper(ctx: CanvasRenderingContext2D, W: number, H: number, seed: number, S: number, strength: number, vignette: boolean): void {
  ctx.save();
  if (strength > 0) {
    const tw = Math.ceil(W / 4);
    const th = Math.ceil(H / 4);
    const tex = document.createElement('canvas');
    tex.width = tw;
    tex.height = th;
    const tctx = tex.getContext('2d')!;
    const img = tctx.createImageData(tw, th);
    const noise = createNoise(deriveSeed(seed, 93));
    const light = hex('#f6e8c4');
    const dark = hex('#b89466');
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const n1 = noise.fbm(x / (90 * S), y / (90 * S), 0.5, 4);
        const n2 = noise.noise3(x / (6 * S), y / (6 * S), 3.1);
        const t = Math.max(0, Math.min(1, 0.45 + 0.45 * n1 + 0.08 * n2));
        const c = lerpRGB(light, dark, t);
        const i = (y * tw + x) * 4;
        img.data[i] = c[0];
        img.data[i + 1] = c[1];
        img.data[i + 2] = c[2];
        img.data[i + 3] = 255;
      }
    }
    tctx.putImageData(img, 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = strength;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(tex, 0, 0, W, H);
  }
  if (vignette) {
    // Darkened edges.
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 1;
    const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.62);
    vg.addColorStop(0, 'rgba(255,255,255,0)');
    vg.addColorStop(1, 'rgba(120,85,45,0.45)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}

/** Stroke a polyline of page coordinates (0..1), breaking at seams and hidden points. */
function strokePolyline(ctx: CanvasRenderingContext2D, pts: ([number, number] | null)[], W: number, H: number): void {
  let prev: [number, number] | null = null;
  for (const q of pts) {
    if (!q) { prev = null; continue; }
    const x = q[0] * W;
    const y = q[1] * H;
    if (prev && Math.abs(x - prev[0]) < W / 4 && Math.abs(y - prev[1]) < H / 4) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    prev = [x, y];
  }
}

function drawGraticule(ctx: CanvasRenderingContext2D, W: number, H: number, S: number, proj: Projection, style: MapStyle): void {
  const rad = Math.PI / 180;
  ctx.save();
  // Faint graticule every 30°.
  ctx.strokeStyle = style.graticule;
  ctx.lineWidth = 0.6 * S;
  ctx.setLineDash([4 * S, 6 * S]);
  ctx.beginPath();
  for (let lon = -150; lon <= 150; lon += 30) {
    const pts: ([number, number] | null)[] = [];
    for (let lat = -90; lat <= 90; lat += 1) pts.push(proj.forward(lat * rad, lon * rad));
    strokePolyline(ctx, pts, W, H);
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const pts: ([number, number] | null)[] = [];
    for (let lon = -180; lon <= 180; lon += 1) {
      const l = Math.min(Math.PI - 1e-6, lon * rad);
      if (lon > -180 && proj.splits?.(l - rad, l)) pts.push(null);
      pts.push(proj.forward(lat * rad, l));
    }
    strokePolyline(ctx, pts, W, H);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  // Outline of non-rectangular projections.
  const outline = proj.outline();
  if (outline.length) {
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = 1.5 * S;
    ctx.beginPath();
    for (const line of outline) strokePolyline(ctx, line, W, H);
    ctx.stroke();
  }
  ctx.restore();
}

function drawFrame(ctx: CanvasRenderingContext2D, W: number, H: number, title: string | null, S: number, style: MapStyle): void {
  ctx.save();
  if (style.frame) {
    // Double border.
    ctx.strokeStyle = style.frame;
    ctx.lineWidth = 6 * S;
    ctx.strokeRect(3 * S, 3 * S, W - 6 * S, H - 6 * S);
    ctx.lineWidth = 1.2 * S;
    ctx.strokeRect(12 * S, 12 * S, W - 24 * S, H - 24 * S);
  }
  if (title) {
    // Title cartouche.
    const fontSize = Math.round(Math.min(H, W / 2) * 0.034);
    ctx.font = `italic ${fontSize}px "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif`;
    const tw = ctx.measureText(title).width;
    const bw = tw + fontSize * 2;
    const bh = fontSize * 1.9;
    const bx = 34 * S;
    const by = H - bh - 34 * S;
    ctx.fillStyle = style.cartouche.fill;
    ctx.strokeStyle = style.cartouche.ink;
    ctx.lineWidth = 1.5 * S;
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeRect(bx, by, bw, bh);
    ctx.strokeRect(bx + 4 * S, by + 4 * S, bw - 8 * S, bh - 8 * S);
    ctx.fillStyle = style.cartouche.ink;
    ctx.textBaseline = 'middle';
    ctx.fillText(title, bx + fontSize, by + bh / 2 + S);
  }
  ctx.restore();
}
