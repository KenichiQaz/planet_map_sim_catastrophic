// Message protocol between the main thread (src/ui/app.ts) and sim-worker.ts.

import type { SimParams } from '../src/core/types.ts';
import type { SerializedWorld } from '../src/core/world.ts';
import type { ImpactRecord, ImpactSize } from '../src/core/impacts.ts';
import type { EraStats } from './pipeline.ts';

export type ToWorker =
  | { type: 'start'; params: SimParams }
  /** Ping/pong: hand the transferred buffers back so the simulation can continue. */
  | { type: 'resume'; state: SerializedWorld }
  /** Generate the pre-event world only (no simulation) for a quick preview. */
  | { type: 'preview'; params: SimParams }
  /** After a finished run: return the buffers and run one more era. */
  | { type: 'extend'; state: SerializedWorld }
  /** After a finished run: strike at a unit vector (or at random) and run the aftermath. */
  | { type: 'impact'; state: SerializedWorld; size: ImpactSize; at?: [number, number, number] };

export type FromWorker =
  | {
      type: 'progress';
      /** Completed eras (counts the current one once it ends). */
      era: number;
      totalEras: number;
      eraName: string;
      kind: 'frame' | 'era';
      eraTick: number;
      eraTicks: number;
      /** Last progress of the command: the main thread keeps these buffers. */
      final: boolean;
      newImpacts: ImpactRecord[];
      stats: EraStats;
      state: SerializedWorld;
    }
  | { type: 'preview'; state: SerializedWorld }
  | { type: 'impact'; record: ImpactRecord }
  | { type: 'done'; elapsedMs: number }
  | { type: 'error'; message: string };
