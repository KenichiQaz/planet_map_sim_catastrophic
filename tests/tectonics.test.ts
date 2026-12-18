import { test, assert } from './harness.ts';
import { generateWorld } from '../src/generation/index.ts';
import { triggerCatastrophe, stepFountains, stepCanopyCollapse, MINOR_SHARE, MICRO_SHARE } from '../src/generation/catastrophe.ts';
import { stepTectonics, OROGEN_WIDTH, buckle, createBoundaryMap, Plate, syncPlateCells, STEP_FRACTION, DRAG_REACH } from '../src/core/plates.ts';
import { subdivide, gridScale } from '../src/core/icosphere.ts';
import { createWorldState } from '../src/core/world.ts';
import { DEFAULT_PARAMS, RockType, BoundaryType } from '../src/core/types.ts';
import { totalSubsurface } from '../src/core/world.ts';

test('step4: catastrophe assigns plates, crack-driven velocities, depletes pressure', () => {
  const params = { ...DEFAULT_PARAMS, seed: 42 };
  const s = generateWorld(params);
  const water0 = s.totalWaterVolume;
  const p0 = totalSubsurface(s);
  const pressure0 = s.subsurfacePressure.slice();
  const plates = triggerCatastrophe(s, params);
  const tierCount = (t: string) => plates.filter((p) => p.tier === t).length;
  assert(tierCount('major') === params.plateCount, `major plates ${tierCount('major')}`);
  assert(tierCount('minor') === 2 * params.plateCount, `minor plates ${tierCount('minor')}`);
  assert(tierCount('micro') === 4 * params.plateCount, `micro plates ${tierCount('micro')}`);
  assert(plates.length === 7 * params.plateCount, `plate count ${plates.length}`);
  for (const p of plates) assert(p.cells.size > 0, `plate ${p.id} (${p.tier}) has no cells`);
  for (let i = 0; i < s.grid.cellCount; i++) {
    const id = s.plateId[i];
    assert(id >= 0 && id < plates.length && Number.isInteger(id), `cell ${i} plate ${id}`);
  }
  for (const p of plates) assert(p.angularSpeed > 0, `plate ${p.id} has zero velocity`);
  assert(plates.every((p) => p.cells.size > 0), 'empty plate');

  // The cracks open: pushed apart by their own fountains, plates on either side of
  // most of the crack length separate (some cracks close where pushes collide).
  const pos = s.grid.positions;
  let opening = 0, crack = 0, contOpen = 0, contCrack = 0, vented = 0, ventedOpen = 0;
  for (let i = 0; i < s.grid.cellCount; i++) {
    const p = s.plateId[i];
    const x = pos[i*3], y = pos[i*3+1], z = pos[i*3+2];
    for (const j of s.grid.neighbors[i]) {
      const q = s.plateId[j];
      if (q === p) continue;
      const a = plates[p].velocity, b = plates[q].velocity;
      // Velocity of q relative to p at x, along the direction from i to j.
      const rx = (b[1]-a[1])*z - (b[2]-a[2])*y, ry = (b[2]-a[2])*x - (b[0]-a[0])*z, rz = (b[0]-a[0])*y - (b[1]-a[1])*x;
      const opens = rx*(pos[j*3]-x) + ry*(pos[j*3+1]-y) + rz*(pos[j*3+2]-z) > 0;
      crack++;
      if (opens) opening++;
      vented += pressure0[i] + pressure0[j];
      if (opens) ventedOpen += pressure0[i] + pressure0[j];
      if (s.rockType[i] !== RockType.Oceanic && s.rockType[j] !== RockType.Oceanic) {
        contCrack++;
        if (opens) contOpen++;
      }
    }
  }
  console.log(`      cracks opening: ${((opening / crack) * 100).toFixed(0)}% overall, ${((contOpen / contCrack) * 100).toFixed(0)}% through the continent, ${((ventedOpen / vented) * 100).toFixed(0)}% weighted by vented water`);
  assert(ventedOpen / vented > 0.6, `only ${((ventedOpen / vented) * 100).toFixed(0)}% of the venting cracks open`);

  for (let t = 0; t < 50; t++) {
    stepCanopyCollapse(s, t);
    stepFountains(s);
  }
  const p1 = totalSubsurface(s);
  const depleted = 1 - p1 / p0;
  assert(depleted > 0.9, `only ${(depleted * 100).toFixed(1)}% subsurface pressure depleted`);
  assert(s.totalWaterVolume > water0, 'water volume did not increase');
  console.log(`      depleted ${(depleted * 100).toFixed(1)}%, water ${(water0 / s.grid.cellCount).toFixed(0)} → ${(s.totalWaterVolume / s.grid.cellCount).toFixed(0)} m/cell`);
});

