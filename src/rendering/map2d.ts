// 2D fantasy map exporter. Paints, back to front:
//  1 ocean depth gradient · 2 biome fills · 3 hillshade (multiply 60%)
//  4 contours (200 m) · 5 rivers · 6 coastline · 7 mountain hachures
//  8 parchment texture (multiply 25%) — then a frame and title cartouche.

import type { WorldState } from '../core/world.ts';
import { isRiver } from '../core/hydrology.ts';
import { mulberry32, deriveSeed } from '../core/random.ts';
import { createNoise } from '../generation/noise.ts';
import { MAP_BIOME_COLORS, hex, lerpRGB, type RGB } from './colors.ts';
import { marchingSquares, downsample } from './contours.ts';
import { upsample, rasterize, projectXYZ, type MapRaster } from './raster.ts';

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
const EARTH_RADIUS = 6_371_000;

const SHALLOW = hex('#4a90b8');
const DEEP = hex('#1a3a5c');
const LAKE = hex('#5d97bd');
const FALLBACK_LAND = hex('#c8c083');

export interface ExportOptions {
  width?: number;
  height?: number;
  title?: string;
  onStage?: (stage: string) => void;
}

const nextFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/** Slope (radians) and downslope direction of the raster at a pixel. */
function gradientAt(r: MapRaster, px: number, py: number): { gx: number; gy: number } {
  const { width: w, height: h, elevation: E } = r;
  const x0 = (px - 1 + w) % w;
  const x1 = (px + 1) % w;
  const y0 = Math.max(0, py - 1);
  const y1 = Math.min(h - 1, py + 1);
  const lat = Math.PI / 2 - ((py + 0.5) / h) * Math.PI;
  const dxm = ((2 * Math.PI * EARTH_RADIUS) / w) * Math.max(0.05, Math.cos(lat));
  const dym = (Math.PI * EARTH_RADIUS) / h;
  const gx = (E[py * w + x1] - E[py * w + x0]) / (2 * dxm);
  const gy = (E[y1 * w + px] - E[y0 * w + px]) / ((y1 - y0) * dym);
  return { gx, gy };
}

