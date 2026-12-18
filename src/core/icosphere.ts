// Icosphere grid. Cells are the vertices of a subdivided icosahedron; each
// vertex has 5 (the 12 originals) or 6 neighbors.
//
// Subdivision is deterministic and append-only: the vertices of level k are
// exactly the first N_k vertices of level k+1. `midParents` records the two
// endpoints each new vertex was created from, which lets callers upsample
// level-5 data to level 7 by repeated edge-midpoint averaging (equivalent to
// barycentric interpolation on the level-5 triangles).

export interface IcoGrid {
  level: number;
  cellCount: number;
  /** xyz per cell on the unit sphere (y is the polar axis). */
  positions: Float32Array;
  /** Per-cell neighbor lists (5 or 6 entries). */
  neighbors: Uint32Array[];
  /** CSR form of neighbors for hot loops: nbrList[nbrOffsets[i] .. nbrOffsets[i+1]). */
  nbrOffsets: Uint32Array;
  nbrList: Uint32Array;
  /** Triangle vertex indices, 3 per face. */
  faces: Uint32Array;
  /** For vertex v >= 12: parents at [2*(v-12)], [2*(v-12)+1]. */
  midParents: Uint32Array;
  /** Mean angular distance between neighboring cells, radians. */
  spacing: number;
}

const T = (1 + Math.sqrt(5)) / 2;

const BASE_VERTS: number[] = [
  -1, T, 0, 1, T, 0, -1, -T, 0, 1, -T, 0,
  0, -1, T, 0, 1, T, 0, -1, -T, 0, 1, -T,
  T, 0, -1, T, 0, 1, -T, 0, -1, -T, 0, 1,
];

const BASE_FACES: number[] = [
  0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
  1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
  3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
  4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
];

/** Subdivision level of the simulation grid (40,962 cells). */
export const SIM_GRID_LEVEL = 6;
/** Level the engines' tuning constants were calibrated on (10,242 cells, ~220 km spacing). */
export const REFERENCE_GRID_LEVEL = 5;

/**
 * Resolution of a grid relative to the calibration grid: 1 at level 5, 2 at level 6.
 * Constants tuned in cells or hops (lengths) scale by it, cell counts (areas) by its
 * square, so a finer grid keeps the same physical planet.
 */
export function gridScale(grid: IcoGrid): number {
  return 2 ** (grid.level - REFERENCE_GRID_LEVEL);
}

/** Number of cells at a subdivision level: 10 * 4^level + 2. */
export function cellCountForLevel(level: number): number {
  return 10 * 4 ** level + 2;
}

const cache = new Map<number, IcoGrid>();

export function subdivide(level: number): IcoGrid {
  const hit = cache.get(level);
  if (hit) return hit;
  const grid = build(level);
  cache.set(level, grid);
  return grid;
}