test('step5: 200 ticks of tectonics move crust, build mountains, open ocean', () => {
  const params = { ...DEFAULT_PARAMS, seed: 42 };
  const s = generateWorld(params);
  const plates = triggerCatastrophe(s, params);
  const plate0 = s.plateId.slice();
  const cont0 = s.rockType.slice();
  let newOcean = 0;
  let last = null as ReturnType<typeof stepTectonics> | null;
  const everConvergent = new Uint8Array(s.grid.cellCount);
  for (let t = 0; t < 200; t++) {
    last = stepTectonics(s, plates, t < 110 ? 1 : 0.3);
    s.simulationYear += 1;
    for (let i = 0; i < s.grid.cellCount; i++) {
      if (last.newCrust[i]) newOcean++;
      if (last.type[i] === BoundaryType.Convergent) everConvergent[i] = 1;
    }
  }
  // Mountain belts reach OROGEN_WIDTH cells inland of the boundary.
  const inBelt = everConvergent.slice();
  for (let pass = 0; pass < OROGEN_WIDTH; pass++) {
    const prev = inBelt.slice();
    for (let i = 0; i < s.grid.cellCount; i++) if (prev[i]) for (const j of s.grid.neighbors[i]) inBelt[j] = 1;
  }
  let moved = 0, high = 0, highNearConv = 0, oceanicWasCont = 0;
  for (let i = 0; i < s.grid.cellCount; i++) {
    if (s.plateId[i] !== plate0[i]) moved++;
    if (s.elevation[i] > 2000) {
      high++;
      if (inBelt[i]) highNearConv++;
    }
    if (cont0[i] === RockType.Continental && s.rockType[i] === RockType.Oceanic) oceanicWasCont++;
  }
  console.log(`      moved ${moved}, new ocean crust ${newOcean}, >2000m ${high} (${highNearConv} at convergent zones), rifted ${oceanicWasCont}`);
  assert(moved > s.grid.cellCount * 0.1, `too little motion: ${moved}`);
  assert(newOcean > 100, `no ocean crust formed at divergent zones (${newOcean})`);
  assert(high > 20, `no mountains above 2000 m (${high})`);
  assert(highNearConv / high > 0.9, `high terrain away from convergent zones (${highNearConv}/${high})`);
});

test('plates step together on one shared clock, at their true average speeds', () => {
  const params = { ...DEFAULT_PARAMS, seed: 7 };
  const s = generateWorld(params);
  const plates = triggerCatastrophe(s, params);
  const fastest = plates.reduce((a, p) => (p.angularSpeed > a.angularSpeed ? p : a));
  const steps = new Array(plates.length).fill(0);
  const T = 120;
  const stepAngle = s.grid.spacing * 0.9;
  let stray = 0;
  for (let t = 0; t < T; t++) {
    const before = plates.map((p) => p.pendingAngle);
    stepTectonics(s, plates, 1);
    s.simulationYear++;
    const moved = plates.map((p, k) => p.pendingAngle < before[k]);
    moved.forEach((m, k) => { if (m) steps[k]++; });
    if (moved.some(Boolean)) {
      // A step fired: every plate that had gathered half a step went with it.
      plates.forEach((p, k) => { if (!moved[k] && p.angularSpeed > 0 && p.pendingAngle >= stepAngle / 2) stray++; });
    } else {
      // No step: nobody had gathered a full one.
      plates.forEach((p) => { if (p.pendingAngle >= stepAngle) stray++; });
    }
    plates.forEach((p) => { if (p.pendingAngle < -stepAngle / 2 - 1e-12) stray++; });
  }
  assert(stray === 0, `${stray} plate-ticks broke the shared clock`);
  console.log(`      steps per plate in ${T} ticks: ${steps.join(' ')}`);
  assert(steps[fastest.id] > 10, 'the fastest plate should move regularly');
});

