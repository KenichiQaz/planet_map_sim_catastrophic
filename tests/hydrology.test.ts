import { test, assert } from './harness.ts';
import { tectonicWorld } from './fixtures.ts';
import { stepHydrology, RIVER_THRESHOLD } from '../src/core/hydrology.ts';
import { landFraction } from '../src/core/world.ts';

test('step6: rivers reach the coast with no loops; flooded cells have water', () => {
  const { state } = tectonicWorld(300);
  state.precipitation.fill(0.6);
  stepHydrology(state);
  const n = state.grid.cellCount;
  let rivers = 0;
  for (let i = 0; i < n; i++) {
    if (state.elevation[i] < state.seaLevel) {
      assert(state.waterDepth[i] > 0, `flooded cell ${i} has no water`);
      continue;
    }
    // Follow the flow path; it must reach the ocean within n steps.
    let c = i, steps = 0;
    while (state.elevation[c] >= state.seaLevel) {
      const d = state.flowDir[c];
      assert(d >= 0, `land cell ${c} has no outlet`);
      assert(state.grid.neighbors[c].includes(d), `flowDir of ${c} is not a neighbor`);
      c = d;
      assert(++steps < n, `flow loop from cell ${i}`);
    }
    if (state.flowAccumulation[i] > RIVER_THRESHOLD) rivers++;
  }
  console.log(`      sea level ${state.seaLevel.toFixed(0)} m, land ${(landFraction(state) * 100).toFixed(1)}%, river cells ${rivers}`);
  assert(rivers > 20, `too few river cells (${rivers})`);
});

test('step6: sea level rises with water volume', () => {
  const { state } = tectonicWorld(60);
  stepHydrology(state);
  const s0 = state.seaLevel;
  state.totalWaterVolume += 200 * state.grid.cellCount;
  stepHydrology(state);
  assert(state.seaLevel > s0 + 50, `sea level ${s0} → ${state.seaLevel}`);
});

test('LAWS.bend rivers_reach_ocean premise: every cell drains to an earlier-popped cell', () => {
  const { state } = tectonicWorld(300);
  state.precipitation.fill(0.6);
  const { order } = stepHydrology(state);
  const rank = new Int32Array(state.grid.cellCount);
  order.forEach((c, k) => { rank[c] = k; });
  let checked = 0;
  for (let i = 0; i < state.grid.cellCount; i++) {
    const d = state.flowDir[i];
    if (d < 0) continue;
    assert(rank[d] < rank[i], `cell ${i} (rank ${rank[i]}) drains to later cell ${d} (rank ${rank[d]})`);
    checked++;
  }
  assert(checked > 1000, `only ${checked} draining cells`);
});
