// Entry point for building the pre-event world.

import { subdivide, SIM_GRID_LEVEL } from '../core/icosphere.ts';
import { createWorldState, type WorldState } from '../core/world.ts';
import type { SimParams } from '../core/types.ts';
import { mulberry32, deriveSeed } from '../core/random.ts';
import { createHotspots } from '../core/volcanism.ts';
import { buildSupercontinent } from './supercontinent.ts';
import { initCanopy } from './canopy.ts';

export { SIM_GRID_LEVEL };

export function generateWorld(params: SimParams): WorldState {
  const grid = subdivide(SIM_GRID_LEVEL);
  const state = createWorldState(grid);
  state.seed = params.seed;
  state.axialTilt = params.axialTilt;
  buildSupercontinent(state, params);
  initCanopy(state, params);
  state.hotspots = createHotspots(state, mulberry32(deriveSeed(params.seed, 20)));
  return state;
}
