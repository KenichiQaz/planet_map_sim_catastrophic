import { test, assert } from './harness.ts';
import { tectonicWorld } from './fixtures.ts';
import { stepHydrology, cellDistanceMeters, slopeAngle } from '../src/core/hydrology.ts';
import { stepErosion } from '../src/core/erosion.ts';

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

test('step8: erosion lowers peaks ≥10%, forms alluvial fans, caps slopes < 60°', () => {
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
  assert(slope1 < 60, `max slope ${slope1}°`);
  assert(fans > 10, `alluvial fans ${fans}`);
});
