// Tectonic engine: rigid plates rotating about Euler poles on a fixed icosphere.
//
// Motion model: each plate accumulates rotation angle; once it reaches ~one cell
// spacing the plate takes a discrete step. Every cell then "pulls" crust from the
// back-rotated position of each nearby plate:
//   - one claim  -> crust moves in
//   - no claim   -> divergent gap: fresh oceanic crust at ridge depth
//   - 2+ claims  -> collision: the more buoyant crust wins, the other subducts
// Boundaries are then classified every tick from relative plate velocity.

import { nearestCell, gridScale } from './icosphere.ts';
import { mulberry32, deriveSeed, randomUnitVector } from './random.ts';
import { BoundaryType, RockType } from './types.ts';
import type { WorldState } from './world.ts';

export type Vec3 = [number, number, number];

export type PlateTier = 'major' | 'minor' | 'micro';

export class Plate {
  id: number;
  /** Euler-pole vector: unit rotation axis × angular speed (radians per tectonic time unit). */
  velocity: Vec3;
  cells: Set<number>;
  age: number;
  type: 'continental' | 'oceanic';
  /** Rotation gathered toward the next shared step (radians; may be slightly negative). */
  pendingAngle: number;
  /** Total rotation since the catastrophe (row-major 3x3): plate frame -> world. */
  frame: Float64Array = Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
  /** Fold waves fixed in the plate frame, 5 numbers each: direction xyz, phase, amplitude. */
  folds: Float64Array | null = null;

  /** Size class: the slider's major plates, 2× as many minor ones, 4× as many micro ones. */
  tier: PlateTier;

  constructor(id: number, velocity: Vec3, type: 'continental' | 'oceanic', tier: PlateTier = 'major') {
    this.id = id;
    this.tier = tier;
    this.velocity = velocity;
    this.cells = new Set();
    this.age = 0;
    this.type = type;
    this.pendingAngle = 0;
  }

  get angularSpeed(): number {
    return Math.hypot(this.velocity[0], this.velocity[1], this.velocity[2]);
  }
}

export interface BoundaryMap {
  type: Uint8Array; // BoundaryType
  /** Plate id across the boundary, or -1. */
  other: Int32Array;
  /**
   * Approach rate in reference-grid cell spacings (~220 km, see gridScale) per tick, so
   * rates keyed to it mean the same on any grid (positive = converging, negative = separating).
   */
  convergence: Float32Array;
  /** 1 if this cell is the overriding side of an ocean–continent / ocean–ocean convergence. */
  overriding: Uint8Array;
  /** 1 if this cell's crust is being subducted. */
  subducting: Uint8Array;
  /** 1 if continent–continent collision. */
  collision: Uint8Array;
  /** 1 if the cell was created as fresh crust this tick. */
  newCrust: Uint8Array;
  /** Sliding share of the boundary motion (0..1) where plates scrape past each other, else 0. */
  friction: Float32Array;
}

// Tunables (metres, per cell of convergence unless noted).
export const STEP_FRACTION = 0.9; // discrete step size, in grid spacings
export const RIDGE_DEPTH = -2000;
export const ABYSSAL_DEPTH = -4500;
export const OCEAN_COOLING_RATE = 0.012; // fraction toward ABYSSAL_DEPTH per tick (elapsed time, not plate speed)
export const TRENCH_DEPTH = -9500;
/** Convergence (cell spacings per tectonic time unit) at which a trench reaches TRENCH_DEPTH. */
export const TRENCH_FULL_RATE = 0.08;
/** Share of the way to trench depth a subducting boundary cell sinks per tick. */
export const TRENCH_DEEPENING = 0.5;
export const OROGENY_RATE = 450;
export const MAX_OROGENIC_HEIGHT = 8000;
export const RIFT_RATE = 150;
export const ARC_RATE = 0.15; // ocean–ocean arc uplift, as a fraction of OROGENY_RATE
export const ARC_CREST = -1000; // tectonic uplift alone keeps island arcs submarine
/** Foreland basins: cells beyond a range that sag, and sag per metre of range uplift. */
export const FLEX_REACH = 3;
export const FLEX_RATIO = 0.25;
/** Fold growth (m per tick) per unit of plate compression (see buckle). */
export const BUCKLE_RATE = 30;
/** Fold wavelengths, in grid spacings (~220 km each). */
const FOLD_MIN_CELLS = 4;
const FOLD_MAX_CELLS = 9;
const FOLD_WAVES = 4;

