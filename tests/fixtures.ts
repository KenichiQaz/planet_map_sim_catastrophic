// Shared fixture: a world advanced through the catastrophe and some tectonics.
import { generateWorld } from '../src/generation/index.ts';
import { triggerCatastrophe, stepFountains, stepCanopyCollapse } from '../src/generation/catastrophe.ts';
import { stepTectonics, type Plate, type BoundaryMap } from '../src/core/plates.ts';
import { DEFAULT_PARAMS, type SimParams } from '../src/core/types.ts';
import type { WorldState } from '../src/core/world.ts';

export function tectonicWorld(ticks = 150, seed = 42, overrides: Partial<SimParams> = {}):
  { state: WorldState; plates: Plate[]; last: BoundaryMap; params: SimParams } {
  const params = { ...DEFAULT_PARAMS, seed, ...overrides };
  const state = generateWorld(params);
  const plates = triggerCatastrophe(state, params);
  let last!: BoundaryMap;
  for (let t = 0; t < ticks; t++) {
    stepCanopyCollapse(state, t);
    stepFountains(state);
    last = stepTectonics(state, plates, t < 110 ? 1 : t < 160 ? 0.4 : 0.1);
    state.simulationYear++;
  }
  return { state, plates, last, params };
}
