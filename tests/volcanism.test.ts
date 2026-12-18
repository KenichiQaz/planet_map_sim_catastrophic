import { test, assert } from './harness.ts';
import { generateWorld } from '../src/generation/index.ts';
import { triggerCatastrophe, stepFountains, stepCanopyCollapse } from '../src/generation/catastrophe.ts';
import { stepTectonics } from '../src/core/plates.ts';
import { stepVolcanism } from '../src/core/volcanism.ts';
import { cellsWithinHops, nearestCell } from '../src/core/icosphere.ts';
import { DEFAULT_PARAMS, RockType, BoundaryType } from '../src/core/types.ts';

test('step7: volcanic arcs beside trenches; hotspot island chains', () => {
  const params = { ...DEFAULT_PARAMS, seed: 42 };
  const s = generateWorld(params);
  const plates = triggerCatastrophe(s, params);
  const n = s.grid.cellCount;
  s.windU.fill(1); // steady westerly for tephra
  const trenchAge = new Int32Array(n).fill(-1000);
  let eruptions = 0;
  for (let t = 0; t < 200; t++) {
    stepCanopyCollapse(s, t);
    stepFountains(s);
    const b = stepTectonics(s, plates, t < 110 ? 1 : 0.4);
    eruptions += stepVolcanism(s, b, t < 110 ? 1 : 0.4);
    for (let i = 0; i < n; i++) if (b.type[i] === BoundaryType.Convergent && b.subducting[i]) trenchAge[i] = t;
    s.simulationYear++;
  }
  // Arc peaks: high cells within 3 hops of a recent trench.
  let arcPeaks = 0;
  const near: number[] = [];
  for (let i = 0; i < n; i++) {
    if (s.elevation[i] <= 1500) continue;
    cellsWithinHops(s.grid, i, 3, near);
    if (near.some((j) => trenchAge[j] > 150)) arcPeaks++;
  }
  // Hotspots: under open ocean a plume raises a chain of seamounts/islands well
  // above abyssal depth; under a continent (plates may carry one over it) it domes
  // the land instead.
  let chains = 0;
  let oceanic = 0;
  let domes = 0;
  let continental = 0;
  const hs = s.hotspots;
  for (let h = 0; h < hs.length; h += 3) {
    const c = nearestCell(s.grid, hs[h], hs[h + 1], hs[h + 2]);
    cellsWithinHops(s.grid, c, 6, near);
    if (s.rockType[c] !== RockType.Oceanic) {
      continental++;
      if (s.elevation[c] > 1500) domes++;
      continue;
    }
    // Beside a continental margin the chain is carried into the continent edge;
    // only open-ocean plumes must show a chain.
    if (near.some((j) => s.rockType[j] !== RockType.Oceanic)) continue;
    oceanic++;
    const raised = near.filter((j) => s.rockType[j] === RockType.Oceanic && s.elevation[j] > -1500).length;
    if (raised >= 3) chains++;
  }
  console.log(`      eruptions ${eruptions}, arc peaks >1500m near trenches ${arcPeaks}, oceanic hotspot chains ${chains}/${oceanic}, continental domes ${domes}/${continental}`);
  assert(eruptions > 50, `too few eruptions (${eruptions})`);
  assert(arcPeaks > 20, `too few arc peaks (${arcPeaks})`);
  assert(hs.length / 3 >= 3 && hs.length / 3 <= 6, 'hotspot count');
  assert(oceanic >= 1, 'no hotspot left under open ocean');
  assert(chains === oceanic, `oceanic hotspot chains ${chains}/${oceanic}`);
  assert(domes === continental, `continental hotspot domes ${domes}/${continental}`);
});
