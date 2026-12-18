// Runs the complete pipeline once and shares the result between tests.
import { runSimulation, type SimProgress } from '../worker/pipeline.ts';
import { DEFAULT_PARAMS } from '../src/core/types.ts';
import { cloneWorldState, type WorldState } from '../src/core/world.ts';

let cached: { progress: SimProgress[]; snapshots: WorldState[]; final: WorldState; ms: number } | null = null;

export function fullRun() {
  if (cached) return cached;
  const t0 = performance.now();
  const gen = runSimulation({ ...DEFAULT_PARAMS, seed: 42, axialTilt: 23.5 });
  const progress: SimProgress[] = [];
  const snapshots: WorldState[] = [];
  let r = gen.next();
  while (!r.done) {
    progress.push(r.value);
    snapshots.push(cloneWorldState(r.value.state));
    r = gen.next(r.value.state);
  }
  cached = { progress, snapshots, final: r.value, ms: performance.now() - t0 };
  return cached;
}

export function finalWorld(): WorldState {
  return fullRun().final;
}