/** Cells inland over which continental uplift spreads, and the share kept per cell. */
export const OROGEN_WIDTH = 2;
export const OROGEN_SPREAD = 0.6;
export const COLLISION_THICKENING = 0.3; // fraction of the consumed continent's height added
export const FRICTION_START = 0.001;
export const FRICTION_END = 0.02;
export const FRICTION_RAMP_YEARS = 400;
const CONVERGENT_DOT = -0.2;
const DIVERGENT_DOT = 0.2;
/** Boundaries whose approach is under this share of the relative motion scrape (feel friction). */
export const FRICTION_DOT = 0.5;
/**
 * Scraping friction. Plate mass is its area with continental cells counted
 * CONTINENTAL_MASS times (thicker lithosphere); at a scraping boundary each plate is
 * moved by the other in proportion to the other's share of their combined mass, so
 * the heavier plate affects the lighter one more.
 *  - Drag: crust within DRAG_REACH cells of the fault is carried along by the other
 *    plate, up to DRAG_COUPLING of its motion at the fault, fading by DRAG_FALLOFF
 *    per cell (shear zone: features crossing the fault bend).
 *  - Slivers: on a plate step, a scraping cell of the lighter plate is torn off and
 *    carried away by the heavier one with chance SLIVER_RATE × sliding share × mass
 *    contrast (terrane transfer), which keeps the fault from planing itself straight.
 *  - Momentum: the two plates' Euler vectors pull together by MOMENTUM_COUPLING per
 *    scraping cell per tectonic time unit, conserving mass-weighted rotation.
 */
export const CONTINENTAL_MASS = 2;
export const DRAG_COUPLING = 0.7;
export const DRAG_REACH = 3;
export const DRAG_FALLOFF = 0.6;
export const SLIVER_RATE = 0.015;
export const MOMENTUM_COUPLING = 1e-4;

export function createBoundaryMap(n: number): BoundaryMap {
  return {
    type: new Uint8Array(n),
    other: new Int32Array(n).fill(-1),
    convergence: new Float32Array(n),
    overriding: new Uint8Array(n),
    subducting: new Uint8Array(n),
    collision: new Uint8Array(n),
    newCrust: new Uint8Array(n),
    friction: new Float32Array(n),
  };
}

/** Rebuild each plate's cell set from state.plateId. */
export function syncPlateCells(state: WorldState, plates: Plate[]): void {
  for (const p of plates) p.cells.clear();
  for (let i = 0; i < state.grid.cellCount; i++) plates[state.plateId[i]]?.cells.add(i);
}

function multiply3(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  }
  return out;
}

/** Rotation matrix (row-major 3x3) for angle `a` about unit axis k. */
function rotationMatrix(k: Vec3, a: number): Float64Array {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const t = 1 - c;
  const [x, y, z] = k;
  return Float64Array.of(
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  );
}

function isBuoyant(rock: number): boolean {
  return rock !== RockType.Oceanic;
}

