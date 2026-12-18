import { test, assert } from './harness.ts';
import { fullRun } from './full-run.ts';
import { ERA_CONFIG } from '../worker/pipeline.ts';

test('step10: pipeline completes all eras in order, under 60 s', () => {
  const { progress, ms, final } = fullRun();
  assert(progress.length === ERA_CONFIG.length, `got ${progress.length} progress messages`);
  progress.forEach((p, k) => {
    assert(p.era === k + 1 && p.totalEras === ERA_CONFIG.length, `era numbering at ${k}`);
    assert(p.eraName === ERA_CONFIG[k].name, `era name ${p.eraName}`);
  });
  for (const v of final.elevation) assert(Number.isFinite(v), 'non-finite elevation');
  const land = progress[progress.length - 1].stats.landFraction;
  console.log(`      ${(ms / 1000).toFixed(1)} s; land ${(land * 100).toFixed(1)}%; ` +
    progress.map((p) => `${p.era}:${p.stats.seaLevel.toFixed(0)}m`).join(' '));
  assert(ms < 60000, `took ${ms} ms`);
  assert(land > 0.2 && land < 0.5, `final land fraction ${land}`);
});

test('step8: peaks after river maturation ≥10% lower than after flood recession', () => {
  const { snapshots } = fullRun();
  const topMean = (k: number) => {
    const s = snapshots[k];
    // Datum elevation (the `elevation` field). Sea level falls between these eras,
    // so heights above sea would rise even as the rock erodes.
    const h = Array.from(s.elevation).sort((a, b) => b - a);
    return h.slice(0, 50).reduce((a, b) => a + b, 0) / 50;
  };
  // River maturation now spans two eras (river-maturation, valley-carving): compare its end.
  const at = (name: string) => ERA_CONFIG.findIndex((e) => e.name === name);
  const era3 = topMean(at('flood-recession'));
  const era6 = topMean(at('valley-carving'));
  console.log(`      top-50 peaks: flood recession ${era3.toFixed(0)} m → end of river maturation ${era6.toFixed(0)} m`);
  assert(era6 <= era3 * 0.9, `only ${(100 * (1 - era6 / era3)).toFixed(1)}% lower`);
});

test('review: slider extremes still leave a mappable world (20–70% land)', async () => {
  const { runSimulation } = await import('../worker/pipeline.ts');
  const { DEFAULT_PARAMS } = await import('../src/core/types.ts');
  const cases = [
    { subSurfaceWaterMultiplier: 2.0, canopyWaterMass: 0.3 },
    { subSurfaceWaterMultiplier: 0.5, canopyWaterMass: 0.0 },
    { tectonicSpeedMultiplier: 1 },
    { plateCount: 5 },
  ];
  const out: string[] = [];
  for (const c of cases) {
    const gen = runSimulation({ ...DEFAULT_PARAMS, seed: 42, axialTilt: 23.5, ...c });
    let r = gen.next();
    let land = 0;
    while (!r.done) { land = r.value.stats.landFraction; r = gen.next(r.value.state); }
    out.push(`${Object.entries(c).map(([k, v]) => `${k}=${v}`).join(',')}: ${(land * 100).toFixed(1)}%`);
    assert(land >= 0.2 && land <= 0.7, `${JSON.stringify(c)} → land ${(land * 100).toFixed(1)}%`);
  }
  console.log(`      ${out.join(' · ')}`);
});
