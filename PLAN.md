# Planet Simulator — AI Build Plan

> 2026-12-18

This plan builds a browser-based planet simulator that runs a catastrophic geological event — canopy collapse, plate fracture, subterranean water release — and exports a styled 2D fantasy map. Each step is a self-contained unit an AI agent can execute sequentially: read the AGENTS.md chain, implement, verify, update contracts, then proceed.

**Stack:** TypeScript · Vite · WebGL2 (raw, no Three.js) · Canvas 2D for map export · Web Worker for simulation

**Grid:** Adaptive icosphere — level 5 (~10k cells) for simulation, level 7 (~163k) reprojected to 2048×1024 for export

**Output:** Single 2D fantasy map PNG with elevation, biomes, rivers, hachure mountains, and parchment styling

**How to use this plan:**
1. Before touching any file, read every AGENTS.md from the repo root down to the target directory.
2. Complete the step's actions in order.
3. Run the verification check before marking the step done.
4. Update affected AGENTS.md files to reflect any deviations.
5. Never skip a step — each one is a dependency for the next.

---

## Step 0 — Bootstrap DOX Tree

Create the full project skeleton and all AGENTS.md contracts before writing any simulation code.

**Actions:**
1. Create directories: `src/{core,generation,rendering,ui}` `worker` `public` `assets`
2. Initialize Vite TypeScript project (use a path without spaces if on iCloud — scaffold in `/tmp` then copy)
3. Install deps: `npm install` — no additional packages needed beyond Vite
4. Create root `AGENTS.md` with the content below
5. Create child `AGENTS.md` in each of: `src/core/` `src/generation/` `src/rendering/` `src/ui/` `worker/`

**Root AGENTS.md content:**
```
Purpose: Planet simulator that runs a catastrophic geological event and exports a 2D fantasy map.
Stack: TypeScript, Vite, WebGL2 (raw), Canvas 2D for final map export.
Global contracts:
  - All simulation logic runs in worker/sim-worker.ts (never on main thread)
  - Grid is always an icosphere; never use lat/lon arrays directly
  - Axial tilt is a first-class parameter passed through every climate calculation
  - No external simulation libraries; all physics is hand-written
  - Each module exports pure functions or classes with no side effects
Child DOX Index:
  - src/core/        AGENTS.md  — grid, world state, shared types
  - src/generation/  AGENTS.md  — procedural world creation
  - src/rendering/   AGENTS.md  — WebGL preview + 2D map export
  - src/ui/          AGENTS.md  — parameter panel, app shell
  - worker/          AGENTS.md  — simulation pipeline orchestration
```

**Child AGENTS.md stubs** — each file starts with `Purpose:`, `Ownership:`, `Local contracts:`, and `Child DOX Index:` headers. Full contracts are defined in the step that builds that module.

**Verification:** `find . -name AGENTS.md` returns 6 files. `npm run dev` starts on localhost without error.

---

## Step 1 — Icosphere Grid

All simulation data lives on an icosphere. This step defines the grid geometry and the world state buffer that every other module reads and writes.

**AGENTS.md for `src/core/`:**
```
Purpose: Shared grid geometry, world state buffer, and TypeScript types used by all modules.
Ownership: All modules import from core; nothing in core imports from siblings.
Local contracts:
  - IcoGrid is the only grid type; expose subdivide(level: number) => IcoGrid
  - WorldCell data is TypedArray-backed for cache efficiency (no object arrays)
  - Level 5 = ~10k cells (simulation), level 7 = ~163k cells (export)
  - neighbors array: each cell index maps to 5 or 6 neighbor indices
```

**Files to create:**

`src/core/icosphere.ts`
- Start from 12-vertex base icosahedron (hardcode the golden-ratio vertices)
- `subdivide(level)`: split each triangle edge at its midpoint, normalize to unit sphere, deduplicate vertices
- Return `IcoGrid { positions: Float32Array, neighbors: Uint32Array[], cellCount: number }`
- Memoize by level — grid geometry never changes at runtime