/** Advance tectonics by one tick. `dt` is tectonic time (0 = frozen plates). */
export function stepTectonics(state: WorldState, plates: Plate[], dt: number): BoundaryMap {
  const grid = state.grid;
  const n = grid.cellCount;
  let bmap = createBoundaryMap(n);

  // 1. Velocity damping: friction rises as the planet ages.
  const ramp = Math.min(1, state.simulationYear / FRICTION_RAMP_YEARS);
  const friction = FRICTION_START + (FRICTION_END - FRICTION_START) * ramp;
  const damp = Math.max(0, 1 - friction * dt);
  for (const p of plates) {
    p.velocity[0] *= damp;
    p.velocity[1] *= damp;
    p.velocity[2] *= damp;
    p.age += dt;
  }

  const rank = overridingRank(state, plates.length);
  const mass = plateMasses(state, plates.length);
  let moved = false;

  // 2. Discrete plate steps on one shared clock. All plates step together, on the
  //    tick the fastest plate has gathered a full step; a slower plate joins a step
  //    once it has gathered at least half of one and carries the rest (positive or
  //    negative) to the next, so its average speed is exact. (Separate clocks let
  //    one plate jump while its neighbor waited, opening and closing false gaps.)
  if (dt > 0) {
    const stepAngle = grid.spacing * STEP_FRACTION;
    const inverse: (Float64Array | null)[] = new Array(plates.length).fill(null);
    let anyMove = false;
    let due = false;
    for (const p of plates) {
      if (p.angularSpeed <= 0) continue;
      p.pendingAngle = Math.min(p.pendingAngle + p.angularSpeed * dt, stepAngle * 2);
      if (p.pendingAngle >= stepAngle) due = true;
    }
    for (const p of due ? plates : []) {
      const w = p.angularSpeed;
      if (w <= 0 || p.pendingAngle < stepAngle / 2) continue;
      p.pendingAngle -= stepAngle;
      const axis: Vec3 = [p.velocity[0] / w, p.velocity[1] / w, p.velocity[2] / w];
      inverse[p.id] = rotationMatrix(axis, -stepAngle);
      p.frame = multiply3(rotationMatrix(axis, stepAngle), p.frame);
      anyMove = true;
    }
    if (anyMove) {
      advect(state, inverse, rank, plates, bmap, dragField(state, plates, mass));
      syncPlateCells(state, plates);
      moved = true;
    }
  }

  // 3. Boundary classification from relative velocity.
  classifyBoundaries(state, plates, rank, dt, bmap);
  if (moved && tearSlivers(state, mass, bmap)) {
    // Slivers changed hands: classify the new boundary instead.
    // (newCrust comes from the step itself, so it carries over.)
    syncPlateCells(state, plates);
    const newCrust = bmap.newCrust;
    bmap = createBoundaryMap(n);
    bmap.newCrust.set(newCrust);
    classifyBoundaries(state, plates, rank, dt, bmap);
  }
  if (dt > 0) exchangeMomentum(state, plates, mass, bmap, dt);

  // 4. Boundary processes.
  const elev = state.elevation;
  const rock = state.rockType;
  // Orogenic belts are broad: continental uplift at a convergent boundary also
  // raises the overriding plate's crust up to OROGEN_WIDTH cells inland (fading),
  // so ranges are wide enough to stand high instead of one-cell ridges that slope
  // collapse flattens.
  const uplift = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = bmap.type[i];
    if (t === BoundaryType.Convergent) {
      const conv = bmap.convergence[i];
      if (bmap.subducting[i]) {
        // A trench belongs to the boundary, not to the crust passing through it: each
        // plate step consumes the old trench cell, so deepening it bit by bit never
        // got below abyssal depth. Pull the current boundary cell toward a depth set
        // by the convergence rate instead.
        if (dt > 0) {
          const rate = conv / dt; // cell spacings per tectonic time unit
          const f = Math.min(1, rate / TRENCH_FULL_RATE);
          const target = ABYSSAL_DEPTH + (TRENCH_DEPTH - ABYSSAL_DEPTH) * (0.6 + 0.4 * f);
          if (elev[i] > target) elev[i] += (target - elev[i]) * TRENCH_DEEPENING;
        }
      } else if (bmap.collision[i]) {
        uplift[i] = Math.max(uplift[i], 1.3 * OROGENY_RATE * conv);
      } else if (bmap.overriding[i]) {
        if (isBuoyant(rock[i])) {
          uplift[i] = Math.max(uplift[i], OROGENY_RATE * conv);
        } else if (elev[i] < ARC_CREST) {
          // Ocean–ocean: a submarine arc ridge. Islands come from volcanism, not
          // here (a continuous arc drew every boundary as a straight shallow line).
          elev[i] = Math.min(ARC_CREST, elev[i] + ARC_RATE * OROGENY_RATE * conv);
        }
      }
    } else if (t === BoundaryType.Divergent && isBuoyant(rock[i])) {
      // Continental rifting: the crust thins and sags into a rift valley.
      elev[i] = Math.max(-600, elev[i] + RIFT_RATE * bmap.convergence[i]);
    }
  }

  // Spread uplift inland over the same plate's buoyant crust, then apply it.
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  // Widths and falloffs below are in reference-grid cells; gridScale converts them.
  const res = gridScale(grid);
  const spread = OROGEN_SPREAD ** (1 / res);
  for (let pass = 0; pass < Math.round(OROGEN_WIDTH * res); pass++) {
    const next = uplift.slice();
    for (let i = 0; i < n; i++) {
      if (!isBuoyant(rock[i]) || bmap.subducting[i]) continue;
      for (let k = off[i], e = off[i + 1]; k < e; k++) {
        const j = list[k];
        if (state.plateId[j] === state.plateId[i]) next[i] = Math.max(next[i], uplift[j] * spread);
      }
    }
    uplift.set(next);
  }
  // Flexure: a range's weight bends the crust just beyond it down into a foreland
  // basin (on either plate), where rivers gather and lakes and inland seas form.
  let reach = uplift.slice();
  const flexFalloff = 0.7 ** (1 / res);
  for (let pass = 0; pass < Math.round(FLEX_REACH * res); pass++) {
    const next = reach.slice();
    for (let i = 0; i < n; i++) {
      for (let k = off[i], e = off[i + 1]; k < e; k++) next[i] = Math.max(next[i], reach[list[k]] * flexFalloff);
    }
    reach = next;
  }
  for (let i = 0; i < n; i++) {
    if (uplift[i] > 0) elev[i] += uplift[i] * Math.max(0, 1 - elev[i] / MAX_OROGENIC_HEIGHT);
    else if (reach[i] > 0 && isBuoyant(rock[i])) elev[i] -= FLEX_RATIO * reach[i];
  }

  buckle(state, plates, bmap);

  // 5. Oceanic crust cools, densifies and sinks toward abyssal depth everywhere
  //    except where it was just created or is being consumed. (Exempting every
  //    boundary cell froze transform and stalled boundaries at ridge depth, leaving
  //    shallow straight lines across the oceans.) Cooling depends on elapsed time,
  //    so it runs every tick regardless of dt.
  for (let i = 0; i < n; i++) {
    if (bmap.newCrust[i] || bmap.subducting[i]) continue;
    // Volcanic edifices (seamounts, islands) ride on the cooling floor: the floor
    // under them deepens, their own height above it stays.
    const floor = ABYSSAL_DEPTH + state.edifice[i];
    if (rock[i] === RockType.Oceanic && elev[i] < 0 && elev[i] > floor) {
      elev[i] += (floor - elev[i]) * OCEAN_COOLING_RATE;
    }
  }
  return bmap;
}

