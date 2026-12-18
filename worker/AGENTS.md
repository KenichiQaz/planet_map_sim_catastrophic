Purpose: Run the full simulation pipeline off the main thread.
Ownership: Imports all core engines and generation. Posts SimProgress to main thread. Never touches DOM.
Local contracts:
  - Worker receives SimParams via postMessage({ type: 'start', params }) to start
  - Posts { type: 'progress', kind: 'frame' | 'era', final, newImpacts, ... } every
    FRAME_TICKS (5) ticks and at each era end
  - WorldState buffers are transferred (not copied) using Transferable; main thread must
    return them with { type: 'resume', state } before the simulation continues (ping/pong).
    On a progress with final: true the main thread keeps them and the worker posts
    { type: 'done' }. 'extend' / 'impact' hand them back to continue the same Simulation
    (plates and clocks persist): EXTRA_ERA, or a strike + AFTERMATH_ERA
  - Era durations (tick counts) are defined in ERA_CONFIG; do not hardcode in the loop
Files:
  pipeline.ts    ERA_CONFIG, Simulation (runSchedule, runEra, strike), runSimulation(params,
                 frameTicks = 0) yields once per era by default (tests rely on this)
                 — pure and DOM-free, so Node tests drive exactly the code the worker runs
  sim-worker.ts  thin Web Worker wrapper around the generator; also answers 'preview'
  protocol.ts    ToWorker / FromWorker message types (shared with src/ui/app.ts)
Per-tick order: canopy collapse (first 10 ticks) -> fountains (until depleted) ->
  stepTectonics -> stepVolcanism -> sequesterExcessWater (from climate-lock on) ->
  stepHydrology -> stepErosion(era.erosionPhase) ->
  stepAtmosphere -> impactWinter decay -> simulationYear += 1. Random meteors (meteorFrequency) strike before tectonics. After each era: stepHydrology; assignBiomes from
  climate-lock onward and always on the final era (SEQUESTRATION_ERA_INDEX / BIOME_ERA_INDEX
  are looked up by era name, so the schedule can be re-split safely).
Deviations from the original plan (with reasons):
  - Tectonic dt = (era.tectonicSpeed / 50) × (params.tectonicSpeedMultiplier / 50)
  - dayOfYear = (tick × 73) mod 365 (5 ticks per seasonal cycle; tick % 365 would cover only
    ~1 year in the whole run)
  - params.eraCount truncates ERA_CONFIG (default 10 = all eras)
  - Ten eras, not the plan's seven: the three 100-tick eras are split in two (rapid-tectonics
    + rift-widening, tectonic-slowdown + tectonic-settling, river-maturation + valley-carving)
    so speed and erosion change in smaller steps; same 420 ticks. The post-canopy climate
    shock covers the first SHOCK_ERAS (3) eras = the same first 110 ticks (atmosphere.ts)
  - Extra message types: preview, done, error; progress carries EraStats
Verification: npm test (step10) — one progress yield per era, all finite, < 60 s (≈30–40 s measured at level 6);
  "review: slider extremes" — every slider extreme ends with 20–70% land
