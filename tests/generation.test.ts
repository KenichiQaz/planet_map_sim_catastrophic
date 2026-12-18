import { test, assert } from './harness.ts';
import { generateWorld } from '../src/generation/index.ts';
import { DEFAULT_PARAMS, RockType } from '../src/core/types.ts';
import { landFraction } from '../src/core/world.ts';

const SEEDS = [1, 42, 1234567, 987654321];

test('step3: single landmass covering 55–65% of cells', () => {
  for (const seed of SEEDS) {
    const s = generateWorld({ ...DEFAULT_PARAMS, seed });
    const frac = landFraction(s);
    assert(frac >= 0.55 && frac <= 0.65, `seed ${seed}: land fraction ${frac}`);
    // Connectivity: BFS over land from any land cell reaches all land cells.
    const n = s.grid.cellCount;
    let start = -1;
    let land = 0;
    for (let i = 0; i < n; i++) if (s.elevation[i] >= 0) { land++; if (start < 0) start = i; }
    const seen = new Uint8Array(n);
    const q = [start];
    seen[start] = 1;
    let reached = 0;
    while (q.length) {
      const c = q.pop()!;
      reached++;
      for (const j of s.grid.neighbors[c]) if (!seen[j] && s.elevation[j] >= 0) { seen[j] = 1; q.push(j); }
    }
    assert(reached === land, `seed ${seed}: landmass not connected (${reached}/${land})`);
  }
});

test('step3: relief, ocean depth and pressure invariants', () => {
  for (const seed of SEEDS) {
    const s = generateWorld({ ...DEFAULT_PARAMS, seed });
    let maxE = -Infinity, depthSum = 0, oceanCells = 0, minE = Infinity;
    for (let i = 0; i < s.grid.cellCount; i++) {
      const e = s.elevation[i];
      maxE = Math.max(maxE, e);
      minE = Math.min(minE, e);
      if (e < 0) {
        depthSum += -e; oceanCells++;
        assert(s.subsurfacePressure[i] === 0, `seed ${seed}: pressure under ocean cell ${i}`);
        assert(s.rockType[i] === RockType.Oceanic, 'ocean rock type');
      } else {
        assert(s.subsurfacePressure[i] > 0, `seed ${seed}: no pressure under land cell ${i}`);
      }
      assert(s.temperature[i] === 22, 'canopy temperature');
    }
    assert(maxE < 600, `seed ${seed}: max elevation ${maxE}`);
    assert(minE > -400, `seed ${seed}: deepest ocean ${minE}`);
    assert(depthSum / oceanCells < 300, `seed ${seed}: avg ocean depth ${depthSum / oceanCells}`);
  }
});

test('step3: generation is deterministic for a seed', () => {
  const a = generateWorld({ ...DEFAULT_PARAMS, seed: 7 });
  const b = generateWorld({ ...DEFAULT_PARAMS, seed: 7 });
  for (let i = 0; i < a.grid.cellCount; i++) assert(a.elevation[i] === b.elevation[i], 'non-deterministic');
});
