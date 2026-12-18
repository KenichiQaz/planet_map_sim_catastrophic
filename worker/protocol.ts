// Message protocol between the main thread (src/ui/app.ts) and sim-worker.ts.

import type { SimParams } from '../src/core/types.ts';
import type { SerializedWorld } from '../src/core/world.ts';
import type { EraStats } from './pipeline.ts';

export type ToWorker =
  | { type: 'start'; params: SimParams }
  /** Ping/pong: hand the transferred buffers back so the next era can run. */
  | { type: 'resume'; state: SerializedWorld }
  /** Generate the pre-event world only (no simulation) for a quick preview. */
  | { type: 'preview'; params: SimParams };

export type FromWorker =
  | {
      type: 'progress';
      era: number;
      totalEras: number;
      eraName: string;
      stats: EraStats;
      state: SerializedWorld;
    }
  | { type: 'preview'; state: SerializedWorld }
  | { type: 'done'; elapsedMs: number }
  | { type: 'error'; message: string };