`src/core/world.ts`
- `WorldCell` is not a class — it is a column-oriented set of `Float32Array` buffers, one per attribute
- Attributes: `elevation` `plateId` `rockType` `waterDepth` `subsurfacePressure` `temperature` `humidity` `sediment` `flowAccumulation`
- `WorldState`: holds the grid + all cell arrays + global scalars (`seaLevel`, `axialTilt`, `simulationYear`, `totalWaterVolume`)
- Expose `createWorldState(grid: IcoGrid): WorldState` and `cloneWorldState(s: WorldState): WorldState`

`src/core/types.ts`
- Enums: `RockType` (Continental = 0, Oceanic = 1, Sedimentary = 2)
- `BiomeType` (12 Whittaker biomes)
- `BoundaryType` (Convergent, Divergent, Transform)
- `SimParams` interface: `{ seed, axialTilt, plateCount, subSurfaceWaterMultiplier, canopyWaterMass, tectonicSpeedMultiplier, eraCount }`

**Verification:** Unit test — `subdivide(5)` produces ~10k cells; every cell has exactly 5 or 6 neighbors; no duplicate positions (within floating-point epsilon).

---

## Step 2 — WebGL Preview Renderer

Before any simulation logic exists, establish visual feedback. The globe renderer shows elevation on a rotating sphere and updates live as the worker posts progress.

**AGENTS.md for `src/rendering/`:**
```
Purpose: Two renderers — WebGL2 globe for live simulation preview, Canvas 2D for final map export.
Ownership: Pure consumers of WorldState. No simulation logic here.
Local contracts:
  - GlobeRenderer.update(state) re-uploads color buffer only; geometry never rebuilds at runtime
  - MapExporter.export(state) returns Promise<HTMLCanvasElement> at 2048x1024
  - Shaders are embedded as template literal strings in shaders.ts; no external .glsl files
```

**Files to create:**

`src/rendering/shaders.ts`
- Vertex shader: takes `position` (vec3 on unit sphere) and `color` (vec3) attributes; applies MVP matrix; outputs `vColor`
- Fragment shader: outputs `vColor` directly (no lighting initially)
- Export as `VERTEX_SRC` and `FRAGMENT_SRC` string constants

`src/rendering/globe.ts`
- `GlobeRenderer` class takes a `<canvas>` element, initializes WebGL2 context
- `init(grid: IcoGrid)`: upload icosphere positions as vertex buffer; build index buffer from triangle faces
- `update(state: WorldState)`: map elevation to color (`< 0` = ocean blue gradient, `0–1000m` = green, `1000–3000m` = brown, `>3000m` = white); upload color buffer via `bufferSubData`
- Rotation: uniform `uRotation` (mat4); mouse drag increments yaw; `requestAnimationFrame` loop
- `resize(w, h)`: update viewport and projection matrix

**Verification:** `npm run dev` shows a rotating colored sphere. Opening browser console and calling `window.__globe.update(state)` with modified elevations visibly changes colors within one frame.

---

## Step 3 — Initial World Generation

Procedurally build the pre-event world: a single supercontinent with gentle relief, shallow surrounding ocean, and pressurized subterranean water beneath the continental interior.

**AGENTS.md for `src/generation/`:**
```
Purpose: Build the pre-event world state from a seed and SimParams.
Ownership: Reads from src/core only. Called once at simulation start.
Local contracts:
  - All generators are pure functions: (seed, params, grid) => WorldState mutations
  - All randomness goes through seeded mulberry32 PRNG; no Math.random()
  - Output invariants: single landmass covering 55-65% of cells; max elevation < 600m;
    avg ocean depth < 300m; subsurfacePressure > 0 only under continental cells
```

**Files to create:**

