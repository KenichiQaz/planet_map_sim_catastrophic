// Web Worker entry: runs the simulation pipeline off the main thread.
// After each era the WorldState buffers are transferred (not copied) to the
// main thread, which must send them back with { type: 'resume' } before the
// next era starts.

import { runSimulation, type SimProgress } from './pipeline.ts';
import { generateWorld } from '../src/generation/index.ts';
import { serializeWorldState, deserializeWorldState, type WorldState } from '../src/core/world.ts';
import type { ToWorker, FromWorker } from './protocol.ts';

interface WorkerScope {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
}
const ctx = self as unknown as WorkerScope;

let sim: Generator<SimProgress, WorldState, WorldState | undefined> | null = null;
let startedAt = 0;

function advance(input?: WorldState): void {
  if (!sim) return;
  const r = sim.next(input);
  if (r.done) {
    sim = null;
    ctx.postMessage({ type: 'done', elapsedMs: performance.now() - startedAt });
    return;
  }
  const { era, totalEras, eraName, stats, state } = r.value;
  const { data, transfer } = serializeWorldState(state);
  ctx.postMessage({ type: 'progress', era, totalEras, eraName, stats, state: data }, transfer);
  if (era === totalEras) {
    // Final era: the main thread keeps the buffers; finish without waiting.
    sim.next(undefined);
    sim = null;
    ctx.postMessage({ type: 'done', elapsedMs: performance.now() - startedAt });
  }
}

ctx.onmessage = (e) => {
  try {
    const msg = e.data;
    if (msg.type === 'start') {
      startedAt = performance.now();
      sim = runSimulation(msg.params);
      advance();
    } else if (msg.type === 'resume') {
      advance(deserializeWorldState(msg.state));
    } else if (msg.type === 'preview') {
      const { data, transfer } = serializeWorldState(generateWorld(msg.params));
      ctx.postMessage({ type: 'preview', state: data }, transfer);
    }
  } catch (err) {
    sim = null;
    ctx.postMessage({ type: 'error', message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) });
  }
};