/**
 * Overriding rank per plate, fixed for the tick: the more continental plate
 * overrides, ties broken by id. Every contest between two plates (who keeps a
 * cell, who subducts) uses it, so a boundary behaves as one coherent line.
 */
function overridingRank(state: WorldState, nPlates: number): Float64Array {
  const n = state.grid.cellCount;
  const cont = new Float64Array(nPlates);
  const size = new Float64Array(nPlates);
  for (let i = 0; i < n; i++) {
    const p = state.plateId[i];
    size[p]++;
    if (isBuoyant(state.rockType[i])) cont[p]++;
  }
  const rank = new Float64Array(nPlates);
  for (let p = 0; p < nPlates; p++) rank[p] = (size[p] > 0 ? cont[p] / size[p] : 0) + p * 1e-6;
  return rank;
}

/**
 * For a cell no plate claimed this step: -1 if, by their velocities (not their
 * discrete steps), the plates meeting there are pulling apart (a real rift).
 * Otherwise the neighbour cell to fill it from: one on the plate closing in the
 * fastest, whose own crust replaces the copy when it next steps (no collision),
 * or the cell itself if no other plate touches it.
 */
function gapFiller(state: WorldState, plates: Plate[], i: number): number {
  const grid = state.grid;
  const pos = grid.positions;
  const plate = state.plateId;
  const p = plate[i];
  const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
  const wp = plates[p].velocity;
  const vpx = wp[1] * z - wp[2] * y, vpy = wp[2] * x - wp[0] * z, vpz = wp[0] * y - wp[1] * x;
  let fill = i;
  let fillAlong = Infinity;
  for (let k = grid.nbrOffsets[i], e = grid.nbrOffsets[i + 1]; k < e; k++) {
    const j = grid.nbrList[k];
    const q = plate[j];
    if (q === p) continue;
    const wq = plates[q].velocity;
    const rx = wq[1] * z - wq[2] * y - vpx, ry = wq[2] * x - wq[0] * z - vpy, rz = wq[0] * y - wq[1] * x - vpz;
    let dx = pos[j * 3] - x, dy = pos[j * 3 + 1] - y, dz = pos[j * 3 + 2] - z;
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
    const along = rx * dx + ry * dy + rz * dz; // > 0: q recedes from this cell
    const rl = Math.hypot(rx, ry, rz);
    if (rl > 1e-12 && along / rl > DIVERGENT_DOT) return -1;
    if (along < fillAlong) { fillAlong = along; fill = j; }
  }
  return fill;
}

/** Plate masses: cells, continental ones counted CONTINENTAL_MASS times. */
function plateMasses(state: WorldState, nPlates: number): Float64Array {
  const mass = new Float64Array(nPlates);
  for (let i = 0; i < state.grid.cellCount; i++) {
    mass[state.plateId[i]] += isBuoyant(state.rockType[i]) ? CONTINENTAL_MASS : 1;
  }
  return mass;
}

/** Share of the pair's mass that belongs to `other`: how strongly it moves `self`. */
function pull(mass: Float64Array, self: number, other: number): number {
  const total = mass[self] + mass[other];
  return total > 0 ? mass[other] / total : 0.5;
}

interface DragField {
  /** Fraction of the partner plate's motion this cell's crust follows (0 = rigid). */
  weight: Float32Array;
  /** The plate across the scraping boundary that drags this cell, or -1. */
  partner: Int32Array;
  /**
   * Per plate pair (self × P + partner), this step's threshold: a cell whose weight
   * exceeds it follows the partner for the whole step, otherwise it stays rigid.
   * A grid only moves crust by whole cells (a fractional pull rounds back to the
   * cell itself and locked the fault), so drag is applied in whole steps, as often
   * as the weight says. One threshold per pair keeps the shear zone coherent: the
   * cells nearest the fault slip most often, those further in less.
   */
  threshold: Float64Array;
}

/**
 * Shear zones along scraping boundaries, from the current (pre-step) geometry: a
 * cell on the fault follows DRAG_COUPLING × sliding share × the other plate's mass
 * share of the other plate's motion, fading by DRAG_FALLOFF per cell inland.
 */
