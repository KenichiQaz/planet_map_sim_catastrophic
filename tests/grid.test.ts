import { test, assert } from './harness.ts';
import { subdivide, nearestCell, cellCountForLevel } from '../src/core/icosphere.ts';
import { createWorldState, cloneWorldState } from '../src/core/world.ts';

test('step1: subdivide(5) has ~10k cells with 5 or 6 neighbors', () => {
  const g = subdivide(5);
  assert(g.cellCount === 10242, `cellCount ${g.cellCount}`);
  let fives = 0;
  for (let i = 0; i < g.cellCount; i++) {
    const n = g.neighbors[i].length;
    assert(n === 5 || n === 6, `cell ${i} has ${n} neighbors`);
    if (n === 5) fives++;
  }
  assert(fives === 12, `expected 12 pentagons, got ${fives}`);
  assert(g.faces.length / 3 === 20480, `faces ${g.faces.length / 3}`);
});

test('step1: no duplicate positions; all on unit sphere', () => {
  const g = subdivide(5);
  const p = g.positions;
  const seen = new Set<string>();
  for (let i = 0; i < g.cellCount; i++) {
    const len = Math.hypot(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    assert(Math.abs(len - 1) < 1e-5, `cell ${i} length ${len}`);
    const key = `${Math.round(p[i * 3] * 1e4)},${Math.round(p[i * 3 + 1] * 1e4)},${Math.round(p[i * 3 + 2] * 1e4)}`;
    assert(!seen.has(key), `duplicate position at ${i}`);
    seen.add(key);
  }
});

test('step1: neighbor relation is symmetric', () => {
  const g = subdivide(5);
  for (let i = 0; i < g.cellCount; i++) {
    for (const j of g.neighbors[i]) assert(g.neighbors[j].includes(i), `${i}->${j} not symmetric`);
  }
});

test('step1: memoized and level-prefix stable (level 5 ⊂ level 7)', () => {
  assert(subdivide(5) === subdivide(5), 'memoization');
  const g5 = subdivide(5);
  const g7 = subdivide(7);
  assert(g7.cellCount === cellCountForLevel(7), 'level 7 count');
  for (let i = 0; i < g5.cellCount * 3; i++) {
    assert(Math.abs(g5.positions[i] - g7.positions[i]) < 1e-6, `prefix mismatch at ${i}`);
  }
});

test('step1: nearestCell greedy walk matches brute force', () => {
  const g = subdivide(5);
  for (let t = 0; t < 200; t++) {
    const z = Math.cos(t * 1.7) * 0.99;
    const a = t * 2.39996;
    const r = Math.sqrt(1 - z * z);
    const x = r * Math.cos(a);
    const y = z;
    const w = r * Math.sin(a);
    let best = -2;
    let bi = -1;
    for (let i = 0; i < g.cellCount; i++) {
      const d = g.positions[i * 3] * x + g.positions[i * 3 + 1] * y + g.positions[i * 3 + 2] * w;
      if (d > best) { best = d; bi = i; }
    }
    const found = nearestCell(g, x, y, w, (t * 7919) % g.cellCount);
    assert(found === bi, `walk ${found} vs brute ${bi}`);
  }
});

test('step1: world state buffers are typed arrays and clone deeply', () => {
  const s = createWorldState(subdivide(5));
  assert(s.elevation instanceof Float32Array && s.elevation.length === 10242, 'elevation buffer');
  s.elevation[0] = 5;
  const c = cloneWorldState(s);
  c.elevation[0] = 9;
  assert(s.elevation[0] === 5, 'clone shares memory');
});