export async function exportMap(state: WorldState, opts: ExportOptions = {}): Promise<HTMLCanvasElement> {
  const W = opts.width ?? MAP_WIDTH;
  const H = opts.height ?? MAP_HEIGHT;
  const S = W / DESIGN_WIDTH; // pixel scale for strokes and textures
  const stage = async (s: string) => {
    opts.onStage?.(s);
    await nextFrame();
  };

  await stage('Upsampling to level 7');
  const up = upsample(state);
  await stage('Projecting');
  const r = rasterize(state, up, W, H);
  const sea = r.seaLevel;
  const E = r.elevation;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Layers 1–3: ocean, biome fills, hillshade — per pixel.
  await stage('Painting terrain');
  const img = ctx.createImageData(W, H);
  const px = img.data;
  const zen = Math.PI / 4; // sun 45° above the horizon
  const az = (315 * Math.PI) / 180; // from the north-west
  const cosZen = Math.cos(zen);
  const sinZen = Math.sin(zen);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const h = E[i] - sea;
      let c: RGB;
      const { gx, gy } = gradientAt(r, x, y);
      const slope = Math.atan(Math.hypot(gx, gy) * MAP_RELIEF_EXAGGERATION);
      // Aspect = direction the slope faces, clockwise from north. gy is d/d(south),
      // so the downslope vector in (east, north) is (-gx, +gy).
      const aspect = Math.atan2(-gx, gy);
      const shade = cosZen * Math.cos(slope) + sinZen * Math.sin(slope) * Math.cos(az - aspect);
      const f = Math.max(0, Math.min(1.2, shade / cosZen));
      if (h < 0) {
        c = lerpRGB(SHALLOW, DEEP, Math.sqrt(Math.min(1, -h / 5500)));
        const k = 1 - 0.15 + 0.15 * f;
        c = [c[0] * k, c[1] * k, c[2] * k];
      } else if (r.lake[i] > 15) {
        c = LAKE;
      } else {
        const b = r.biome[i];
        c = b >= 0 ? MAP_BIOME_COLORS[b] : FALLBACK_LAND;
        const k = 1 - 0.6 + 0.6 * f; // multiply-blend hillshade at 60%
        c = [c[0] * k, c[1] * k, c[2] * k];
      }
      px[i * 4] = Math.min(255, c[0]);
      px[i * 4 + 1] = Math.min(255, c[1]);
      px[i * 4 + 2] = Math.min(255, c[2]);
      px[i * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Offshore ripple lines: classic engraved-coast look.
  await stage('Drawing contours');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const cf = Math.max(1, Math.round(2 * S)); // contour sampling step, in pixels
  const half = downsample(E, W, H, cf);
  for (const [depth, alpha] of [[180, 0.35], [600, 0.2]] as const) {
    ctx.beginPath();
    marchingSquares(half.data, half.w, half.h, sea - depth, cf, (a, b, c2, d) => {
      ctx.moveTo(a, b);
      ctx.lineTo(c2, d);
    });
    ctx.strokeStyle = `rgba(26, 58, 92, ${alpha})`;
    ctx.lineWidth = 0.7 * S;
    ctx.stroke();
  }

  // Layer 4: land contours every 200 m (underwater contours skipped).
  let maxE = -Infinity;
  for (let i = 0; i < half.data.length; i++) maxE = Math.max(maxE, half.data[i]);
  ctx.strokeStyle = '#5a4030';
  ctx.lineWidth = 0.5 * S;
  for (let lvl = sea + CONTOUR_INTERVAL; lvl < maxE; lvl += CONTOUR_INTERVAL) {
    const major = Math.round((lvl - sea) / CONTOUR_INTERVAL) % 5 === 0;
    ctx.globalAlpha = major ? 0.55 : 0.3;
    ctx.beginPath();
    marchingSquares(half.data, half.w, half.h, lvl, cf, (a, b, c2, d) => {
      ctx.moveTo(a, b);
      ctx.lineTo(c2, d);
    });
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Layer 5: rivers along the simulation's flow graph.
  await stage('Tracing rivers');
  drawRivers(ctx, state, W, H, S);

  // Layer 6: coastline at full resolution.
  await stage('Inking coastline');
  ctx.beginPath();
  marchingSquares(E, W, H, sea, 1, (a, b, c2, d) => {
    ctx.moveTo(a, b);
    ctx.lineTo(c2, d);
  });
  ctx.strokeStyle = '#2a1a0a';
  ctx.lineWidth = 1.5 * S;
  ctx.stroke();

  // Layer 7: hachures.
  await stage('Hachuring mountains');
  drawHachures(ctx, r, state.seed, S);

  // Layer 8: parchment.
  await stage('Ageing parchment');
  drawParchment(ctx, W, H, state.seed, S);
  drawFrame(ctx, W, H, opts.title ?? `Planet ${state.seed}`, S);
  await stage('Done');
  return canvas;
}

function drawRivers(ctx: CanvasRenderingContext2D, state: WorldState, W: number, H: number, S: number): void {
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
  const proj = (i: number) => projectXYZ(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], W, H);
  const drawn = new Uint8Array(n);
  ctx.strokeStyle = '#2a5080';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let s = 0; s < n; s++) {
    if (!river[s] || hasUpstream[s]) continue;
    // Walk downstream from a source.
    const pts: [number, number][] = [];
    const acc: number[] = [];
    let c = s;
    for (let guard = 0; guard < n; guard++) {
      pts.push(proj(c));
      acc.push(state.flowAccumulation[c]);
      const d = state.flowDir[c];
      if (d < 0) break;
      if (state.elevation[d] < state.seaLevel) {
        // End at the coast: halfway to the ocean cell.
        const [ax, ay] = proj(c);
        const [bx, by] = proj(d);
        if (Math.abs(bx - ax) < W / 2) pts.push([(ax + bx) / 2, (ay + by) / 2]);
        acc.push(state.flowAccumulation[c]);
        break;
      }
      if (drawn[c]) break;
      drawn[c] = 1;
      c = d;
    }
    if (pts.length < 2) continue;
    // Quadratic smoothing through segment midpoints; width grows downstream.
    for (let k = 0; k < pts.length - 1; k++) {
      const [x0, y0] = k === 0 ? pts[0] : [(pts[k - 1][0] + pts[k][0]) / 2, (pts[k - 1][1] + pts[k][1]) / 2];
      const [cx, cy] = pts[k];
      const [x1, y1] = k === pts.length - 2 ? pts[k + 1] : [(pts[k][0] + pts[k + 1][0]) / 2, (pts[k][1] + pts[k + 1][1]) / 2];
      if (Math.abs(x1 - x0) > W / 2 || Math.abs(cx - x0) > W / 2) continue; // antimeridian
      ctx.lineWidth = S * Math.min(3, Math.max(0.9, Math.log(acc[k]) * 0.3));
      ctx.beginPath();
      if (k === 0) {
        ctx.moveTo(x0, y0);
        ctx.lineTo((x0 + x1) / 2, (y0 + y1) / 2);
        ctx.lineTo(x1, y1);
      } else {
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(cx, cy, x1, y1);
      }
      ctx.stroke();
    }
  }
}

