Purpose: Build the pre-event world state from a seed and SimParams, and trigger the catastrophe.
Ownership: Reads from src/core only. generateWorld is called once at simulation start;
catastrophe step functions are called by the worker pipeline.
Local contracts:
  - All generators are pure functions: (seed, params, grid) => WorldState mutations
  - All randomness goes through seeded mulberry32 PRNG; no Math.random()
  - Output invariants: single landmass covering 55-65% of cells; max elevation < 600m;
    avg ocean depth < 300m; subsurfacePressure > 0 only under continental cells
Files:
  noise.ts           seeded 3D simplex noise + fbm (createNoise(seed) => { noise3, fbm })
  supercontinent.ts  priority-flood continent (60%), relief 50–560 m, ocean -150±50 m,
                     subsurface water profile; sets initial totalWaterVolume
  canopy.ts          initCanopy: 22 °C everywhere, pressure 1.3, humidity 0.85
  catastrophe.ts     triggerCatastrophe(state, params) => Plate[], stepCanopyCollapse(state, tick),
                     stepFountains(state) => vented volume
  index.ts           generateWorld(params): subdivide(SIM_GRID_LEVEL) -> createWorldState ->
                     buildSupercontinent -> initCanopy -> createHotspots
Water budget (metres of global-equivalent layer): initial ocean ~60, canopy
canopyWaterMass × 4000 (600 at default), subsurface 1500 × subSurfaceWaterMultiplier.
Tuned so the world floods completely, then drains into cooling basins to ~25–40% land.
Deviations from the original plan (with reasons):
  - triggerCatastrophe returns the Plate[] (velocities live on Plate, not in WorldState)
  - Plate regions use a noise-warped Voronoi and keep only each seed's connected component
  - Fountains keep venting every tick (any era) until <0.5% of stored water remains, because
    Era 1 is only 10 ticks. Stored water migrates one cell toward the nearest crack per tick
    (55%) and cracks vent 25%/tick (neighbors a gaussian share) — the plan's ×0.92 alone
    could not reach >90% depletion in 50 ticks. Venting is mass-conservative
  - Crack uplift = vented water × 0.01 m/m
  - Subsurface water sits in RESERVOIR_COUNT (6) gaussian reservoirs (radius 0.2 rad) plus a
    weak inland trend, not one dome under the continent's middle
  - Plate velocities come from ridge push: each venting crack cell pushes its own plate
    away from the crack with weight = its pressure, adding torque x × F; the Euler pole is
    the summed torque's axis. Speed: fracture intensity (55%), mean pressure (15%), and how
    much the pushes agree (balance, 20%). Plates launched straight out of one centre (a
    single "crack") spread into a ring of land around one ocean
Verification (npm test): step3 generation · step4 catastrophe