`src/generation/noise.ts`
- Implement 3D simplex noise from scratch (seeded)
- `fbm(x, y, z, octaves, lacunarity, gain)`: fractional Brownian motion wrapper
- Use 3D coordinates (sphere surface point) so noise wraps seamlessly on the globe

`src/generation/supercontinent.ts`
- Place continent seed point at a random position on the sphere
- Continent mask: flood-fill outward from seed using noise-perturbed distance; stop at ~60% cell coverage
- Elevation: `fbm` with 3 octaves, amplitude 400m, applied only to continental cells
- Inland depressions filled to 50m to create shallow seas
- Ocean cells: base depth −150m with gentle fbm variation (±50m)
- `subsurfacePressure[i]`: set proportional to distance from continent edge (highest at center), zero for ocean cells

`src/generation/canopy.ts`
- Set `WorldState` global scalars: `uniformTemperature = 22`, `atmosphericPressure = 1.3`
- Set every cell's `temperature = 22` (canopy masks tilt effect entirely)
- `humidity = 0.85` globally (mist-watered surface)

`src/generation/index.ts`
- `generateWorld(params: SimParams): WorldState`
- Calls: `subdivide(5)` → `createWorldState` → `buildSupercontinent` → `initCanopy`

**Verification:** Globe shows one dominant landmass. Elevation histogram peaks under 600m. No ocean cell deeper than 400m. All `subsurfacePressure` values are zero for cells where `elevation < 0`.

---

## Step 4 — Catastrophe Engine

The singular trigger event: the canopy collapses, the supercontinent shatters into plates, and subterranean water erupts at fracture lines. This is the dramatic starting point of every simulation run.

**File:** `src/generation/catastrophe.ts`

**Plate fracture algorithm:**
1. Place N plate seed points on the sphere (use seeded PRNG; bias toward continental interior using rejection sampling)
2. Assign each cell to its nearest seed via great-circle distance → sets `plateId`
3. Compute initial plate velocities: each plate's velocity vector points radially outward from the global continent centroid, magnitude = `avgSubsurfacePressure × speedMultiplier`
4. Mark boundary cells: any cell adjacent to a cell with a different `plateId` is a crack site

**Canopy collapse:**
1. Set `state.canopyActive = false`
2. Over the first 10 ticks of Era 1: lerp `atmosphericPressure` from 1.3 → 1.0
3. Distribute canopy water mass globally as surface precipitation, weighted by cell area (uniform at tick 0 since temperature is still uniform)
4. After tick 10: temperature differentiation begins — start applying insolation from the atmosphere module

**Water jets ("fountains of the deep"):**
- Each tick during Era 1: boundary cells emit upward
- `elevation[i] += subsurfacePressure[i] × crackEmissionRate`
- `waterDepth[i] += subsurfacePressure[i] × 0.4`
- `subsurfacePressure[i] ×= 0.92` (depletes each tick; ~95% gone after 50 ticks)
- Emission affects crack cell and its immediate neighbors (gaussian weight, radius 1)

**Export:** `triggerCatastrophe(state: WorldState, params: SimParams): void` — mutates state in place

**Verification:** After 50 ticks, >90% of `subsurfacePressure` depleted. All cells have a `plateId` assigned. Global `waterDepth` sum has increased. Plate velocities are non-zero and diverge from continent center.

---

## Step 5 — Tectonic Engine

Plates move, collide, and separate. This is the engine that builds mountains, opens ocean basins, and sets up the subduction zones that drive volcanism.

**File:** `src/core/plates.ts`

**`Plate` class:**
```typescript
class Plate {
  id: number
  velocity: [number, number, number]  // 3D rotation axis + angular speed
  cells: Set<number>
  age: number
  type: 'continental' | 'oceanic'
}
```

**Per-tick algorithm:**
1. **Advect cells:** rotate each cell's sphere position by the plate's angular velocity; re-assign `plateId` to nearest cell in moved grid (use neighbor search, not full scan)
2. **Detect boundaries:** adjacent cells with different `plateId`; classify by velocity dot product:
   - Dot product < −0.2 → `Convergent`
   - Dot product > 0.2 → `Divergent`
   - Otherwise → `Transform`
