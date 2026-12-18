// Web Worker entry: runs the simulation off the main thread.
// Progress (every FRAME_TICKS ticks and at each era end) transfers the WorldState
// buffers to the main thread, which sends them back with { type: 'resume' } before
// the simulation continues. On the final progress of a command the main thread
// keeps the buffers; 'extend' and 'impact' hand them back to continue the same
// world, whose plates and clocks live on in the Simulation.

import { Simulation, FRAME_TICKS, EXTRA_ERA, AFTERMATH_ERA, type SimProgress } from './pipeline.ts';
import { generateWorld } from '../src/generation/index.ts';
import { serializeWorldState, deserializeWorldState, type WorldState } from '../src/core/world.ts';
import type { ToWorker, FromWorker } from './protocol.ts';

interface WorkerScope {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
}
const ctx = self as unknown as WorkerScope;

let sim: Simulation | null = null;
let run: Generator<SimProgress, unknown, WorldState | undefined> | null = null;
let startedAt = 0;

function advance(input?: WorldState): void {
  if (!run) return;
  const r = run.next(input);
  if (r.done) {
    run = null;
    ctx.postMessage({ type: 'done', elapsedMs: performance.now() - startedAt });
    return;
  }
  const { state, ...p } = r.value;
  const { data, transfer } = serializeWorldState(state);
  ctx.postMessage({ type: 'progress', ...p, state: data }, transfer);
  if (p.final) {
    // The main thread keeps the buffers; finish the command without waiting.
    while (!run.next(undefined).done);
    run = null;
    ctx.postMessage({ type: 'done', elapsedMs: performance.now() - startedAt });
  }
}

ctx.onmessage = (e) => {
  try {
    const msg = e.data;
    if (msg.type === 'start') {
      startedAt = performance.now();
      sim = new Simulation(msg.params);
      run = sim.runSchedule(FRAME_TICKS);
      advance();
    } else if (msg.type === 'resume') {
      advance(deserializeWorldState(msg.state));
    } else if (msg.type === 'extend' || msg.type === 'impact') {
      if (!sim) throw new Error('No finished simulation to continue');
      startedAt = performance.now();
      sim.state = deserializeWorldState(msg.state);
      if (msg.type === 'impact') {
        const record = sim.strike(msg.size, msg.at);
        ctx.postMessage({ type: 'impact', record });
      }
      const era = msg.type === 'extend' ? EXTRA_ERA : AFTERMATH_ERA;
      run = sim.runEra(era, sim.completedEras + 1, FRAME_TICKS, true);
      advance();
    } else if (msg.type === 'preview') {
      const { data, transfer } = serializeWorldState(generateWorld(msg.params));
      ctx.postMessage({ type: 'preview', state: data }, transfer);
    }
  } catch (err) {
    run = null;
    ctx.postMessage({ type: 'error', message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) });
  }
};
