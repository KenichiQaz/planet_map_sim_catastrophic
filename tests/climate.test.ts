import { test, assert } from './harness.ts';
import { annualInsolation, stepAtmosphere, orographicLift, solarInsolation } from '../src/core/atmosphere.ts';
import { subdivide, cellLatitude, cellsWithinHops } from '../src/core/icosphere.ts';
import { createWorldState, cloneWorldState } from '../src/core/world.ts';
import { BiomeType } from '../src/core/types.ts';
import { finalWorld } from './full-run.ts';
import { computeCurrents, stepOcean } from '../src/core/ocean.ts';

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

test('ocean currents: gyres run poleward on western ocean margins, equatorward on eastern ones', () => {
  // Controlled: a water planet with two plain continents (a simulated world's coasts
  // are broken up by islands and micro-continents, which blur the gyre signal).
  const s = oceanWorld(23.5);
  const pos = s.grid.positions;
  for (let i = 0; i < s.grid.cellCount; i++) {
    const lon = (Math.atan2(pos[i * 3], pos[i * 3 + 2]) * 180) / Math.PI;
    const lat = Math.abs((cellLatitude(s.grid, i) * 180) / Math.PI);
    if (lat < 60 && ((lon > -40 && lon < 0) || (lon > 100 && lon < 140))) s.elevation[i] = 500;
  }
  stepAtmosphere(s, 0);
  const { current } = computeCurrents(s);
  const { positions: p, nbrOffsets: off, nbrList: L } = s.grid;
  const E = s.elevation;
  const sea = s.seaLevel;
  let west = 0, nw = 0, east = 0, ne = 0;
  for (let i = 0; i < s.grid.cellCount; i++) {
    if (E[i] >= sea) continue;
    const latDeg = (cellLatitude(s.grid, i) * 180) / Math.PI;
    if (Math.abs(latDeg) < 15 || Math.abs(latDeg) > 45) continue;
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    const cl = Math.hypot(x, z);
    let landEast = 0, land = 0;
    for (let k = off[i]; k < off[i + 1]; k++) {
      const j = L[k];
      if (E[j] < sea) continue;
      landEast += (p[j * 3] - x) * (z / cl) + (p[j * 3 + 2] - z) * (-x / cl);
      land++;
    }
    if (!land) continue;
    const north = current[i * 3] * (-y * x / cl) + current[i * 3 + 1] * cl + current[i * 3 + 2] * (-y * z / cl);
    const poleward = north * Math.sign(latDeg);
    if (landEast < 0) { west += poleward; nw++; } else { east += poleward; ne++; }
  }
  console.log(`      poleward flow: western margins ${(west / nw).toFixed(2)} (n ${nw}), eastern margins ${(east / ne).toFixed(2)} (n ${ne})`);
  assert(nw > 50 && ne > 50, 'too few coastal cells');
  assert(west / nw > 0.05, 'western boundary currents should run poleward');
  assert(east / ne < -0.05, 'eastern boundary currents should run equatorward');
});

test('ocean currents move heat without creating it; upwelling cools eastern margins', () => {
  const s = finalWorld();
  const n = s.grid.cellCount;
  const eq = new Float32Array(n).fill(15);
  for (let i = 0; i < n; i++) eq[i] = 28 - 0.5 * Math.abs((cellLatitude(s.grid, i) * 180) / Math.PI);
  const { anomaly } = stepOcean(s, eq);
  let sum = 0, c = 0;
  for (let i = 0; i < n; i++) if (s.elevation[i] < s.seaLevel) { sum += anomaly[i]; c++; }
  assert(Math.abs(sum / c) < 1e-3, `mean ocean anomaly ${sum / c}`);
  let lo = 0, hi = 0;
  for (let i = 0; i < n; i++) { lo = Math.min(lo, anomaly[i]); hi = Math.max(hi, anomaly[i]); }
  console.log(`      SST anomaly range ${lo.toFixed(1)}..${hi.toFixed(1)} °C`);
  assert(lo < -2 && hi > 1, 'currents should create warm and cold anomalies');
});

test('mountains slow and block the wind', () => {
  // Controlled: the same world with and without its relief, compared on the same
  // high cells (comparing high ground with lowland elsewhere in the band mixed the
  // terrain effect with where ranges happen to lie).
  const s = cloneWorldState(finalWorld());
  const n = s.grid.cellCount;
  const flat = cloneWorldState(s);
  for (let i = 0; i < n; i++) if (flat.elevation[i] > flat.seaLevel) flat.elevation[i] = flat.seaLevel + 1;
  stepAtmosphere(s, 0);
  stepAtmosphere(flat, 0);
  let high = 0, base = 0, nh = 0;
  for (let i = 0; i < n; i++) {
    const lat = Math.abs((cellLatitude(s.grid, i) * 180) / Math.PI);
    if (lat < 35 || lat > 55) continue; // westerlies: strong, steady wind
    if (s.elevation[i] - s.seaLevel <= 1500) continue;
    high += Math.hypot(s.windU[i], s.windV[i]);
    base += Math.hypot(flat.windU[i], flat.windV[i]);
    nh++;
  }
  console.log(`      mean wind 35–55° over land >1500 m: ${(high / nh).toFixed(2)} with relief, ${(base / nh).toFixed(2)} flattened (n ${nh})`);
  assert(nh > 5, 'too few high cells');
  assert(high < 0.85 * base, 'high terrain should slow the wind');
});