3. **Convergent (ocean–continent):** subducting plate `elevation -= subductionRate`; overriding plate `elevation += orogenyRate × convergenceSpeed`; accumulate `magmaPressure` on overriding cells
4. **Convergent (continent–continent):** both plates gain elevation; apply isostasy: `elevation += (crustThickness × isostaticFactor - elevation) × 0.01` per tick
5. **Divergent:** gap cells (cells between separating plates) set `elevation = −2000m`, `rockType = Oceanic`; deepen further at `−0.5m/tick` as crust cools
6. **Velocity damping:** `velocity ×= (1 - frictionCoefficient)` each tick; `frictionCoefficient` starts at 0.001 and rises to 0.02 as `simulationYear` increases (plates slow down)

**Export:** `stepTectonics(state: WorldState, plates: Plate[], dt: number): BoundaryMap`

**Verification:** After 200 ticks, cells have spread apart measurably. Elevation > 2000m exists only at convergent zone boundary cells. Oceanic crust (rockType = 1) appears at divergent zones.

---

## Step 6 — Hydrology Engine

Tracks water volume, routes surface flow, forms rivers, and sets global sea level. Runs after the tectonic pass each tick.

**File:** `src/core/hydrology.ts`

**Sea level:**
- `seaLevel = totalWaterVolume / oceanBasinVolume`
- `oceanBasinVolume`: sum of (seaLevel − elevation) for all cells where elevation < seaLevel
- Recompute each tick; converge with binary search over seaLevel (5 iterations is enough)
- Any cell where `elevation < seaLevel` becomes flooded: `waterDepth = seaLevel - elevation`

**Flow routing (priority-flood):**
1. Use a min-heap to process cells from lowest to highest elevation
2. Each cell receives flow from uphill neighbors; accumulate in `flowAccumulation[i]`
3. Depression filling: cells with no downhill outlet are filled to the level of their lowest-elevation neighbor (creates lakes rather than infinite sinks)
4. Store flow direction as `flowDir[i]` (index of downhill neighbor; −1 if ocean outlet)

**Rivers:**
- Cells with `flowAccumulation > riverThreshold` (tune: ~50 upstream cells) are river cells
- River erosion each tick: `elevation[i] -= flowAccumulation[i] × slope[i] × erosionRate`
- Slope: elevation difference to downhill neighbor / neighbor distance

**Sediment deposition:**
- Material eroded adds to `sediment[i]` of the downstream cell
- When slope flattens (`slope < depositionThreshold`): `elevation[i] += sediment[i] × depositionRate`; `sediment[i] ×= 0.8`

**Export:** `stepHydrology(state: WorldState): void`

**Verification:** Rivers trace continuous paths from highlands to coast with no infinite loops. `seaLevel` rises when `totalWaterVolume` increases. No cells with `elevation < seaLevel` have `waterDepth = 0`.

---

## Step 7 — Volcanism Engine

Volcanism is a consequence of tectonics. Subducting plates generate magma pressure on the overriding plate; when pressure exceeds the threshold an eruption fires, raising terrain and depositing tephra downwind.

**File:** `src/core/volcanism.ts`

**Magma pressure accumulation:**
- Runs after `stepTectonics`; receives the `BoundaryMap` from the tectonic engine
- For each convergent boundary cell on the overriding plate: `magmaPressure[i] += subductionRate × dt`
- `magmaPressure` decays slowly when not at a boundary: `×= 0.995` per tick

**Eruption trigger:**
- When `magmaPressure[i] > eruptionThreshold` (tune: 1.0):
  1. Fire eruption at cell `i`
  2. `elevation[j] += magnitude × gaussian(dist(i,j), sigma=2)` for all cells within radius 3
  3. `magnitude` = `magmaPressure[i] × 0.3`, capped at 500m per eruption
  4. `magmaPressure[i] = 0`
  5. Deposit tephra: cells within radius 5 downwind of eruption site receive `sediment[j] += tephra × windWeight`; wind direction from atmosphere module

