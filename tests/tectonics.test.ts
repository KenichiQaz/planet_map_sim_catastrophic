import { test, assert } from './harness.ts';
import { generateWorld } from '../src/generation/index.ts';
import { triggerCatastrophe, stepFountains, stepCanopyCollapse } from '../src/generation/catastrophe.ts';
import { stepTectonics, OROGEN_WIDTH, buckle, createBoundaryMap } from '../src/core/plates.ts';
import { DEFAULT_PARAMS, RockType, BoundaryType } from '../src/core/types.ts';
import { totalSubsurface } from '../src/core/world.ts';

test('step4: catastrophe assigns plates, crack-driven velocities, depletes pressure', () => {
  const params = { ...DEFAULT_PARAMS, seed: 42 };
  const s = generateWorld(params);
  const water0 = s.totalWaterVolume;
  const p0 = totalSubsurface(s);
  const pressure0 = s.subsurfacePressure.slice();
  const plates = triggerCatastrophe(s, params);
  assert(plates.length === params.plateCount, `plate count ${plates.length}`);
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
  const sum = new Float64Array(plates.length);
  const cnt = new Float64Array(plates.length);
  for (let i = 0; i < s.grid.cellCount; i++) { sum[s.plateId[i]] += s.fracture[i]; cnt[s.plateId[i]]++; }
  const f = plates.map((p) => sum[p.id] / Math.max(1, cnt[p.id]));
  const w = plates.map((p) => p.angularSpeed);
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const mf = mean(f), mw = mean(w);
  let cov = 0, vf = 0, vw = 0;
  for (let k = 0; k < plates.length; k++) { cov += (f[k] - mf) * (w[k] - mw); vf += (f[k] - mf) ** 2; vw += (w[k] - mw) ** 2; }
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
    let drivers = 0;
    for (let p = 0; p < P; p++) {
      let total = 0;
      for (let q = 0; q < P; q++) total += push[p * P + q];
      for (let q = 0; q < P; q++) if (total > 0 && push[p * P + q] >= 0.15 * total) drivers++;
    }
    console.log(`      seed ${seed}: ${highs} reservoir highs; ${(drivers / P).toFixed(1)} cracks drive each plate on average`);
    assert(highs >= 2, `seed ${seed}: subsurface water should sit in several reservoirs`);
    assert(drivers / P >= 2, `seed ${seed}: plates should be driven by several cracks`);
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
  for (const i of plates[0].cells) if (squeezed++ < 40) { bmap.type[i] = BoundaryType.Convergent; bmap.convergence[i] = 0.2; }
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