test('more fractured plates move faster; fracture marks the crust along the cracks', () => {
  const params = { ...DEFAULT_PARAMS, seed: 42 };
  const s = generateWorld(params);
  const plates = triggerCatastrophe(s, params);
  // A plate's fracture intensity is the value on its cracks (cells away from them get
  // 0.4–1 of it; a cell mean would count the minor and micro plates' cracks inside it).
  const top = new Float64Array(plates.length);
  for (let i = 0; i < s.grid.cellCount; i++) top[s.plateId[i]] = Math.max(top[s.plateId[i]], s.fracture[i]);
  // Major plates: minor and micro ones mostly ride along with them (CARRIED_SHARE).
  const majors = plates.filter((p) => p.tier === 'major');
  const f = majors.map((p) => top[p.id]);
  const w = majors.map((p) => p.angularSpeed);
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const mf = mean(f), mw = mean(w);
  let cov = 0, vf = 0, vw = 0;
  for (let k = 0; k < majors.length; k++) { cov += (f[k] - mf) * (w[k] - mw); vf += (f[k] - mf) ** 2; vw += (w[k] - mw) ** 2; }
  const r = cov / Math.sqrt(vf * vw);
  console.log(`      correlation fracture ~ speed r = ${r.toFixed(2)}`);
  assert(r > 0.6, 'speed should follow fracture intensity');
  let max = 0;
  for (let i = 0; i < s.grid.cellCount; i++) max = Math.max(max, s.fracture[i]);
  assert(max > 0.9 && max <= 1, `fracture range (max ${max})`);
});

test('many cracks drive the motion: each plate is pushed by several cracks, not one', () => {
  for (const seed of [3, 42, 99]) {
    const params = { ...DEFAULT_PARAMS, seed };
    const s = generateWorld(params);
    let maxP = 0;
    for (let i = 0; i < s.grid.cellCount; i++) maxP = Math.max(maxP, s.subsurfacePressure[i]);
    const pressure = s.subsurfacePressure.slice(); // before the fountains drain it
    const plates = triggerCatastrophe(s, params);
    const g = s.grid;
    const P = plates.length;
    // Push each plate gets from the crack it shares with each other plate.
    const push = new Float64Array(P * P);
    for (let i = 0; i < g.cellCount; i++) {
      const p = s.plateId[i];
      for (const j of g.neighbors[i]) {
        const q = s.plateId[j];
        if (q !== p) push[p * P + q] += 0.5 + pressure[i] / maxP;
      }
    }
    // Reservoirs: how many separate pressure highs (local maxima well above the floor).
    let highs = 0;
    for (let i = 0; i < g.cellCount; i++) {
      if (pressure[i] < 0.5 * maxP) continue;
      if (g.neighbors[i].every((j) => pressure[j] <= pressure[i])) highs++;
    }
    // Major plates (minor and micro ones mostly ride along with them). Ringed by minor
    // and micro plates, a major plate has many cracks: count those giving >= 5% of its
    // push, and check that no single one dominates.
    let drivers = 0, largest = 0;
    const majors = plates.filter((p) => p.tier === 'major').map((p) => p.id);
    for (const p of majors) {
      let total = 0, big = 0;
      for (let q = 0; q < P; q++) total += push[p * P + q];
      for (let q = 0; q < P; q++) {
        if (total > 0 && push[p * P + q] >= 0.05 * total) drivers++;
        if (total > 0) big = Math.max(big, push[p * P + q] / total);
      }
      largest += big / majors.length;
    }
    console.log(`      seed ${seed}: ${highs} reservoir highs; ${(drivers / majors.length).toFixed(1)} cracks drive each major plate on average, the largest gives ${(100 * largest).toFixed(0)}% of its push`);
    assert(highs >= 2, `seed ${seed}: subsurface water should sit in several reservoirs`);
    assert(largest < 0.5, `seed ${seed}: one crack should not drive a plate on its own`);
    assert(drivers / majors.length >= 2, `seed ${seed}: plates should be driven by several cracks`);
    // And every plate actually moves.
    assert(plates.every((p) => p.angularSpeed > 0), 'every plate moves');
  }
});