**Hotspots:**
- Fixed array of 3–6 mantle plume positions (seeded random points, biased under ocean)
- Each tick: cell nearest to each hotspot accumulates `elevation += hotspotRate`
- As plates move over the hotspot, the active cell changes → creates island chain trail

**Rift volcanism:**
- Divergent boundary cells receive `elevation += riftVolcanismRate` per tick (builds mid-ocean ridge)
- Ridge elevation equilibrates via isostasy: ridge crust is thin oceanic type, stays at ~−500m after isostasy

**Export:** `stepVolcanism(state: WorldState, boundaries: BoundaryMap, windVec: Float32Array): void`

**Verification:** After 200 ticks of rapid tectonics, volcanic arc peaks (elevation > 1500m) exist parallel to convergent trenches. Hotspot island chains appear as lines of elevated ocean cells trailing behind plate motion direction.

---

## Step 8 — Erosion Engine

Erosion softens the terrain over time: water carves valleys, steep slopes collapse, and sediment fills basins. It runs at reduced rate during the tectonic phase and full rate after plates slow.

**File:** `src/core/erosion.ts`

**Hydraulic erosion** (runs after hydrology each tick):
- `erosionAmount[i] = precipitationRate × flowAccumulation[i] × slope[i] × erosionCoefficient`
- `elevation[i] -= erosionAmount[i]`
- `sediment[downstream(i)] += erosionAmount[i]`
- Deposition when `slope[i] < depositionThreshold`: `elevation[i] += sediment[i] × depositionRate`; `sediment[i] ×= (1 - depositionRate)`

**Thermal erosion** (slope collapse):
- `maxStableSlope = 0.7` (radians ≈ 35°)
- For each cell where `slope > maxStableSlope`: transfer `excessHeight × 0.1` to the lowest neighbor
- Apply 2 passes per tick (cheap enough at level 5)

**Rate scheduling:**
- Era 2–3 (rapid tectonics): `erosionCoefficient × 0.1` — mountains build faster than they erode
- Era 4–5 (slowdown): `erosionCoefficient × 0.5`
- Era 6–7 (maturation): `erosionCoefficient × 1.0` — full erosion, rivers cut deep valleys

**Coastal erosion:**
- Cells at `seaLevel ± 50m` with `flowAccumulation = 0` (no river): `elevation -= waveErosionRate` per tick
- Creates gently sloping beaches and erodes sea cliffs

**Export:** `stepErosion(state: WorldState, eraPhase: number): void`

**Verification:** After Era 6, peak elevations from Era 3 have decreased by at least 10%. Alluvial fans (high sediment, low slope) appear at mountain bases. No terrain slope exceeds 60° anywhere on the final map.

---

## Step 9 — Climate & Atmosphere

Axial tilt is the primary parameter here. It drives the insolation gradient, which drives temperature, which drives wind, precipitation, and ultimately biome assignment. Post-canopy climate is deliberately chaotic in the early eras and stabilizes by Era 6.

**File:** `src/core/atmosphere.ts`

**Insolation (core formula):**
```typescript
function solarInsolation(latRad: number, dayOfYear: number, tiltRad: number): number {
  const declination = tiltRad * Math.sin(2 * Math.PI * dayOfYear / 365.25)
  const cosZ = Math.sin(latRad) * Math.sin(declination)
               + Math.cos(latRad) * Math.cos(declination)
  return Math.max(0, S0 * cosZ)  // S0 = 1361 W/m²
}
// Annual average: integrate over 365 days (sample every 10 days, sum/36)
```
Call with cell latitude derived from sphere position: `lat = Math.asin(pos.y)`

