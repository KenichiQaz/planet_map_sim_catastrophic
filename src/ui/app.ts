// App shell: globe canvas, parameter panel, progress bar, export button.
// All worker communication lives here.

import { GlobeRenderer } from '../rendering/globe.ts';
import { exportMap, MAP_STYLES, MAP_WIDTH, type MapStyleId } from '../rendering/map2d.ts';
import { PROJECTIONS, getProjection, type ProjectionId } from '../rendering/projections.ts';
import { upsample, type Upsampled } from '../rendering/raster.ts';
import { IMPACT_SIZE_NAMES, type ImpactRecord, type ImpactSize } from '../core/impacts.ts';
import type { GlobeColorMode } from '../rendering/colors.ts';
import { subdivide, SIM_GRID_LEVEL } from '../core/icosphere.ts';
import { deserializeWorldState, serializeWorldState, cloneWorldState, type WorldState } from '../core/world.ts';
import type { SimParams } from '../core/types.ts';
import type { FromWorker, ToWorker } from '../../worker/protocol.ts';
import { buildParamsForm, getParams, setFormEnabled } from './params.ts';
import './styles.css';

const ERA_LABELS: Record<string, string> = {
  'catastrophe': 'Catastrophe',
  'rapid-tectonics': 'Rapid tectonics',
  'rift-widening': 'Rift widening',
  'flood-recession': 'Flood recession',
  'tectonic-slowdown': 'Tectonic slowdown',
  'tectonic-settling': 'Tectonic settling',
  'climate-lock': 'Climate lock',
  'river-maturation': 'River maturation',
  'valley-carving': 'Valley carving',
  'biome-assignment': 'Biome assignment',
  'deep-time': 'Deep time',
  'impact-aftermath': 'Impact aftermath',
};

/** Release label shown in the panel (package.json carries the semver form, 0.0.1-a). */
export const APP_VERSION = '0.0.1a';

const SIZE_LABELS: Record<ImpactSize, string> = { small: 'Small', large: 'Large', cataclysmic: 'Cataclysmic' };

function describeImpact(r: ImpactRecord): string {
  const lat = `${Math.abs(r.lat).toFixed(0)}°${r.lat >= 0 ? 'N' : 'S'}`;
  const lon = `${Math.abs(r.lon).toFixed(0)}°${r.lon >= 0 ? 'E' : 'W'}`;
  return `☄ ${SIZE_LABELS[r.size].toLowerCase()} meteor struck ${r.ocean ? 'the ocean' : 'land'} at ${lat} ${lon} (year ${r.year})`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export function downloadPNG(canvas: HTMLCanvasElement, filename: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }, 'image/png');
}