function dragField(state: WorldState, plates: Plate[], mass: Float64Array): DragField {
  const grid = state.grid;
  const n = grid.cellCount;
  const plate = state.plateId;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  let weight = new Float32Array(n);
  let partner = new Int32Array(n).fill(-1);
  const f: Frame = new Float64Array(5);
  for (let i = 0; i < n; i++) {
    if (!boundaryFrame(state, plates, i, f) || f[2] <= 1e-12) continue;
    const share = slidingShare(f[3]);
    if (share <= 0) continue;
    weight[i] = DRAG_COUPLING * share * pull(mass, plate[i], f[0]);
    partner[i] = f[0];
  }
  const res = gridScale(grid);
  const falloff = DRAG_FALLOFF ** (1 / res);
  for (let pass = 0; pass < Math.round(DRAG_REACH * res); pass++) {
    const nw = weight.slice();
    const np = partner.slice();
    for (let i = 0; i < n; i++) {
      for (let k = off[i], e = off[i + 1]; k < e; k++) {
        const j = list[k];
        if (plate[j] !== plate[i] || partner[j] < 0) continue;
        const w = weight[j] * falloff;
        if (w > nw[i]) { nw[i] = w; np[i] = partner[j]; }
      }
    }
    weight = nw;
    partner = np;
  }
  const P = plates.length;
  const threshold = new Float64Array(P * P);
  const rng = mulberry32(deriveSeed(deriveSeed(state.seed, 7300), state.simulationYear));
  for (let k = 0; k < threshold.length; k++) threshold[k] = rng();
  return { weight, partner, threshold };
}

/**
 * Terrane transfer: the heavier plate tears scraping cells off the lighter one and
 * carries them away (crust and all). Seeded per tick. Returns the number torn off.
 */
function tearSlivers(state: WorldState, mass: Float64Array, bmap: BoundaryMap): number {
  const plate = state.plateId;
  const rng = mulberry32(deriveSeed(deriveSeed(state.seed, 7100), state.simulationYear));
  const torn: number[] = [];
  for (let i = 0; i < state.grid.cellCount; i++) {
    const share = bmap.friction[i];
    if (share <= 0) continue;
    const p = plate[i];
    const q = bmap.other[i];
    const contrast = pull(mass, p, q) - pull(mass, q, p); // > 0: q is heavier
    if (contrast <= 0) continue;
    if (rng() < SLIVER_RATE * share * contrast) torn.push(i, q);
  }
  for (let k = 0; k < torn.length; k += 2) plate[torn[k]] = torn[k + 1];
  return torn.length / 2;
}

/**
 * Friction between scraping plates pulls their motions together, conserving
 * mass-weighted rotation: the lighter plate's velocity changes more.
 */
function exchangeMomentum(state: WorldState, plates: Plate[], mass: Float64Array, bmap: BoundaryMap, dt: number): void {
  const P = plates.length;
  const plate = state.plateId;
  // Scraping contact per pair, counted from both sides (each side's cells half).
  const contact = new Float64Array(P * P);
  for (let i = 0; i < bmap.friction.length; i++) {
    const share = bmap.friction[i];
    if (share <= 0) continue;
    const p = plate[i];
    const q = bmap.other[i];
    contact[Math.min(p, q) * P + Math.max(p, q)] += 0.5 * share;
  }
  for (let p = 0; p < P; p++) {
    for (let q = p + 1; q < P; q++) {
      const c = contact[p * P + q];
      if (c <= 0) continue;
      // A finer grid has more cells per km of fault: count contact in reference cells.
      const k = Math.min(0.5, (MOMENTUM_COUPLING * c * dt) / gridScale(state.grid));
      const wp = plates[p].velocity;
      const wq = plates[q].velocity;
      const sp = k * pull(mass, p, q); // the lighter plate gets the larger share
      const sq = k * pull(mass, q, p);
      for (let a = 0; a < 3; a++) {
        const d = wq[a] - wp[a];
        wp[a] += sp * d;
        wq[a] -= sq * d;
      }
    }
  }
}

