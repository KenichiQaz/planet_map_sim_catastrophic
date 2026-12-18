// Parameter form: pure DOM building + validation. No worker or simulation access.

import { DEFAULT_PARAMS, type SimParams } from '../core/types.ts';

interface RangeSpec {
  key: Exclude<keyof SimParams, 'seed' | 'eraCount'>;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format: (v: number) => string;
}

const RANGES: RangeSpec[] = [
  { key: 'axialTilt', label: 'Axial tilt', min: 0, max: 90, step: 0.5, value: 0, format: (v) => `${v.toFixed(1)}°` },
  { key: 'plateCount', label: 'Major plates', min: 5, max: 25, step: 1, value: 12, format: (v) => `${v}` },
  {
    key: 'subSurfaceWaterMultiplier',
    label: 'Subsurface water',
    min: 0.5,
    max: 2,
    step: 0.1,
    value: 1,
    format: (v) => `×${v.toFixed(1)}`,
  },
  { key: 'canopyWaterMass', label: 'Canopy water', min: 0, max: 0.3, step: 0.01, value: 0.15, format: (v) => v.toFixed(2) },
  { key: 'tectonicSpeedMultiplier', label: 'Tectonic speed', min: 1, max: 100, step: 1, value: 50, format: (v) => `${v}` },
  { key: 'meteorFrequency', label: 'Meteor showers', min: 0, max: 3, step: 0.5, value: 1, format: (v) => (v === 0 ? 'off' : `×${v.toFixed(1)}`) },
];

/** A random seed for the dice button: 0–999 999, easy to read and share. */
export function randomSeed(): number {
  const v = new Uint32Array(1);
  crypto.getRandomValues(v);
  return v[0] % 1_000_000;
}

export function buildParamsForm(container: HTMLElement, initial: Partial<SimParams> = {}): HTMLFormElement {
  const form = document.createElement('form');
  form.className = 'params';
  form.noValidate = true;

  const seedRow = document.createElement('label');
  seedRow.className = 'row seed-row';
  seedRow.innerHTML = '<span class="name">Seed</span>';
  const seed = document.createElement('input');
  seed.type = 'number';
  seed.name = 'seed';
  seed.min = '0';
  seed.step = '1';
  seed.value = String(initial.seed ?? randomSeed());
  const dice = document.createElement('button');
  dice.type = 'button';
  dice.className = 'dice';
  dice.title = 'Random seed';
  dice.textContent = '⚄';
  dice.addEventListener('click', () => {
    seed.value = String(randomSeed());
    seed.dispatchEvent(new Event('change', { bubbles: true }));
  });
  seedRow.append(seed, dice);
  form.append(seedRow);

  for (const spec of RANGES) {
    const row = document.createElement('label');
    row.className = 'row';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = spec.label;
    const value = document.createElement('output');
    const input = document.createElement('input');
    input.type = 'range';
    input.name = spec.key;
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = String(spec.step);
    input.value = String(initial[spec.key] ?? spec.value);
    const sync = () => {
      value.textContent = spec.format(Number(input.value));
    };
    input.addEventListener('input', sync);
    sync();
    row.append(name, value, input);
    form.append(row);
  }

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'primary';
  submit.textContent = 'Run simulation';
  form.append(submit);
  container.append(form);
  return form;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function getParams(form: HTMLFormElement): SimParams {
  const data = new FormData(form);
  const num = (k: string, fallback: number) => {
    const v = Number(data.get(k));
    return Number.isFinite(v) ? v : fallback;
  };
  const params: SimParams = { ...DEFAULT_PARAMS };
  params.seed = Math.floor(clamp(num('seed', DEFAULT_PARAMS.seed), 0, 2147483647));
  for (const spec of RANGES) params[spec.key] = clamp(num(spec.key, spec.value), spec.min, spec.max);
  params.plateCount = Math.round(params.plateCount);
  return params;
}

/** Enable/disable every control in the form. */
export function setFormEnabled(form: HTMLFormElement, enabled: boolean): void {
  for (const el of Array.from(form.elements)) (el as HTMLInputElement).disabled = !enabled;
}