export function startApp(root: HTMLElement): void {
  const query = new URLSearchParams(location.search);

  // Globe (full viewport).
  const canvas = el('canvas', 'globe');
  root.append(canvas);
  const globe = new GlobeRenderer(canvas);
  globe.init(subdivide(SIM_GRID_LEVEL));
  const onResize = () => globe.resize(window.innerWidth, window.innerHeight);
  window.addEventListener('resize', onResize);
  onResize();

  // Parameter panel (top-left).
  const panel = el('aside', 'panel');
  const title = el('h1', '', 'Planet Simulator');
  title.append(el('span', 'version', ` v${APP_VERSION}`));
  panel.append(title);
  panel.append(el('p', 'sub', 'Canopy collapse · plate fracture · fountains of the deep'));
  const initial: Partial<SimParams> = {};
  if (query.has('seed')) initial.seed = Number(query.get('seed'));
  if (query.has('tilt')) initial.axialTilt = Number(query.get('tilt'));
  const form = buildParamsForm(panel, initial);

  const viewRow = el('label', 'row view-row');
  viewRow.append(el('span', 'name', 'Globe view'));
  const modeSelect = el('select');
  for (const m of ['elevation', 'biome', 'temperature', 'precipitation', 'plates'] as GlobeColorMode[]) {
    const o = el('option', '', m[0].toUpperCase() + m.slice(1));
    o.value = m;
    modeSelect.append(o);
  }
  modeSelect.addEventListener('change', () => globe.setMode(modeSelect.value as GlobeColorMode));
  viewRow.append(modeSelect);
  panel.append(viewRow);

  const exportBtn = el('button', 'primary export', 'Export map');
  exportBtn.type = 'button';
  exportBtn.disabled = true;
  panel.append(exportBtn);

  // After the run: keep the world going.
  const after = el('div', 'after-run');
  after.append(el('div', 'section-title', 'Keep the world going'));
  const extendBtn = el('button', 'secondary', 'Run another era');
  extendBtn.type = 'button';
  const meteorRow = el('div', 'meteor-row');
  const sizeSel = el('select');
  sizeSel.title = 'Meteor size';
  for (const sz of IMPACT_SIZE_NAMES) {
    const o = el('option', '', SIZE_LABELS[sz]);
    o.value = sz;
    sizeSel.append(o);
  }
  sizeSel.value = 'large';
  const aimBtn = el('button', 'secondary', 'Aim meteor');
  aimBtn.type = 'button';
  aimBtn.title = 'Then click the globe where it should strike';
  const randomBtn = el('button', 'secondary icon', '🎲');
  randomBtn.type = 'button';
  randomBtn.title = 'Strike a random spot';
  meteorRow.append(sizeSel, aimBtn, randomBtn);
  const hint = el('div', 'hint');
  after.append(extendBtn, meteorRow, hint);
  panel.append(after);
  root.append(panel);

  // Progress (bottom).
  const progress = el('footer', 'progress');
  const label = el('div', 'label', 'Pre-event world');
  const bar = el('div', 'bar');
  const fill = el('div', 'fill');
  bar.append(fill);
  const stats = el('div', 'stats');
  const events = el('div', 'events');
  progress.append(label, bar, stats, events);
  root.append(progress);

  // Map studio overlay: live preview with style, projection and title options.
  const overlay = el('div', 'overlay hidden');
  const sheet = el('div', 'sheet');
  const mapSlot = el('div', 'map-slot');
  const actions = el('div', 'actions');
  const select = <T extends string>(name: string, options: { id: T; label: string }[], initial: T) => {
    const wrap = el('label', 'studio-field');
    wrap.append(el('span', 'name', name));
    const sel = el('select');
    for (const o of options) {
      const opt = el('option', '', o.label);
      opt.value = o.id;
      sel.append(opt);
    }
    sel.value = initial;
    wrap.append(sel);
    return { wrap, sel };
  };
  const styleSel = select('Style', MAP_STYLES, (query.get('style') as MapStyleId) ?? 'parchment');
  const projSel = select('Projection', PROJECTIONS, (query.get('projection') as ProjectionId) ?? 'equirectangular');
  const titleWrap = el('label', 'studio-field studio-title');
  const titleOn = el('input');
  titleOn.type = 'checkbox';
  titleOn.checked = query.get('title') !== 'off';
  const titleText = el('input');
  titleText.type = 'text';
  titleText.placeholder = 'Map title';
  titleText.maxLength = 60;
  titleWrap.append(titleOn, el('span', 'name', 'Title'), titleText);
  const status = el('span', 'studio-status');
  const dl = el('button', 'primary', 'Download PNG');
  const close = el('button', '', 'Close');
  actions.append(styleSel.wrap, projSel.wrap, titleWrap, status, dl, close);
  sheet.append(mapSlot, actions);
  overlay.append(sheet);
  root.append(overlay);
  close.addEventListener('click', () => overlay.classList.add('hidden'));

  // Worker.
  const worker = new Worker(new URL('../../worker/sim-worker.ts', import.meta.url), { type: 'module' });
  const send = (msg: ToWorker, transfer: Transferable[] = []) => worker.postMessage(msg, transfer);
  let running = false;
  let finalState: WorldState | null = null;
  let runParams: SimParams | null = null;
  let studioUp: { state: WorldState; up: Upsampled } | null = null;
  let previewToken = 0;

  const requestPreview = () => {
    if (running) return;
    send({ type: 'preview', params: getParams(form) });
  };

  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const msg = e.data;
    if (msg.type === 'preview') {
      if (running) return;
      globe.update(deserializeWorldState(msg.state));
      label.textContent = 'Pre-event world — supercontinent under the canopy';
      return;
    }
    if (msg.type === 'impact') {
      events.textContent = describeImpact(msg.record);
      return;
    }
    if (msg.type === 'progress') {
      const state = deserializeWorldState(msg.state);
      // Index of the era in progress (a finished era reports itself as completed).
      const current = msg.kind === 'era' ? msg.era - 1 : msg.era;
      const frac = (current + msg.eraTick / msg.eraTicks) / msg.totalEras;
      fill.style.width = `${Math.min(100, frac * 100)}%`;
      label.textContent = `Era ${current + 1}/${msg.totalEras} · ${ERA_LABELS[msg.eraName] ?? msg.eraName}`;
      const s = msg.stats;
      stats.textContent =
        `sea level ${s.seaLevel.toFixed(0)} m · land ${(s.landFraction * 100).toFixed(1)}% · ` +
        `highest peak ${s.maxElevation.toFixed(0)} m · eruptions ${s.eruptions}` +
        (s.impacts ? ` · meteors ${s.impacts}` : '') +
        ` · ${(s.elapsedMs / 1000).toFixed(1)} s`;
      if (msg.newImpacts.length) events.textContent = msg.newImpacts.map(describeImpact).join(' · ');
      if (!msg.final) {
        // Keep a copy for re-coloring, then hand the buffers back (ping/pong).
        globe.update(cloneWorldState(state));
        const { data, transfer } = serializeWorldState(state);
        send({ type: 'resume', state: data }, transfer);
      } else {
        globe.update(state);
        finalState = state;
        if (modeSelect.value === 'elevation' && msg.eraName === 'biome-assignment') {
          modeSelect.value = 'biome';
          globe.setMode('biome');
        }
      }
      return;
    }
    if (msg.type === 'done') {
      running = false;
      setFormEnabled(form, true);
      setAfterRunEnabled(!!finalState);
      label.textContent += ` · finished in ${(msg.elapsedMs / 1000).toFixed(1)} s`;
      const auto = query.get('impact') as ImpactSize | null;
      if (auto && IMPACT_SIZE_NAMES.includes(auto) && !autoImpactDone) {
        autoImpactDone = true;
        continueWith('impact', auto);
      } else if (query.has('export')) openStudio();
      return;
    }
    if (msg.type === 'error') {
      running = false;
      setFormEnabled(form, true);
      setAfterRunEnabled(!!finalState);
      label.textContent = 'Simulation failed';
      stats.textContent = msg.message.split('\n')[0];
      console.error(msg.message);
    }
  };
  worker.onerror = (e) => {
    running = false;
    setFormEnabled(form, true);
    setAfterRunEnabled(!!finalState);
    label.textContent = 'Worker error';
    stats.textContent = e.message;
  };

  let autoImpactDone = false;
  const setAfterRunEnabled = (on: boolean) => {
    for (const c of [exportBtn, extendBtn, sizeSel, aimBtn, randomBtn]) c.disabled = !on;
    if (!on) cancelAim();
  };
  const cancelAim = () => {
    globe.onPick = null;
    canvas.classList.remove('aiming');
    aimBtn.classList.remove('armed');
    hint.textContent = '';
  };

  /** Hand the finished world back to the worker for another era or a meteor strike. */
  const continueWith = (kind: 'extend' | 'impact', size?: ImpactSize, at?: [number, number, number]) => {
    if (running || !finalState) return;
    const state = finalState;
    // The globe keeps its own copy: the buffers are about to be transferred away.
    globe.update(cloneWorldState(state));
    finalState = null;
    running = true;
    setFormEnabled(form, false);
    setAfterRunEnabled(false);
    events.textContent = '';
    const { data, transfer } = serializeWorldState(state);
    if (kind === 'extend') send({ type: 'extend', state: data }, transfer);
    else send({ type: 'impact', state: data, size: size ?? 'large', at }, transfer);
  };
  extendBtn.addEventListener('click', () => continueWith('extend'));
  randomBtn.addEventListener('click', () => continueWith('impact', sizeSel.value as ImpactSize));
  aimBtn.addEventListener('click', () => {
    if (globe.onPick) { cancelAim(); return; }
    globe.onPick = (p) => {
      cancelAim();
      continueWith('impact', sizeSel.value as ImpactSize, p);
    };
    canvas.classList.add('aiming');
    aimBtn.classList.add('armed');
    hint.textContent = 'Click the globe where the meteor should strike (Esc to cancel)';
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && globe.onPick) cancelAim();
  });

  const start = () => {
    if (running) return;
    runParams = getParams(form);
    running = true;
    finalState = null;
    setAfterRunEnabled(false);
    setFormEnabled(form, false);
    fill.style.width = '0%';
    label.textContent = `Era 1/${runParams.eraCount} · The canopy breaks…`;
    stats.textContent = '';
    events.textContent = '';
    if (modeSelect.value === 'biome') {
      modeSelect.value = 'elevation';
      globe.setMode('elevation');
    }
    send({ type: 'start', params: runParams });
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    start();
  });

  let previewTimer = 0;
  form.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name !== 'seed' && t.name !== 'subSurfaceWaterMultiplier') return;
    clearTimeout(previewTimer);
    previewTimer = window.setTimeout(requestPreview, 200);
  });

  const PREVIEW_WIDTH = 1200;
  const studioOptions = () => ({
    style: styleSel.sel.value as MapStyleId,
    projection: projSel.sel.value as ProjectionId,
    title: titleOn.checked ? titleText.value.trim() || null : null,
  });
  const upsampledFor = (state: WorldState) => {
    if (studioUp?.state !== state) studioUp = { state, up: upsample(state) };
    return studioUp.up;
  };
  const setStudioBusy = (busy: boolean) => {
    for (const c of [styleSel.sel, projSel.sel, titleOn, titleText, dl]) c.disabled = busy;
  };

  // Re-render the preview; a newer request supersedes an older one.
  const renderPreview = async () => {
    if (!finalState) return;
    const token = ++previewToken;
    const state = finalState;
    status.textContent = 'Rendering preview…';
    try {
      const map = await exportMap(state, { ...studioOptions(), width: PREVIEW_WIDTH, upsampled: upsampledFor(state) });
      if (token !== previewToken) return;
      mapSlot.replaceChildren(map);
      const proj = getProjection(projSel.sel.value);
      status.textContent = `Preview · download is ${MAP_WIDTH}×${Math.round(MAP_WIDTH / proj.aspect)}`;
    } catch (err) {
      console.error(err);
      status.textContent = `Preview failed: ${(err as Error).message}`;
    }
  };

  const openStudio = () => {
    if (!finalState || !runParams) return;
    if (!titleText.value) titleText.value = `Planet ${runParams.seed}`;
    overlay.classList.remove('hidden');
    void renderPreview();
  };
  exportBtn.addEventListener('click', openStudio);
  for (const c of [styleSel.sel, projSel.sel, titleOn]) c.addEventListener('change', () => void renderPreview());
  let titleTimer = 0;
  titleText.addEventListener('input', () => {
    clearTimeout(titleTimer);
    titleTimer = window.setTimeout(() => void renderPreview(), 300);
  });

  dl.addEventListener('click', async () => {
    if (!finalState || !runParams) return;
    const state = finalState;
    const seed = runParams.seed;
    setStudioBusy(true);
    try {
      const o = studioOptions();
      const map = await exportMap(state, {
        ...o,
        upsampled: upsampledFor(state),
        onStage: (st) => { status.textContent = `${st}…`; },
      });
      downloadPNG(map, `planet-${seed}-${o.style}-${o.projection}.png`);
      status.textContent = `Saved ${map.width}×${map.height}`;
    } catch (err) {
      console.error(err);
      status.textContent = `Export failed: ${(err as Error).message}`;
    } finally {
      setStudioBusy(false);
    }
  });

  Object.assign(window, { __globe: globe });
  setAfterRunEnabled(false);
  requestPreview();
  if (query.has('run')) start();
}