function advect(state: WorldState, inverse: (Float64Array | null)[], rank: Float64Array, plates: Plate[], bmap: BoundaryMap, drag: DragField): void {
  const grid = state.grid;
  const n = grid.cellCount;
  const pos = grid.positions;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const plate = state.plateId;
  const elev = state.elevation;
  const rock = state.rockType;
  const sed = state.sediment;
  const press = state.subsurfacePressure;
  const magma = state.magmaPressure;
  const frac = state.fracture;
  const swell = state.swell;
  const nSwell = new Float32Array(n);
  const edifice = state.edifice;
  const nEdifice = new Float32Array(n);

  const nPlate = new Float32Array(n);
  const nFrac = new Float32Array(n); // new crust is unbroken (0)
  const nElev = new Float32Array(n);
  const nRock = new Float32Array(n);
  const nSed = new Float32Array(n);
  const nPress = new Float32Array(n);
  const nMagma = new Float32Array(n);

  // On a finer grid a plate steps gridScale times as often, through gridScale times as
  // many cells per km of front, each 1/gridScale² the area: the crust consumed per km
  // per tick is the same, so per-cell thickening and accretion stay as they are. Magma
  // is a per-cell budget, though (eruptions have a fixed size), so its feed per event
  // shrinks by gridScale²: the eruptions per km of arc stay the same.
  const magmaPerEvent = 0.15 / gridScale(grid) ** 2;
  const candPlates = new Int32Array(8);
  const frame: Frame = new Float64Array(5);
  const claimP = new Int32Array(8);
  const claimJ = new Int32Array(8);

  for (let i = 0; i < n; i++) {
    // Plates that could reach this cell: its own and its neighbors'.
    let nc = 0;
    candPlates[nc++] = plate[i];
    for (let k = off[i], e = off[i + 1]; k < e; k++) {
      const q = plate[list[k]];
      let dup = false;
      for (let c = 0; c < nc; c++) if (candPlates[c] === q) { dup = true; break; }
      if (!dup) candPlates[nc++] = q;
    }
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    let claims = 0;
    for (let c = 0; c < nc; c++) {
      const p = candPlates[c];
      const R = inverse[p];
      let j: number;
      if (R) {
        const sx = R[0] * x + R[1] * y + R[2] * z;
        const sy = R[3] * x + R[4] * y + R[5] * z;
        const sz = R[6] * x + R[7] * y + R[8] * z;
        j = nearestCell(grid, sx, sy, sz, i);
      } else {
        j = i;
      }
      // Friction drag: in a shear zone the cell's own crust follows the plate
      // scraping past on this step (even if its own plate did not step), as often
      // as its drag weight says; rigid motion if that would pull from off the plate.
      const w = c === 0 ? drag.weight[i] : 0;
      if (w > 0 && w > drag.threshold[p * plates.length + drag.partner[i]]) {
        const Q = inverse[drag.partner[i]];
        const jd = Q
          ? nearestCell(grid, Q[0] * x + Q[1] * y + Q[2] * z, Q[3] * x + Q[4] * y + Q[5] * z, Q[6] * x + Q[7] * y + Q[8] * z, i)
          : i;
        if (plate[jd] === p) j = jd;
      }
      if (plate[j] === p) {
        claimP[claims] = p;
        claimJ[claims] = j;
        claims++;
      }
    }

    if (claims === 0) {
      const f = gapFiller(state, plates, i);
      if (f >= 0) {
        // A step-timing gap, not a rift: the plates are closing (or sliding) and the
        // slower one has merely not stepped yet. Fill it from the approaching plate,
        // whose own crust replaces the copy on its next step. (Opening ocean floor
        // here cut troughs, and then river valleys, through collision belts.)
        nPlate[i] = plate[f];
        nElev[i] = elev[f];
        nRock[i] = rock[f];
        nSed[i] = 0;
        nPress[i] = 0;
        nMagma[i] = magma[f];
        nFrac[i] = frac[f];
        nSwell[i] = swell[f];
        nEdifice[i] = edifice[f];
        continue;
      }
      // Divergent gap: the trailing plate grows fresh oceanic crust.
      nPlate[i] = plate[i];
      nElev[i] = RIDGE_DEPTH;
      nRock[i] = RockType.Oceanic;
      bmap.newCrust[i] = 1;
      continue;
    }

    // Winner: the overriding (higher-ranked) plate always keeps the cell. Letting
    // buoyant crust win regardless let a strip of continent on the subducting
    // plate plow straight through the other plate as a "finger".
    let w = 0;
    for (let c = 1; c < claims; c++) if (rank[claimP[c]] > rank[claimP[w]]) w = c;
    // Unless the plates are not converging here: then two claims are only step
    // timing (plates drifting the same way take turns to jump a whole cell). If the
    // winner holds the cell with ocean floor and the other plate brings continent,
    // that floor is the false gap the last step opened: the continent takes the cell
    // back. (Accreting the continent instead handed it over a cell at a time, which
    // the winner carried off as stripes of continent and fresh sea floor.)
    if (claims > 1 && !isBuoyant(rock[claimJ[w]]) && boundaryFrame(state, plates, i, frame) && frame[3] >= CONVERGENT_DOT) {
      for (let c = 0; c < claims; c++) {
        if (c !== w && claimP[c] === frame[0] && isBuoyant(rock[claimJ[c]])) { w = c; break; }
      }
    }
    const jw = claimJ[w];
    nPlate[i] = claimP[w];
    nElev[i] = elev[jw];
    nRock[i] = rock[jw];
    nSed[i] = sed[jw];
    nPress[i] = press[jw];
    nMagma[i] = magma[jw];
    nFrac[i] = frac[jw];
    nSwell[i] = swell[jw];
    nEdifice[i] = edifice[jw];

    for (let c = 0; c < claims; c++) {
      if (c === w) continue;
      const jl = claimJ[c];
      if (jl === jw) continue;
      if (isBuoyant(rock[jl]) && isBuoyant(nRock[i])) {
        // Continent–continent: the consumed crust thickens the winner.
        nElev[i] += COLLISION_THICKENING * Math.max(0, elev[jl]) + 60;
      } else if (isBuoyant(rock[jl])) {
        // Continental crust cannot subduct: it docks onto the overriding plate's
        // margin (terrane accretion) and the cell becomes continental.
        nRock[i] = rock[jl];
        nElev[i] = Math.max(elev[jl], nElev[i]) + 60;
        nFrac[i] = Math.max(nFrac[i], frac[jl]);
      } else {
        // Subduction feeds the overriding side's magma chamber.
        nMagma[i] += magmaPerEvent;
      }
      nSed[i] += sed[jl] * 0.5; // accretionary wedge
      nPress[i] += press[jl]; // stored water is carried, not destroyed
    }
  }

  // Nearest-neighbor resampling can duplicate or drop a source cell. Stored water
  // and sediment are conserved quantities, so renormalize their totals.
  conserve(press, nPress);
  conserve(sed, nSed);

  plate.set(nPlate);
  elev.set(nElev);
  rock.set(nRock);
  sed.set(nSed);
  press.set(nPress);
  magma.set(nMagma);
  frac.set(nFrac);
  swell.set(nSwell);
  edifice.set(nEdifice);
}