test('squeezed plates buckle into folds that average out and travel with the plate', () => {
  const params = { ...DEFAULT_PARAMS, seed: 42 };
  const s = generateWorld(params);
  const plates = triggerCatastrophe(s, params);
  const n = s.grid.cellCount;
  // Squeeze plate 0 only, along its first few cells.
  const bmap = createBoundaryMap(n);
  let squeezed = 0;
  // A front of 40 reference cells (gridScale converts to this grid).
  for (const i of plates[0].cells) if (squeezed++ < 40 * gridScale(s.grid)) { bmap.type[i] = BoundaryType.Convergent; bmap.convergence[i] = 0.2; }
  const before = s.elevation.slice();
  for (let t = 0; t < 60; t++) buckle(s, plates, bmap);
  let sum = 0, sq = 0, cnt = 0, others = 0;
  for (let i = 0; i < n; i++) {
    const d = s.elevation[i] - before[i];
    if (s.plateId[i] === 0 && s.rockType[i] !== RockType.Oceanic) { sum += d; sq += d * d; cnt++; }
    else if (d !== 0) others++;
  }
  const mean = sum / cnt, std = Math.sqrt(sq / cnt - mean * mean);
  console.log(`      fold relief on the squeezed plate: ±${std.toFixed(0)} m (mean shift ${mean.toFixed(0)} m)`);
  assert(others === 0, 'only the squeezed plate buckles');
  assert(std > 100, 'folds should build real relief');
  assert(Math.abs(mean) < 0.35 * std, 'folds move rock around rather than lifting the plate');
  // The fold field lives in the plate frame: rotate the plate and the pattern moves with it.
  const p = plates[0];
  const k = p.folds!;
  const at = (x: number, y: number, z: number) => {
    const F = p.frame;
    const lx = F[0] * x + F[3] * y + F[6] * z, ly = F[1] * x + F[4] * y + F[7] * z, lz = F[2] * x + F[5] * y + F[8] * z;
    let f = 0;
    for (let j = 0; j < k.length; j += 5) f += k[j + 4] * Math.sin(k[j] * lx + k[j + 1] * ly + k[j + 2] * lz + k[j + 3]);
    return f;
  };
  const f0 = at(0.6, 0.0, 0.8);
  const a = 0.3, c = Math.cos(a), sn = Math.sin(a);
  p.frame = Float64Array.of(c, -sn, 0, sn, c, 0, 0, 0, 1); // plate turned by 0.3 rad about z
  const f1 = at(0.6 * c - 0.0 * sn, 0.6 * sn + 0.0 * c, 0.8); // same crust, moved with the plate
  assert(Math.abs(f0 - f1) < 1e-9, 'fold pattern travels with the plate');
});

/**
 * Two plates split at the equator scrape past each other: the north one continental
 * (heavy), the south one oceanic (light), equal and opposite speeds. A marker stripe
 * runs north–south across the fault.
 */
function scrapingWorld(seed = 1) {
  const s = createWorldState(subdivide(5));
  s.seed = seed;
  const n = s.grid.cellCount;
  const pos = s.grid.positions;
  const w = s.grid.spacing * STEP_FRACTION; // one step per tick at dt 1
  const plates = [new Plate(0, [0, 0, w], 'continental'), new Plate(1, [0, 0, -w], 'oceanic')];
  for (let i = 0; i < n; i++) {
    const north = pos[i * 3 + 2] > 0;
    s.plateId[i] = north ? 0 : 1;
    s.rockType[i] = north ? RockType.Continental : RockType.Oceanic;
    s.elevation[i] = north ? 500 : -4500;
    const lon = Math.atan2(pos[i * 3 + 1], pos[i * 3]);
    // Three cells wide: resampling in a shear zone drops some cells, and a one-cell
    // stripe could lose a whole row.
    s.fracture[i] = Math.abs(lon) < s.grid.spacing * 1.6 ? 1 : 0;
  }
  syncPlateCells(s, plates);
  return { s, plates, pos, n };
}

/** Marker drift per latitude row (in cell spacings), relative to rigid motion of the row's plate. */
function markerDrift(s: ReturnType<typeof createWorldState>, plates: Plate[], pos: Float32Array) {
  const angle = (p: Plate) => Math.atan2(p.frame[3], p.frame[0]); // both rotate about z
  const sums = new Map<number, { x: number; y: number }>();
  for (let i = 0; i < s.grid.cellCount; i++) {
    if (s.fracture[i] < 0.5) continue;
    const z = pos[i * 3 + 2];
    const row = Math.round(Math.asin(z) / s.grid.spacing);
    if (row === 0) continue;
    const rigid = angle(plates[row > 0 ? 0 : 1]);
    const lon = Math.atan2(pos[i * 3 + 1], pos[i * 3]) - rigid;
    const e = sums.get(row) ?? { x: 0, y: 0 };
    e.x += Math.cos(lon); e.y += Math.sin(lon);
    sums.set(row, e);
  }
  const drift = new Map<number, number>();
  for (const [row, e] of sums) {
    const lat = row * s.grid.spacing;
    drift.set(row, (Math.atan2(e.y, e.x) * Math.cos(lat)) / s.grid.spacing);
  }
  return drift;
}

