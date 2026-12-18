// Minimal test harness for Node's native TypeScript stripping (no deps).

type TestFn = () => void | Promise<void>;
const tests: { name: string; fn: TestFn }[] = [];

export function test(name: string, fn: TestFn): void {
  tests.push({ name, fn });
}

export function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

export async function runAll(filter?: string): Promise<boolean> {
  let failed = 0;
  let ran = 0;
  for (const t of tests) {
    if (filter && !t.name.toLowerCase().includes(filter.toLowerCase())) continue;
    ran++;
    const t0 = performance.now();
    try {
      await t.fn();
      console.log(`  ✓ ${t.name} (${(performance.now() - t0).toFixed(0)} ms)`);
    } catch (e) {
      failed++;
      console.log(`  ✗ ${t.name}\n      ${(e as Error).message}`);
    }
  }
  console.log(`\n${ran - failed}/${ran} passed`);
  return failed === 0;
}