function build(level: number): IcoGrid {
  const total = cellCountForLevel(level);
  const pos = new Float64Array(total * 3);
  for (let i = 0; i < 12; i++) {
    const x = BASE_VERTS[i * 3];
    const y = BASE_VERTS[i * 3 + 1];
    const z = BASE_VERTS[i * 3 + 2];
    const l = Math.hypot(x, y, z);
    pos[i * 3] = x / l;
    pos[i * 3 + 1] = y / l;
    pos[i * 3 + 2] = z / l;
  }
  const midParents = new Uint32Array(Math.max(0, (total - 12) * 2));
  let vCount = 12;
  let faces = Uint32Array.from(BASE_FACES);

  for (let l = 0; l < level; l++) {
    const midCache = new Map<number, number>();
    const next = new Uint32Array(faces.length * 4);
    const mid = (a: number, b: number): number => {
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = lo * 2097152 + hi;
      const existing = midCache.get(key);
      if (existing !== undefined) return existing;
      const x = pos[lo * 3] + pos[hi * 3];
      const y = pos[lo * 3 + 1] + pos[hi * 3 + 1];
      const z = pos[lo * 3 + 2] + pos[hi * 3 + 2];
      const len = Math.hypot(x, y, z);
      const v = vCount++;
      pos[v * 3] = x / len;
      pos[v * 3 + 1] = y / len;
      pos[v * 3 + 2] = z / len;
      midParents[(v - 12) * 2] = lo;
      midParents[(v - 12) * 2 + 1] = hi;
      midCache.set(key, v);
      return v;
    };
    let o = 0;
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f];
      const b = faces[f + 1];
      const c = faces[f + 2];
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      next[o++] = a; next[o++] = ab; next[o++] = ca;
      next[o++] = b; next[o++] = bc; next[o++] = ab;
      next[o++] = c; next[o++] = ca; next[o++] = bc;
      next[o++] = ab; next[o++] = bc; next[o++] = ca;
    }
    faces = next;
  }

  // Neighbors from face adjacency.
  const adj: number[][] = new Array(total);
  for (let i = 0; i < total; i++) adj[i] = [];
  const link = (a: number, b: number) => {
    const la = adj[a];
    if (!la.includes(b)) la.push(b);
  };
  for (let f = 0; f < faces.length; f += 3) {
    const a = faces[f];
    const b = faces[f + 1];
    const c = faces[f + 2];
    link(a, b); link(b, a);
    link(b, c); link(c, b);
    link(c, a); link(a, c);
  }
  const neighbors: Uint32Array[] = new Array(total);
  const nbrOffsets = new Uint32Array(total + 1);
  let edgeCount = 0;
  for (let i = 0; i < total; i++) {
    neighbors[i] = Uint32Array.from(adj[i]);
    nbrOffsets[i] = edgeCount;
    edgeCount += adj[i].length;
  }
  nbrOffsets[total] = edgeCount;
  const nbrList = new Uint32Array(edgeCount);
  let angleSum = 0;
  for (let i = 0; i < total; i++) {
    nbrList.set(neighbors[i], nbrOffsets[i]);
    for (const j of adj[i]) {
      const d = pos[i * 3] * pos[j * 3] + pos[i * 3 + 1] * pos[j * 3 + 1] + pos[i * 3 + 2] * pos[j * 3 + 2];
      angleSum += Math.acos(Math.min(1, Math.max(-1, d)));
    }
  }

  return {
    level,
    cellCount: total,
    positions: Float32Array.from(pos),
    neighbors,
    nbrOffsets,
    nbrList,
    faces,
    midParents,
    spacing: angleSum / edgeCount,
  };
}

/**
 * Greedy walk to the cell nearest the unit vector (x, y, z), starting at `hint`.
 * Converges to the true nearest cell on the (near-Delaunay) icosphere.
 */
export function nearestCell(grid: IcoGrid, x: number, y: number, z: number, hint = 0): number {
  const p = grid.positions;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  let cur = hint;
  let best = p[cur * 3] * x + p[cur * 3 + 1] * y + p[cur * 3 + 2] * z;
  for (;;) {
    let next = -1;
    for (let k = off[cur], e = off[cur + 1]; k < e; k++) {
      const j = list[k];
      const d = p[j * 3] * x + p[j * 3 + 1] * y + p[j * 3 + 2] * z;
      if (d > best) {
        best = d;
        next = j;
      }
    }
    if (next < 0) return cur;
    cur = next;
  }
}

/** Latitude (radians) of a cell: asin(y). */
export function cellLatitude(grid: IcoGrid, i: number): number {
  return Math.asin(Math.max(-1, Math.min(1, grid.positions[i * 3 + 1])));
}

/** Longitude (radians, -PI..PI) of a cell: atan2(x, z). */
export function cellLongitude(grid: IcoGrid, i: number): number {
  return Math.atan2(grid.positions[i * 3], grid.positions[i * 3 + 2]);
}

/**
 * Collect cells within `hops` graph steps of `start` (inclusive) using BFS.
 * Writes indices into `out` and hop distance into `hopOut` (if given); returns count.
 */
export function cellsWithinHops(
  grid: IcoGrid,
  start: number,
  hops: number,
  out: number[],
  hopOut?: number[],
): number {
  out.length = 0;
  if (hopOut) hopOut.length = 0;
  out.push(start);
  hopOut?.push(0);
  const seen = new Set<number>([start]);
  let frontierStart = 0;
  for (let h = 1; h <= hops; h++) {
    const frontierEnd = out.length;
    for (let f = frontierStart; f < frontierEnd; f++) {
      const c = out[f];
      for (let k = grid.nbrOffsets[c], e = grid.nbrOffsets[c + 1]; k < e; k++) {
        const j = grid.nbrList[k];
        if (!seen.has(j)) {
          seen.add(j);
          out.push(j);
          hopOut?.push(h);
        }
      }
    }
    frontierStart = frontierEnd;
  }
  return out.length;
}

/** Angular distance (radians) between two cells. */
export function cellAngle(grid: IcoGrid, a: number, b: number): number {
  const p = grid.positions;
  const d = p[a * 3] * p[b * 3] + p[a * 3 + 1] * p[b * 3 + 1] + p[a * 3 + 2] * p[b * 3 + 2];
  return Math.acos(Math.min(1, Math.max(-1, d)));
}