**Temperature per cell:**
- `baseTemp = annualInsolation × 0.03 - 273` (rough K→°C, tunable)
- Lapse rate: `baseTemp -= elevation × 0.0065` (6.5°C per 1000m)
- Smooth with 2 passes of neighbor averaging (simulates ocean heat transport and atmospheric mixing)
- Post-canopy shock (Era 1–2): multiply temperature gradient magnitude by 2.5

**Wind:**
- Derive pressure from temperature (warmer = lower pressure)
- Pressure gradient force: vector from high to low pressure neighbor
- Coriolis deflection: rotate wind vector by `±Ω × sin(lat)` (− south, + north)
- Result: `windVec[i]` as a 2D lat/lon vector per cell
- At 0° tilt: Hadley cells form (equatorial updraft, subtropical downdraft); at high tilt, cells migrate seasonally

**Precipitation:**
- Base: `humidity × 0.6`
- Orographic: when `windVec` has a component toward higher elevation, `precipitation += elevationGain × orographicRate` on windward cell; leeward cell loses proportionally (rain shadow)
- Annual precipitation accumulated for biome assignment

**Biome assignment** (Whittaker classification):
- 12 biome types keyed to `(annualTemp, annualPrecipitation)` lookup table
- Assign `biome[i]` after Era 5 when climate is stable
- Polar cells (high lat, low temp) get Tundra or Ice regardless of precipitation

**Export:** `stepAtmosphere(state: WorldState, dayOfYear: number): void` · `assignBiomes(state: WorldState): void`

**Verification:** At `axialTilt = 0`, temperature distribution is symmetric about equator. At `axialTilt = 23.5`, poles are cooler than equator. Windward mountain slopes show higher precipitation. Desert biomes appear in rain shadows.

---

## Step 10 — Simulation Orchestrator

The orchestrator runs in a Web Worker so the UI stays responsive. It sequences all engines across eras, posting `WorldState` snapshots to the main thread after each era.

**AGENTS.md for `worker/`:**
```
Purpose: Run the full simulation pipeline off the main thread.
Ownership: Imports all core engines. Posts SimProgress to main thread. Never touches DOM.
Local contracts:
  - Worker receives SimParams via postMessage to start
  - Posts SimProgress { era, totalEras, state: WorldState } after each era completes
  - WorldState buffers are transferred (not copied) using Transferable; main thread must
    return them before next era starts (use a ping/pong handshake)
  - Era durations (tick counts) are defined in ERA_CONFIG; do not hardcode in the loop
```

**File:** `worker/sim-worker.ts`

**Era configuration:**
```typescript
const ERA_CONFIG = [
  { name: 'catastrophe',       ticks: 10,  tectonicSpeed: 50,  erosionPhase: 0   },
  { name: 'rapid-tectonics',   ticks: 100, tectonicSpeed: 50,  erosionPhase: 0.1 },
  { name: 'flood-recession',   ticks: 50,  tectonicSpeed: 20,  erosionPhase: 0.3 },
  { name: 'tectonic-slowdown', ticks: 100, tectonicSpeed: 5,   erosionPhase: 0.5 },
  { name: 'climate-lock',      ticks: 50,  tectonicSpeed: 1,   erosionPhase: 0.8 },
  { name: 'river-maturation',  ticks: 100, tectonicSpeed: 0.1, erosionPhase: 1.0 },
  { name: 'biome-assignment',  ticks: 10,  tectonicSpeed: 0,   erosionPhase: 1.0 },
]
```

**Per-tick order within each era:**
1. `stepTectonics` → returns `BoundaryMap`
2. `stepVolcanism` (uses `BoundaryMap` + wind vector)
3. `stepHydrology`
4. `stepErosion`
5. `stepAtmosphere` (uses `dayOfYear = tick % 365`)
6. Advance `simulationYear += dt`

**After each era:** `postMessage({ era, totalEras, state })` with all TypedArrays as transferables. Wait for `{ type: 'resume' }` reply before continuing.

