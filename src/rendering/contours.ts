// Marching squares over a scalar raster. Wraps horizontally when the projection's
// left and right edges are the same meridian; NaN samples (off the map) are skipped.

export type SegmentSink = (x1: number, y1: number, x2: number, y2: number) => void;

// Edge pairs per case. Edges: 0 top (a-b), 1 right (b-c), 2 bottom (d-c), 3 left (a-d).
const CASES: number[][] = [
  [], [3, 0], [0, 1], [3, 1], [1, 2], [3, 0, 1, 2], [0, 2], [3, 2],
  [2, 3], [0, 2], [0, 1, 2, 3], [1, 2], [1, 3], [0, 1], [3, 0], [],
];

/**
 * Emit iso-line segments at `level`. Samples sit at pixel centers; output
 * coordinates are multiplied by `scale` (for downsampled grids).
 * `mask(x, y)` may reject cells (e.g. skip underwater contours).
 * `wrap` joins the last column to the first (cylindrical projections).
 */
export function marchingSquares(
  v: Float32Array,
  w: number,
  h: number,
  level: number,
  scale: number,
  emit: SegmentSink,
  mask?: (x: number, y: number) => boolean,
  wrap = true,
): void {
  const ex = new Float64Array(4);
  const ey = new Float64Array(4);
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0, xe = wrap ? w : w - 1; x < xe; x++) {
      const x1 = x + 1 === w ? 0 : x + 1;
      const a = v[y * w + x];
      const b = v[y * w + x1];
      const c = v[(y + 1) * w + x1];
      const d = v[(y + 1) * w + x];
      if (a !== a || b !== b || c !== c || d !== d) continue; // off the map
      const idx = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) | (c >= level ? 4 : 0) | (d >= level ? 8 : 0);
      if (idx === 0 || idx === 15) continue;
      if (mask && !mask(x, y)) continue;
      const t0 = (level - a) / (b - a);
      const t1 = (level - b) / (c - b);
      const t2 = (level - d) / (c - d);
      const t3 = (level - a) / (d - a);
      ex[0] = x + t0; ey[0] = y;
      ex[1] = x + 1; ey[1] = y + t1;
      ex[2] = x + t2; ey[2] = y + 1;
      ex[3] = x; ey[3] = y + t3;
      const segs = CASES[idx];
      for (let s = 0; s < segs.length; s += 2) {
        const p = segs[s];
        const q = segs[s + 1];
        emit((ex[p] + 0.5) * scale, (ey[p] + 0.5) * scale, (ex[q] + 0.5) * scale, (ey[q] + 0.5) * scale);
      }
    }
  }
}

/** Box-downsample a raster by an integer factor. */
export function downsample(v: Float32Array, w: number, h: number, f: number): { data: Float32Array; w: number; h: number } {
  const dw = Math.floor(w / f);
  const dh = Math.floor(h / f);
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let s = 0;
      for (let yy = 0; yy < f; yy++) for (let xx = 0; xx < f; xx++) s += v[(y * f + yy) * w + x * f + xx];
      out[y * dw + x] = s / (f * f);
    }
  }
  return { data: out, w: dw, h: dh };
}
