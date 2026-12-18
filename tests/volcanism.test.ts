import { test, assert } from './harness.ts';
import { generateWorld } from '../src/generation/index.ts';
import { triggerCatastrophe, stepFountains, stepCanopyCollapse } from '../src/generation/catastrophe.ts';
import { stepTectonics } from '../src/core/plates.ts';
import { stepVolcanism, HOTSPOT_MAX_ELEVATION } from '../src/core/volcanism.ts';
import { cellsWithinHops, nearestCell, gridScale } from '../src/core/icosphere.ts';
import { DEFAULT_PARAMS, RockType, BoundaryType } from '../src/core/types.ts';

function volcanicWorld(seed: number) {
  const params = { ...DEFAULT_PARAMS, seed };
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
    // Six reference cells around the plume (gridScale converts to this grid).
    cellsWithinHops(s.grid, c, 6 * gridScale(s.grid), near);
    if (s.rockType[c] !== RockType.Oceanic) {
      continental++;
      // A thermal dome stands over the plume (it subsides once the crust moves on).
      // Smaller over fast plates: crust spends only a few ticks over the plume.
      const dome = Math.max(s.swell[c], ...s.grid.neighbors[c].map((j) => s.swell[j]));
      // Under a range already above the plume's reach there is nothing to dome, and
      // a plume that has just come out from under one (a neighbour is range crust)
      // has had no time to.
      const base = (j: number) => s.elevation[j] - s.swell[j];
      if ([c, ...s.grid.neighbors[c]].some((j) => base(j) > HOTSPOT_MAX_ELEVATION)) {
        if (dome <= 300) { continental--; continue; }
      }
      if (dome > 300) domes++;
      continue;
    }
    // Beside a continental margin the chain is carried into the continent edge;
    // only open-ocean plumes must show a chain.
    if (near.some((j) => s.rockType[j] !== RockType.Oceanic)) continue;
    oceanic++;
    const raised = near.filter((j) => s.rockType[j] === RockType.Oceanic && s.elevation[j] > -1500).length;
    if (raised >= 3 * gridScale(s.grid)) chains++;
  }
  return { eruptions, arcPeaks, chains, oceanic, domes, continental, hotspots: hs.length / 3 };
}

test('step7: volcanic arcs beside trenches; hotspot island chains', () => {
  // Where the plumes end up (under open ocean or a continent) is luck of geometry,
  // so pool three worlds.
  const t = { eruptions: 0, arcPeaks: 0, chains: 0, oceanic: 0, domes: 0, continental: 0 };
  for (const seed of [42, 7, 3]) {
    const r = volcanicWorld(seed);
    assert(r.hotspots >= 3 && r.hotspots <= 6, `seed ${seed}: hotspot count ${r.hotspots}`);
    assert(r.eruptions > 50, `seed ${seed}: too few eruptions (${r.eruptions})`);
    assert(r.arcPeaks > 20, `seed ${seed}: too few arc peaks (${r.arcPeaks})`);
    for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += r[k];
  }
  console.log(`      eruptions ${t.eruptions}, arc peaks >1500m near trenches ${t.arcPeaks}, open-ocean hotspot chains ${t.chains}/${t.oceanic}, continental domes ${t.domes}/${t.continental}`);
  assert(t.oceanic >= 1, 'no hotspot left under open ocean');
  assert(t.chains === t.oceanic, `open-ocean hotspot chains ${t.chains}/${t.oceanic}`);
  assert(t.domes === t.continental, `continental hotspot domes ${t.domes}/${t.continental}`);
});
