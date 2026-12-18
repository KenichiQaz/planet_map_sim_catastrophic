import { test, assert } from './harness.ts';
import { PROJECTIONS } from '../src/rendering/projections.ts';
import { finalWorld } from './full-run.ts';
import { upsample, rasterize } from '../src/rendering/raster.ts';
import { landFraction } from '../src/core/world.ts';

test('step11: level-7 upsample + 2048×1024 raster preserve land and biomes', () => {
  const s = finalWorld();
  const t0 = performance.now();
  const up = upsample(s);
  assert(up.grid.cellCount === 163842, `level-7 cells ${up.grid.cellCount}`);
  const r = rasterize(s, up, 2048, 1024);
  const ms = performance.now() - t0;
  let land = 0;
  const biomes = new Map<number, number>();
  for (let i = 0; i < r.elevation.length; i++) {
    if (r.elevation[i] >= r.seaLevel) {
      land++;
      biomes.set(r.biome[i], (biomes.get(r.biome[i]) ?? 0) + 1);
    }
  }
  // Equirectangular over-weights the poles, so compare loosely.
  const rasterLand = land / r.elevation.length;
  const significant = [...biomes.entries()].filter(([b, c]) => b >= 0 && c > land * 0.01).length;
  console.log(`      ${ms.toFixed(0)} ms; land: sim ${(landFraction(s) * 100).toFixed(1)}% raster ${(rasterLand * 100).toFixed(1)}%; biomes ≥1% of land: ${significant}`);
  assert(Math.abs(rasterLand - landFraction(s)) < 0.12, 'raster land fraction diverges from simulation');
  assert(significant >= 4, `only ${significant} biome regions`);
  assert(![...biomes.keys()].includes(-1) || (biomes.get(-1) ?? 0) < land * 0.01, 'land pixels without biome');
});

test('projections: inverse and forward agree, and outlines bound the map', () => {
  const ll = new Float64Array(2);
  for (const p of PROJECTIONS) {
    let inside = 0;
    let worst = 0;
    for (let v = 0.01; v < 1; v += 0.037) {
      for (let u = 0.01; u < 1; u += 0.029) {
        if (!p.inverse(u, v, ll)) continue;
        inside++;
        assert(Math.abs(ll[0]) <= Math.PI / 2 + 1e-9 && Math.abs(ll[1]) <= Math.PI + 1e-9, `${p.id}: lat/lon out of range`);
        const q = p.forward(ll[0], ll[1]);
        assert(q !== null, `${p.id}: forward hid an inside point`);
        worst = Math.max(worst, Math.hypot(q![0] - u, q![1] - v));
      }
    }
    assert(inside > 200, `${p.id}: only ${inside} inside samples`);
    assert(worst < 1e-6, `${p.id}: round trip error ${worst}`);
  }
});
