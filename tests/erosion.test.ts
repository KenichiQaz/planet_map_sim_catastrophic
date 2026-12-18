import { test, assert } from './harness.ts';
import { tectonicWorld } from './fixtures.ts';
import { stepHydrology, cellDistanceMeters, slopeAngle, riverThreshold } from '../src/core/hydrology.ts';
import { stepErosion, stepLakeOutlets, MAX_STABLE_SLOPE } from '../src/core/erosion.ts';
import { finalWorld } from './full-run.ts';
import { cloneWorldState } from '../src/core/world.ts';

function maxSlopeDeg(state: ReturnType<typeof tectonicWorld>['state']): number {
  let m = 0;
  for (let i = 0; i < state.grid.cellCount; i++) {
    if (state.elevation[i] < state.seaLevel) continue;
    for (const j of state.grid.neighbors[i]) {
      if (state.elevation[j] < state.seaLevel) continue;
      const s = slopeAngle(Math.abs(state.elevation[i] - state.elevation[j]), cellDistanceMeters(state, i, j));
      m = Math.max(m, s);
    }
  }
  return (m * 180) / Math.PI;
}

test('step8: erosion lowers peaks ≥10%, forms alluvial fans, caps slopes at the stable angle', () => {
  const { state } = tectonicWorld(300);
  state.precipitation.fill(0.7);
  stepHydrology(state);
  const peak = (k: number) => {
    const land = Array.from(state.elevation).filter((e) => e > state.seaLevel).sort((a, b) => b - a);
    return land.slice(0, k).reduce((a, b) => a + b, 0) / k;
  };
  const p0 = peak(50);
  const slope0 = maxSlopeDeg(state);
  for (let t = 0; t < 100; t++) {
    const h = stepHydrology(state);
    stepErosion(state, 1.0, h.order);
  }
  stepHydrology(state);
  const p1 = peak(50);
  const slope1 = maxSlopeDeg(state);
  // Alluvial fan: sediment in the top quartile of land cells, low slope, at a mountain base
  // (a neighbor at least 500 m higher).
  const landSed = [] as number[];
  for (let i = 0; i < state.grid.cellCount; i++) if (state.elevation[i] >= state.seaLevel) landSed.push(state.sediment[i]);
  landSed.sort((a, b) => a - b);
  const q75 = Math.max(0.01, landSed[Math.floor(landSed.length * 0.75)]);
  let fans = 0;
  for (let i = 0; i < state.grid.cellCount; i++) {
    if (state.elevation[i] < state.seaLevel || state.sediment[i] < q75 || state.slope[i] >= 0.05) continue;
    if (state.grid.neighbors[i].some((j) => state.elevation[j] > state.elevation[i] + 500)) fans++;
  }
  console.log(`      top-50 peak mean ${p0.toFixed(0)} → ${p1.toFixed(0)} m, max slope ${slope0.toFixed(0)}° → ${slope1.toFixed(0)}°, alluvial cells ${fans}`);
  assert(p1 <= p0 * 0.9, `peaks only fell ${(100 * (1 - p1 / p0)).toFixed(1)}%`);
  // Slope collapse holds slopes at MAX_STABLE_SLOPE (raised from the plan's 60° so
  // 220 km cells can carry real mountain relief).
  assert(slope1 < (MAX_STABLE_SLOPE * 180) / Math.PI + 1, `max slope ${slope1}°`);
  assert(fans > 10, `alluvial fans ${fans}`);
});

test('shattered crust erodes faster than intact crust', () => {
  const a = tectonicWorld().state;
  // Let over-steep slopes collapse first, so the comparison sees river incision.
  for (let k = 0; k < 6; k++) stepErosion(a, 0.3, stepHydrology(a).order);
  stepHydrology(a);
  const b = { ...a, elevation: a.elevation.slice(), sediment: a.sediment.slice(), slope: a.slope.slice(), fracture: a.fracture.slice() };
  a.fracture.fill(0);
  b.fracture.fill(1);
  const before = a.elevation.slice();
  // Moderate phase: at full strength many cells hit the per-tick incision cap,
  // which hides any erodibility difference.
  stepErosion(a, 0.3);
  stepErosion(b, 0.3);
  let lostA = 0, lostB = 0;
  for (let i = 0; i < before.length; i++) {
    // River cells: incision is what fracture speeds up (slope collapse and creep are not).
    if (before[i] < a.seaLevel || a.flowAccumulation[i] < riverThreshold(a.grid)) continue;
    lostA += Math.max(0, before[i] - a.elevation[i]);
    lostB += Math.max(0, before[i] - b.elevation[i]);
  }
  console.log(`      river cells lowered: intact ${lostA.toFixed(0)} m, shattered ${lostB.toFixed(0)} m in total`);
  assert(lostB > 1.5 * lostA, 'fractured crust should erode markedly faster');
});

test('lake floods breach their outlets, cut canyons and drain the lake, never below the outlet', () => {
  const s = cloneWorldState(finalWorld());
  stepHydrology(s);
  const lakeVolume = () => {
    let v = 0;
    for (let i = 0; i < s.grid.cellCount; i++) if (s.elevation[i] >= s.seaLevel) v += s.waterDepth[i];
    return v;
  };
  const v0 = lakeVolume();
  let breaches = 0;
  for (let t = 0; t < 10; t++) {
    const before = s.elevation.slice();
    const dir = s.flowDir.slice();
    breaches += stepLakeOutlets(s, 1, () => 0); // every lake breaches
    for (let i = 0; i < s.grid.cellCount; i++) {
      const d = dir[i];
      if (d < 0 || s.elevation[i] >= before[i]) continue;
      // Never below the cell it drains to (LAWS.bend incision_keeps_outlet).
      const base = Math.max(s.elevation[d], s.seaLevel);
      assert(s.elevation[i] >= base - 1e-3, `cell ${i} cut below its outlet`);
    }
    stepHydrology(s);
  }
  const v1 = lakeVolume();
  console.log(`      ${breaches} breaches over 10 ticks: lake water ${(v0 / 1000).toFixed(1)} → ${(v1 / 1000).toFixed(1)} km·cells`);
  assert(v0 > 0, 'the test world should have lakes');
  assert(breaches > 0 && v1 < 0.8 * v0, 'breaches should drain lakes');
});