function conserve(before: Float32Array, after: Float32Array): void {
  let a = 0;
  let b = 0;
  for (let i = 0; i < before.length; i++) {
    a += before[i];
    b += after[i];
  }
  if (b > 0 && a > 0) {
    const k = a / b;
    for (let i = 0; i < after.length; i++) after[i] *= k;
  }
}

/** Scratch result of boundaryFrame: [q, along, relSpeed, norm, nearest q-side neighbour]. */
type Frame = Float64Array;

/**
 * How cell i meets the neighbouring plate it touches most: the boundary normal is
 * averaged over i and its same-plate neighbours (a single neighbour's direction
 * zig-zags along the hexagonal grid, so a sliding boundary used to alternate
 * convergent/divergent cell by cell). Writes q, the approach component `along`
 * (> 0: q recedes), the relative speed, their ratio and the q-side neighbour most
 * in line with the normal. Returns false if i is not on a boundary.
 */
function boundaryFrame(state: WorldState, plates: Plate[], i: number, out: Frame): boolean {
  const grid = state.grid;
  const pos = grid.positions;
  const off = grid.nbrOffsets;
  const list = grid.nbrList;
  const plate = state.plateId;
  const p = plate[i];
  // The other plate with the most neighbours of i (ties: the first seen).
  let q = -1;
  let qCount = 0;
  for (let k = off[i], e = off[i + 1]; k < e; k++) {
    const c = plate[list[k]];
    if (c === p || c === q) continue;
    let count = 0;
    for (let m = off[i]; m < e; m++) if (plate[list[m]] === c) count++;
    if (count > qCount) { q = c; qCount = count; }
  }
  if (q < 0) return false;
  const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
  // Normal: sum of steps from i and its same-plate neighbours into q.
  let nx = 0, ny = 0, nz = 0;
  const addSteps = (a: number) => {
    for (let k = off[a], e = off[a + 1]; k < e; k++) {
      const j = list[k];
      if (plate[j] !== q) continue;
      nx += pos[j * 3] - pos[a * 3];
      ny += pos[j * 3 + 1] - pos[a * 3 + 1];
      nz += pos[j * 3 + 2] - pos[a * 3 + 2];
    }
  };
  addSteps(i);
  for (let k = off[i], e = off[i + 1]; k < e; k++) if (plate[list[k]] === p) addSteps(list[k]);
  const radial = nx * x + ny * y + nz * z;
  nx -= radial * x; ny -= radial * y; nz -= radial * z;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl; ny /= nl; nz /= nl;
  const wp = plates[p].velocity;
  const wq = plates[q].velocity;
  // Relative surface velocity of q seen from p at this cell: (ωq − ωp) × x.
  const ax = wq[0] - wp[0], ay = wq[1] - wp[1], az = wq[2] - wp[2];
  const rx = ay * z - az * y, ry = az * x - ax * z, rz = ax * y - ay * x;
  const along = rx * nx + ry * ny + rz * nz;
  const rel = Math.hypot(rx, ry, rz);
  let bestJ = -1;
  let bestDot = -Infinity;
  for (let k = off[i], e = off[i + 1]; k < e; k++) {
    const j = list[k];
    if (plate[j] !== q) continue;
    const d = (pos[j * 3] - x) * nx + (pos[j * 3 + 1] - y) * ny + (pos[j * 3 + 2] - z) * nz;
    if (d > bestDot) { bestDot = d; bestJ = j; }
  }
  out[0] = q;
  out[1] = along;
  out[2] = rel;
  out[3] = rel > 1e-12 ? along / rel : 0;
  out[4] = bestJ;
  return true;
}