test('scraping plates are a transform boundary with friction, not a zig-zag of ridges and trenches', () => {
  const { s, plates } = scrapingWorld();
  const b = stepTectonics(s, plates, 1);
  let boundary = 0, transform = 0, scraping = 0;
  for (let i = 0; i < s.grid.cellCount; i++) {
    if (b.other[i] < 0) continue;
    boundary++;
    if (b.type[i] === BoundaryType.Transform) transform++;
    if (b.friction[i] > 0.8) scraping++;
  }
  console.log(`      equator fault: ${transform}/${boundary} boundary cells transform, ${scraping} scraping hard`);
  assert(transform / boundary > 0.9, 'a sliding boundary should classify as transform');
  assert(scraping / boundary > 0.9, 'a sliding boundary should feel friction');
});

test('friction drags the crust along the fault, and the heavier plate drags the lighter one more', () => {
  // Drag is applied in seeded whole steps, so average a few worlds.
  const seeds = [1, 2, 3, 4];
  const total = new Map<number, number>();
  for (const seed of seeds) {
    const { s, plates, pos } = scrapingWorld(seed);
    for (let t = 0; t < 12; t++) { stepTectonics(s, plates, 1); s.simulationYear++; }
    for (const [k, d] of markerDrift(s, plates, pos)) total.set(k, (total.get(k) ?? 0) + d / seeds.length);
  }
  const row = (k: number) => total.get(k) ?? NaN;
  console.log(`      marker drift by row (cells, + = with the heavy plate): ` +
    [-6, -4, -2, -1, 1, 2, 4, 6].map((k) => `${k}:${row(k).toFixed(2)}`).join(' '));
  // Light (south) crust next to the fault is carried along with the heavy plate...
  assert(row(-1) > 0.5, `light plate's edge should be dragged along (${row(-1)})`);
  // ...the heavy plate's edge is held back less...
  assert(row(1) < 0 && Math.abs(row(1)) < row(-1), `heavy plate's edge should be dragged less (${row(1)} vs ${row(-1)})`);
  // ...and crust beyond the shear zone stays rigid.
  const far = DRAG_REACH + 3;
  assert(Math.abs(row(far)) < 0.5 && Math.abs(row(-far)) < 0.5, `far rows should not drift (${row(far)}, ${row(-far)})`);
});

test('the heavier plate tears slivers off the lighter one, so the fault does not plane itself straight', () => {
  const { s, plates, pos } = scrapingWorld();
  for (let t = 0; t < 30; t++) { stepTectonics(s, plates, 1); s.simulationYear++; }
  let torn = 0, wrongWay = 0;
  for (let i = 0; i < s.grid.cellCount; i++) {
    const north = pos[i * 3 + 2] > 0;
    if (!north && s.plateId[i] === 0) torn++;
    if (north && s.plateId[i] === 1) wrongWay++;
  }
  console.log(`      south-side cells now carried by the heavy plate: ${torn}; north-side cells lost to the light plate: ${wrongWay}`);
  assert(torn >= 10, 'the heavy plate should capture slivers of the light one');
  assert(wrongWay <= torn / 4, 'slivers should mostly go from the lighter plate to the heavier one');
});

test('friction pulls scraping plates\' speeds together; the lighter plate changes more', () => {
  const { s, plates } = scrapingWorld();
  const w0 = plates.map((p) => p.velocity[2]);
  for (let t = 0; t < 40; t++) { stepTectonics(s, plates, 1); s.simulationYear++; }
  const dHeavy = Math.abs(plates[0].velocity[2] - w0[0]);
  const dLight = Math.abs(plates[1].velocity[2] - w0[1]);
  console.log(`      change in rotation rate: heavy ${(100 * dHeavy / Math.abs(w0[0])).toFixed(1)}%, light ${(100 * dLight / Math.abs(w0[1])).toFixed(1)}%`);
  assert(dLight > 1.5 * dHeavy, 'the lighter plate should be slowed more');
  assert(Math.abs(plates[1].velocity[2]) < Math.abs(w0[1]), 'friction slows the light plate');
});

