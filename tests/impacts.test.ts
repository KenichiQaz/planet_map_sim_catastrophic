import { test, assert } from './harness.ts';
import { finalWorld } from './full-run.ts';
import { cloneWorldState } from '../src/core/world.ts';
import { impact, IMPACT_SIZES, WINTER_DECAY } from '../src/core/impacts.ts';
import { cellsWithinHops, gridScale } from '../src/core/icosphere.ts';
import { DEFAULT_PARAMS } from '../src/core/types.ts';
import { Simulation, EXTRA_ERA, AFTERMATH_ERA, ERA_CONFIG } from '../worker/pipeline.ts';

test('meteors: an impact digs a bowl with a raised rim and starts an impact winter', () => {
  const s = cloneWorldState(finalWorld());
  // Strike the highest-standing land cell's position.
  let c = 0;
  for (let i = 0; i < s.grid.cellCount; i++) if (s.elevation[i] - s.seaLevel > 300 && s.elevation[i] < 1500) { c = i; break; }
  const before = s.elevation.slice();
  const p = s.grid.positions;
  const rec = impact(s, p[c * 3], p[c * 3 + 1], p[c * 3 + 2], 'large');
  const spec = IMPACT_SIZES.large;
  const R = spec.radius * gridScale(s.grid); // crater radius in this grid's spacings
  const ring: number[] = [];
  cellsWithinHops(s.grid, c, Math.ceil(R * 2), ring);
  let rimRise = 0;
  for (const j of ring) {
    const r = Math.acos(Math.min(1, p[j * 3] * p[c * 3] + p[j * 3 + 1] * p[c * 3 + 1] + p[j * 3 + 2] * p[c * 3 + 2])) / s.grid.spacing / R;
    if (r > 0.95 && r < 1.3) rimRise = Math.max(rimRise, s.elevation[j] - before[j]);
  }
  const floor: number[] = [];
  cellsWithinHops(s.grid, c, 1, floor);
  const ring1 = floor.filter((j) => j !== c);
  const avgDrop = ring1.reduce((a, j) => a + (before[j] - s.elevation[j]), 0) / ring1.length;
  console.log(`      crater floor −${avgDrop.toFixed(0)} m, rim +${rimRise.toFixed(0)} m, winter ${s.impactWinter} °C`);
  assert(avgDrop > 1000, 'crater floor should drop well over a kilometre');
  assert(rimRise > 300, 'rim should rise');
  assert(s.impactWinter === spec.winter, 'impact winter');
  assert(s.magmaPressure[c] > 0.5, 'large impacts should charge the magma chamber');
  assert(!rec.ocean && Math.abs(rec.lat) <= 90, 'impact record');
  assert(WINTER_DECAY ** 30 < 0.1, 'impact winter should fade within ~30 ticks');
});

test('meteors: random strikes follow meteorFrequency; frames, extra eras and strikes continue one world', () => {
  const params = { ...DEFAULT_PARAMS, seed: 5, eraCount: 3, meteorFrequency: 3 }; // the first 110 ticks
  const sim = new Simulation(params);
  const progress = [...(function* () {
    const g = sim.runSchedule(5);
    let r = g.next();
    while (!r.done) { yield r.value; r = g.next(); }
  })()];
  // Each era yields a frame every 5 ticks except on its last tick, then its era end.
  const eras = ERA_CONFIG.slice(0, params.eraCount);
  const expected = eras.reduce((k, e) => k + Math.ceil(e.ticks / 5), 0);
  assert(progress.length === expected, `got ${progress.length} progress yields, expected ${expected}`);
  assert(progress.filter((p) => p.final).length === 1 && progress[progress.length - 1].final, 'only the last yield is final');
  assert(progress.filter((p) => p.kind === 'era').length === eras.length, 'one end per era');
  console.log(`      random strikes in ${eras.reduce((k, e) => k + e.ticks, 0)} ticks at ×3: ${sim.impacts.length}`);
  assert(sim.impacts.length >= 1, 'frequent showers should strike at least once');

  const quiet = new Simulation({ ...params, meteorFrequency: 0 });
  for (const _ of quiet.runSchedule()) { /* run */ }
  assert(quiet.impacts.length === 0, 'meteorFrequency 0 means no strikes');

  const year = sim.state.simulationYear;
  for (const _ of sim.runEra(EXTRA_ERA, eras.length + 1)) { /* run */ }
  assert(sim.completedEras === eras.length + 1 && sim.state.simulationYear === year + EXTRA_ERA.ticks, 'extra era continues the clock');
  const n = sim.impacts.length;
  sim.strike('small');
  for (const _ of sim.runEra(AFTERMATH_ERA, eras.length + 2)) { /* run */ }
  assert(sim.impacts.length >= n + 1 && (sim.completedEras as number) === eras.length + 2, 'strike + aftermath');
  assert(sim.state.impactWinter < 1, 'impact winter fades during the aftermath');
});