**Trigger:** `self.onmessage = (e) => { if (e.data.type === 'start') runSimulation(e.data.params) }`

**Verification:** Worker completes all 7 eras without throwing. Main thread receives 7 `SimProgress` messages. Globe updates visibly between each era. Total wall-clock time under 60 seconds at level-5 grid.

---

## Step 11 — 2D Fantasy Map Exporter

The primary output. Takes the final `WorldState` and renders a styled 2D fantasy map onto a 2048×1024 Canvas. Layers are painted in order from background to foreground.

**File:** `src/rendering/map2d.ts`

**Projection:**
- Rasterize the icosphere onto an equirectangular 2048×1024 canvas
- For each pixel `(px, py)`: compute sphere position `(lat, lon)` → find nearest icosphere cell via precomputed KD-tree (build once after level-7 upsample)
- Upsampling: before export, run `subdivide(7)` and interpolate all `WorldState` buffers from level-5 to level-7 using barycentric weights

**Rendering layers** (paint in this order):
1. **Ocean base:** depth-based blue gradient (`waterDepth 0` = `#4a90b8`, deep = `#1a3a5c`)
2. **Land biome fills:** 12 muted parchment-toned colors per `BiomeType` (avoid saturated greens; use olive, tan, dusty rose for readability as a fantasy map)
3. **Shaded relief:** compute hillshade (`NW light source, 45° elevation`); multiply-blend over biome fills at 60% opacity
4. **Contour lines:** marching squares at 200m intervals; `strokeStyle = '#5a4030'`, lineWidth 0.5px; skip underwater contours
5. **Rivers:** trace `flowDir` paths from source to outlet; `lineWidth = Math.log(flowAcc) × 0.3`, max 3px; color `#2a5080`
6. **Coastlines:** cells at sea level boundary; `strokeStyle = '#2a1a0a'`, lineWidth 1.5px
7. **Mountain hachures:** for cells with slope > 15°: draw short strokes perpendicular to aspect direction; density proportional to elevation; color `#3a2a1a`
8. **Parchment texture:** generate procedural noise texture (fbm, low frequency); multiply-blend at 25% to age the map

**Export:**
```typescript
async function exportMap(state: WorldState): Promise<HTMLCanvasElement>
```
Returns a canvas the UI can display and offer as a PNG download via `canvas.toBlob()`.

**Verification:** Exported map shows distinct coastlines, readable river networks flowing from highlands, mountain hachures concentrated at convergent zones, and at least 4 distinct biome color regions.

---

## Step 12 — UI & Parameter Panel

Minimal HTML/CSS shell. The parameter form feeds `SimParams` to the worker; the app wires progress messages to the globe renderer and enables the export button on completion.

**AGENTS.md for `src/ui/`:**
```
Purpose: HTML/CSS parameter panel and app wiring.
Ownership: Imports from rendering only. No simulation logic here.
Local contracts:
  - All worker communication goes through app.ts; params.ts is a pure form/validation module
  - Export button is disabled until worker posts era === totalEras
  - Globe renderer lives on the main canvas; map export renders to an offscreen canvas
```

**Files to create:**

`src/ui/params.ts`
- `buildParamsForm(container: HTMLElement): void` — appends a `<form>` with labeled inputs:
  - `seed` (number, default: Date.now())
  - `axialTilt` (range 0–90, default: 0, label shows current value)
  - `plateCount` (range 5–25, default: 12)
  - `subSurfaceWaterMultiplier` (range 0.5–2.0, step 0.1, default: 1.0)
  - `canopyWaterMass` (range 0–0.3, step 0.01, default: 0.15)
  - `tectonicSpeedMultiplier` (range 1–100, default: 50)
- `getParams(form: HTMLFormElement): SimParams`