test('a plate catching up with one drifting the same way does not hand it stripes of continent', () => {
  // Two plates drifting east together about the same pole. The leader (all continent
  // but the strip of fresh sea floor its last step opened behind it) outranks the
  // follower (continent in front, ocean behind). Step timing has the follower jump
  // while the leader waits: the follower's continent reaches that fresh strip.
  const s = createWorldState(subdivide(5));
  s.seed = 1;
  const n = s.grid.cellCount;
  const pos = s.grid.positions;
  const sp = s.grid.spacing;
  const w = sp * STEP_FRACTION;
  const plates = [new Plate(0, [0, 0, w], 'continental'), new Plate(1, [0, 0, w], 'continental'), new Plate(2, [0, 0, 0], 'oceanic')];
  for (let i = 0; i < n; i++) {
    const lon = Math.atan2(pos[i * 3 + 1], pos[i * 3]);
    const p = lon >= 0 && lon < 1.5 ? 0 : lon < 0 && lon > -1.2 ? 1 : 2;
    const ocean = (p === 0 && lon < 2 * sp) || (p === 1 && lon < -0.6) || p === 2;
    s.plateId[i] = p;
    s.rockType[i] = ocean ? RockType.Oceanic : RockType.Continental;
    s.elevation[i] = ocean ? -2000 : 300;
  }
  syncPlateCells(s, plates);
  plates[0].pendingAngle = -0.6 * w; // gathers only 0.4 of a step this tick: waits
  plates[1].pendingAngle = 0.2 * w; // due
  const rock0 = s.rockType.slice();
  stepTectonics(s, plates, 1);
  let handed = 0, kept = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(Math.atan2(pos[i * 3 + 1], pos[i * 3])) > 3 * sp) continue; // the boundary strip
    if (s.plateId[i] === 0 && rock0[i] === RockType.Oceanic && s.rockType[i] !== RockType.Oceanic) handed++;
    if (s.plateId[i] === 1 && s.rockType[i] !== RockType.Oceanic && rock0[i] === RockType.Oceanic) kept++;
  }
  console.log(`      leader cells turned continent ${handed}, follower continent reclaiming the false gap ${kept}`);
  assert(handed === 0, `the follower's continent should not accrete onto the leader (${handed} cells)`);
  assert(kept > 0, 'the follower should close the false gap with its own continent');
});

test('minor and micro plates: 2× and 4× the slider, small, and mostly along the major boundaries', () => {
  for (const plateCount of [5, 12, 25]) {
    const params = { ...DEFAULT_PARAMS, seed: 7, plateCount };
    const s = generateWorld(params);
    const plates = triggerCatastrophe(s, params);
    const n = s.grid.cellCount;
    const share = (t: string) => plates.filter((p) => p.tier === t).reduce((a, p) => a + p.cells.size, 0) / n;
    const largest = (t: string) => Math.max(...plates.filter((p) => p.tier === t).map((p) => p.cells.size));
    const smallestMajor = Math.min(...plates.filter((p) => p.tier === 'major').map((p) => p.cells.size));
    // Small plates that touch at least one other plate than the one around them.
    let straddling = 0, small = 0;
    for (const p of plates) {
      if (p.tier === 'major') continue;
      small++;
      const others = new Set<number>();
      for (const i of p.cells) for (const j of s.grid.neighbors[i]) if (s.plateId[j] !== p.id) others.add(s.plateId[j]);
      if (others.size >= 2) straddling++;
    }
    console.log(`      ${plateCount} majors: minor ${(100 * share('minor')).toFixed(1)}%, micro ${(100 * share('micro')).toFixed(1)}% of the globe; ${straddling}/${small} small plates touch 2+ plates`);
    assert(Math.abs(share('minor') - MINOR_SHARE) < 0.06, `minor share ${share('minor')}`);
    assert(Math.abs(share('micro') - MICRO_SHARE) < 0.03, `micro share ${share('micro')}`);
    assert(largest('micro') < largest('minor') && largest('minor') < smallestMajor, 'tiers should be ordered by size');
    assert(straddling > 0.6 * small, 'small plates should sit between plates, not inside one');
  }
});