function drawHachures(ctx: CanvasRenderingContext2D, r: MapRaster, seed: number, S: number): void {
  const { width: W, height: H, elevation: E, seaLevel: sea } = r;
  const rng = mulberry32(deriveSeed(seed, 91));
  const minSlope = (HACHURE_MIN_SLOPE_DEG * Math.PI) / 180;
  const step = Math.max(1, Math.round(4 * S));
  ctx.strokeStyle = '#3a2a1a';
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let y = step; y < H - step; y += step) {
    for (let x = 0; x < W; x += step) {
      const sx = Math.min(W - 1, Math.floor(x + rng() * step));
      const sy = Math.min(H - 1, Math.floor(y + rng() * step));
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
      // Downslope in image coordinates (x east, y south) is -(gx, gy).
      const dx = -gx / g;
      const dy = -gy / g;
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + dx * len, sy + dy * len);
    }
  }
  ctx.lineWidth = 0.9 * S;
  ctx.globalAlpha = 0.8;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawParchment(ctx: CanvasRenderingContext2D, W: number, H: number, seed: number, S: number): void {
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
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.25;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(tex, 0, 0, W, H);
  // Darkened edges.
  ctx.globalAlpha = 1;
  const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.62);
  vg.addColorStop(0, 'rgba(255,255,255,0)');
  vg.addColorStop(1, 'rgba(120,85,45,0.45)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

function drawFrame(ctx: CanvasRenderingContext2D, W: number, H: number, title: string, S: number): void {
  ctx.save();
  // Faint graticule every 30°.
  ctx.strokeStyle = 'rgba(60, 40, 20, 0.18)';
  ctx.lineWidth = 0.6 * S;
  ctx.setLineDash([4 * S, 6 * S]);
  ctx.beginPath();
  for (let lon = 30; lon < 360; lon += 30) {
    const x = (lon / 360) * W;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = ((90 - lat) / 180) * H;
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  // Double border.
  ctx.strokeStyle = '#2a1a0a';
  ctx.lineWidth = 6 * S;
  ctx.strokeRect(3 * S, 3 * S, W - 6 * S, H - 6 * S);
  ctx.lineWidth = 1.2 * S;
  ctx.strokeRect(12 * S, 12 * S, W - 24 * S, H - 24 * S);
  // Title cartouche.
  const fontSize = Math.round(H * 0.034);
  ctx.font = `italic ${fontSize}px "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif`;
  const tw = ctx.measureText(title).width;
  const bw = tw + fontSize * 2;
  const bh = fontSize * 1.9;
  const bx = 34 * S;
  const by = H - bh - 34 * S;
  ctx.fillStyle = 'rgba(244, 228, 190, 0.92)';
  ctx.strokeStyle = '#2a1a0a';
  ctx.lineWidth = 1.5 * S;
  ctx.fillRect(bx, by, bw, bh);
  ctx.strokeRect(bx, by, bw, bh);
  ctx.strokeRect(bx + 4 * S, by + 4 * S, bw - 8 * S, bh - 8 * S);
  ctx.fillStyle = '#2a1a0a';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, bx + fontSize, by + bh / 2 + S);
  ctx.restore();
}
