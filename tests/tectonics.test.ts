import { test, assert } from './harness.ts';
import { generateWorld } from '../src/generation/index.ts';
import { triggerCatastrophe, stepFountains, stepCanopyCollapse } from '../src/generation/catastrophe.ts';
import { stepTectonics } from '../src/core/plates.ts';
import { DEFAULT_PARAMS, RockType, BoundaryType } from '../src/core/types.ts';
import { totalSubsurface } from '../src/core/world.ts';

test('step4: catastrophe assigns plates, outward velocities, depletes pressure', () => {
  const params = { ...DEFAULT_PARAMS, seed: 42 };
  const s = generateWorld(params);
  const water0 = s.totalWaterVolume;
  const p0 = totalSubsurface(s);
  const plates = triggerCatastrophe(s, params);
  assert(plates.length === params.plateCount, `plate count ${plates.length}`);
  for (let i = 0; i < s.grid.cellCount; i++) {
    const id = s.plateId[i];
    assert(id >= 0 && id < plates.length && Number.isInteger(id), `cell ${i} plate ${id}`);
  }
  for (const p of plates) assert(p.angularSpeed > 0, `plate ${p.id} has zero velocity`);
  assert(plates.every((p) => p.cells.size > 0), 'empty plate');

  // Velocities diverge from the continent centroid: surface velocity at each plate
  // centroid points away from the continent centroid.
  const pos = s.grid.positions;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < s.grid.cellCount; i++) if (s.rockType[i] === RockType.Continental) { cx += pos[i*3]; cy += pos[i*3+1]; cz += pos[i*3+2]; }
  let outward = 0;
  for (const p of plates) {
    let px = 0, py = 0, pz = 0;
    for (const c of p.cells) { px += pos[c*3]; py += pos[c*3+1]; pz += pos[c*3+2]; }
    const w = p.velocity;
    const vx = w[1]*pz - w[2]*py, vy = w[2]*px - w[0]*pz, vz = w[0]*py - w[1]*px;
    if (vx*(px - cx) + vy*(py - cy) + vz*(pz - cz) > 0) outward++;
  }
  assert(outward >= plates.length - 1, `only ${outward}/${plates.length} plates move outward`);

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
  let moved = 0, high = 0, highNearConv = 0, oceanicWasCont = 0;
  for (let i = 0; i < s.grid.cellCount; i++) {
    if (s.plateId[i] !== plate0[i]) moved++;
    if (s.elevation[i] > 2000) {
      high++;
      if (everConvergent[i]) highNearConv++;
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