`src/ui/app.ts`
- Mount globe canvas (full viewport)
- Mount params panel (overlay, top-left)
- Mount progress bar (overlay, bottom)
- Mount "Export Map" button (disabled initially)
- On form submit: `worker.postMessage({ type: 'start', params })` → disable form
- On `SimProgress` message: `globe.update(state)`; update progress bar; `worker.postMessage({ type: 'resume' })`
- On final era: enable Export button; on click: `exportMap(state).then(canvas => downloadPNG(canvas))`
- `downloadPNG`: `canvas.toBlob(blob => { const a = ...; a.click() })`

**Verification:** Submitting the form starts the simulation. Progress bar advances through 7 eras. Export button appears and clicking it downloads a PNG named `planet-[seed].png`.

---

## Step 13 — DOX Closeout

The final step after every other step is complete. Update all AGENTS.md contracts to reflect the actual built system, run end-to-end verification, and confirm performance targets.

**Actions:**
1. **Update root AGENTS.md:** add final directory structure, confirm global contracts still hold, refresh Child DOX Index with any added files
2. **Update each child AGENTS.md:** record any deviations from the original contract (changed function signatures, added files, removed features), update the Verification section with the commands that actually work
3. **End-to-end test:** run the full simulation from cold start (clear localStorage, hard reload) through all 7 eras to PNG export; confirm the output map passes all verification criteria from Steps 1–12
4. **Performance check:** level-5 grid must complete in under 60 seconds total wall-clock time in a standard browser tab; if over: profile with browser DevTools, identify the hot loop, and apply the minimum fix (avoid premature optimization)
5. **DOX consistency scan:** verify no child AGENTS.md contradicts the root; verify no "stale" notes remain (references to removed features or old filenames)

**Verification checklist:**
- [ ] `find . -name AGENTS.md` returns 6 files, all updated within this session
- [ ] `npm run build` completes without TypeScript errors
- [ ] Full simulation run produces a downloadable PNG
- [ ] PNG shows: coastlines, rivers, mountain hachures, ≥4 biome regions, parchment texture
- [ ] Wall-clock time ≤ 60 seconds at level-5 grid
- [ ] No `console.error` output during the run
- [ ] Root AGENTS.md Child DOX Index matches actual directory contents

---

## Execution Order

Steps are ordered so that every dependency exists before it is needed. The first three steps establish the visual feedback loop early — the globe renders before any simulation logic is written.

| Step | Name | Depends on | Produces |
| --- | --- | --- | --- |
| 0 | Bootstrap DOX Tree | — | Project skeleton, all AGENTS.md contracts |
| 1 | Icosphere Grid | 0 | `IcoGrid`, `WorldState`, shared types |
| 2 | WebGL Preview | 1 | Rotating globe visible in browser |
| 3 | World Generation | 1 | Pre-event supercontinent in `WorldState` |
| 4 | Catastrophe Engine | 1, 3 | Plate fracture, water jets, canopy collapse |
| 5 | Tectonic Engine | 1, 4 | Mountain building, ocean basins, `BoundaryMap` |
| 6 | Hydrology Engine | 1, 5 | Sea level, rivers, flooding |
| 7 | Volcanism Engine | 1, 5 | Volcanic arcs, hotspot chains |
| 8 | Erosion Engine | 1, 6 | Softened terrain, sediment, valleys |
| 9 | Climate & Atmosphere | 1, 6, 8 | Temperature, wind, precipitation, biomes |
| 10 | Sim Orchestrator | 2, 3, 4, 5, 6, 7, 8, 9 | Web Worker pipeline, full automated run |
| 11 | 2D Map Exporter | 1, 9, 10 | Fantasy map PNG |
| 12 | UI & Params | 2, 10, 11 | Complete browser app |
| 13 | DOX Closeout | 12 | Final contracts, verified build |

**Rule for each step:** read AGENTS.md root → target → implement → verify → update AGENTS.md → next step.

Steps 5, 6, 7 can be drafted in parallel by separate agents if running multi-agent — they all consume the `BoundaryMap` from Step 5 but do not call each other. Wire them together in Step 10.
