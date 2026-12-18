import { test, assert } from './harness.ts';
import { annualInsolation, stepAtmosphere, orographicLift, solarInsolation } from '../src/core/atmosphere.ts';
import { subdivide, cellLatitude, cellsWithinHops } from '../src/core/icosphere.ts';
import { createWorldState } from '../src/core/world.ts';
import { BiomeType } from '../src/core/types.ts';
import { finalWorld } from './full-run.ts';

function oceanWorld(tilt: number) {
  const s = createWorldState(subdivide(5));
  s.elevation.fill(-3000);
  s.seaLevel = 0;
  s.axialTilt = tilt;
  s.canopyActive = false;
  s.canopyCollapseProgress = 1;
  s.eraIndex = 5;
  s.humidity.fill(0.5);
  stepAtmosphere(s, 0);
  return s;
}

function bandMeans(s: ReturnType<typeof oceanWorld>) {
  let n = 0, nc = 0, so = 0, sc = 0, eq = 0, ec = 0, pole = 0, pc = 0;
  for (let i = 0; i < s.grid.cellCount; i++) {
    const lat = (cellLatitude(s.grid, i) * 180) / Math.PI;
    const t = s.temperature[i];
    if (lat > 20 && lat < 70) { n += t; nc++; }
    if (lat < -20 && lat > -70) { so += t; sc++; }
    if (Math.abs(lat) < 10) { eq += t; ec++; }
    if (Math.abs(lat) > 75) { pole += t; pc++; }
  }
  return { north: n / nc, south: so / sc, equator: eq / ec, pole: pole / pc };
}

test('step9: tilt 0 → temperature symmetric about the equator', () => {
  for (const lat of [0.2, 0.7, 1.2]) {
    assert(Math.abs(annualInsolation(lat, 0) - annualInsolation(-lat, 0)) < 1e-6, 'insolation asymmetric');
  }
  const b = bandMeans(oceanWorld(0));
  console.log(`      tilt 0: N ${b.north.toFixed(2)} S ${b.south.toFixed(2)} eq ${b.equator.toFixed(1)} pole ${b.pole.toFixed(1)}`);
  assert(Math.abs(b.north - b.south) < 0.5, `N ${b.north} vs S ${b.south}`);
});

test('step9: tilt 23.5 → poles cooler than equator; noon formula sane', () => {
  const b = bandMeans(oceanWorld(23.5));
  console.log(`      tilt 23.5: eq ${b.equator.toFixed(1)}°C pole ${b.pole.toFixed(1)}°C`);
  assert(b.pole < b.equator - 20, `pole ${b.pole} vs equator ${b.equator}`);
  assert(Math.abs(solarInsolation(0, 0, 0) - 1361) < 1e-6, 'noon insolation at equator equinox');
});

test('step9: windward slopes wetter than lee; deserts in rain shadows', () => {
  const s = finalWorld();
  let wSum = 0, wN = 0, lSum = 0, lN = 0;
  for (let i = 0; i < s.grid.cellCount; i++) {
    if (s.elevation[i] < s.seaLevel) continue;
    const lift = orographicLift(s, i);
    if (lift > 0.2) { wSum += s.precipitation[i]; wN++; }
    else if (lift < -0.2) { lSum += s.precipitation[i]; lN++; }
  }
  // Deserts with a mountain (≥1500 m above sea) within 3 hops upwind.
  let shadowDeserts = 0;
  const near: number[] = [];
  for (let i = 0; i < s.grid.cellCount; i++) {
    const b = s.biome[i];
    if (b !== BiomeType.HotDesert && b !== BiomeType.ColdDesert) continue;
    cellsWithinHops(s.grid, i, 3, near);
    if (near.some((j) => s.elevation[j] - s.seaLevel > 1500 && orographicLift(s, j) > -0.05)) shadowDeserts++;
  }
  console.log(`      windward ${(wSum / wN).toFixed(3)} (${wN}) vs leeward ${(lSum / lN).toFixed(3)} (${lN}); rain-shadow deserts ${shadowDeserts}`);
  assert(wN > 10 && lN > 10, 'not enough relief to compare');
  assert(wSum / wN > lSum / lN, 'windward not wetter than leeward');
  assert(shadowDeserts > 0, 'no rain-shadow deserts');
});
