import { runAll } from './harness.ts';
import './grid.test.ts';
import './generation.test.ts';
import './tectonics.test.ts';
import './hydrology.test.ts';
import './volcanism.test.ts';
import './erosion.test.ts';
import './climate.test.ts';
import './pipeline.test.ts';
import './raster.test.ts';
import './impacts.test.ts';

declare const process: { argv: string[]; exit(code: number): never };

const ok = await runAll(process.argv[2]);
process.exit(ok ? 0 : 1);