/** Share of the motion at a boundary that is sliding, as friction sees it (0 if mostly head-on). */
function slidingShare(norm: number): number {
  return Math.abs(norm) < FRICTION_DOT ? Math.sqrt(1 - norm * norm) : 0;
}

function classifyBoundaries(state: WorldState, plates: Plate[], rank: Float64Array, dt: number, bmap: BoundaryMap): void {
  const grid = state.grid;
  const n = grid.cellCount;
  const plate = state.plateId;
  const rock = state.rockType;
  const spacing = grid.spacing;
  const f: Frame = new Float64Array(5);

  for (let i = 0; i < n; i++) {
    const p = plate[i];
    if (!boundaryFrame(state, plates, i, f)) continue;
    const q = f[0];
    const bestJ = f[4];
    const norm = f[3];
    bmap.other[i] = q;
    bmap.convergence[i] = (-f[1] * dt) / (spacing * gridScale(grid));
    bmap.friction[i] = f[2] > 1e-12 ? slidingShare(norm) : 0;
    if (norm < CONVERGENT_DOT) {
      bmap.type[i] = BoundaryType.Convergent;
      const mine = isBuoyant(rock[i]);
      const theirs = isBuoyant(rock[bestJ]);
      if (mine && theirs) bmap.collision[i] = 1;
      else if (mine && !theirs) bmap.overriding[i] = 1;
      else if (!mine && theirs) bmap.subducting[i] = 1;
      else if (rank[p] > rank[q]) bmap.overriding[i] = 1;
      else bmap.subducting[i] = 1;
    } else if (norm > DIVERGENT_DOT) {
      bmap.type[i] = BoundaryType.Divergent;
    } else {
      bmap.type[i] = BoundaryType.Transform;
    }
  }
}

/**
 * Plates are not perfectly rigid: a plate squeezed at its convergent boundaries
 * buckles into gentle folds (basins and swells hundreds of km across) that trap
 * lakes and steer rivers. The fold pattern is fixed in the plate's own frame, so
 * it travels with the plate instead of smearing into streaks; it grows with the
 * plate's compression (convergence along its edges per sqrt(area)) and averages
 * to zero, so it moves rock around without adding any.
 */
export function buckle(state: WorldState, plates: Plate[], bmap: BoundaryMap): void {
  const grid = state.grid;
  const n = grid.cellCount;
  const pos = grid.positions;
  const plate = state.plateId;
  const P = plates.length;
  const squeeze = new Float64Array(P);
  const size = new Float64Array(P);
  for (let i = 0; i < n; i++) {
    size[plate[i]]++;
    if (bmap.type[i] === BoundaryType.Convergent && bmap.convergence[i] > 0) squeeze[plate[i]] += bmap.convergence[i];
  }
  for (const p of plates) {
    if (squeeze[p.id] <= 0) continue;
    if (!p.folds) {
      const rng = mulberry32(deriveSeed(state.seed, 900 + p.id));
      const f = new Float64Array(FOLD_WAVES * 5);
      for (let k = 0; k < FOLD_WAVES; k++) {
        const [dx, dy, dz] = randomUnitVector(rng);
        const cells = FOLD_MIN_CELLS + rng() * (FOLD_MAX_CELLS - FOLD_MIN_CELLS);
        const w = (2 * Math.PI) / (cells * grid.spacing * gridScale(grid));
        f.set([dx * w, dy * w, dz * w, rng() * 2 * Math.PI, 1 / FOLD_WAVES], k * 5);
      }
      p.folds = f;
    }
  }
  const elev = state.elevation;
  const rock = state.rockType;
  for (let i = 0; i < n; i++) {
    const p = plates[plate[i]];
    if (!p?.folds || !isBuoyant(rock[i])) continue;
    const amount = BUCKLE_RATE * (squeeze[p.id] / Math.sqrt(size[p.id]));
    // World position -> plate frame (frame is plate -> world, so apply its transpose).
    const F = p.frame;
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const lx = F[0] * x + F[3] * y + F[6] * z;
    const ly = F[1] * x + F[4] * y + F[7] * z;
    const lz = F[2] * x + F[5] * y + F[8] * z;
    const f = p.folds;
    let fold = 0;
    for (let k = 0; k < f.length; k += 5) fold += f[k + 4] * Math.sin(f[k] * lx + f[k + 1] * ly + f[k + 2] * lz + f[k + 3]);
    elev[i] += amount * fold;
  }
}
