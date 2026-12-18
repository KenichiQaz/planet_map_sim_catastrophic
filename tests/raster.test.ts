import { test, assert } from './harness.ts';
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
