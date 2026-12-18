Purpose: Run the full simulation pipeline off the main thread.
Ownership: Imports all core engines and generation. Posts SimProgress to main thread. Never touches DOM.
Local contracts:
  - Worker receives SimParams via postMessage({ type: 'start', params }) to start
  - Posts { type: 'progress', era, totalEras, eraName, stats, state } after each era completes
  - WorldState buffers are transferred (not copied) using Transferable; main thread must
    return them with { type: 'resume', state } before the next era starts (ping/pong).
    After the final era the main thread keeps them and the worker posts { type: 'done' }
  - Era durations (tick counts) are defined in ERA_CONFIG; do not hardcode in the loop
Files:
  pipeline.ts    ERA_CONFIG, runSimulation(params): Generator<SimProgress, WorldState, WorldState>
                 — pure and DOM-free, so Node tests drive exactly the code the worker runs
  sim-worker.ts  thin Web Worker wrapper around the generator; also answers 'preview'
  protocol.ts    ToWorker / FromWorker message types (shared with src/ui/app.ts)
Per-tick order: canopy collapse (first 10 ticks) -> fountains (until depleted) ->
  stepTectonics -> stepVolcanism -> sequesterExcessWater (from era index 4) ->
  stepHydrology -> stepErosion(era.erosionPhase) ->
  stepAtmosphere -> simulationYear += 1. After each era: stepHydrology; assignBiomes from
  era index 4 (climate-lock) onward and always on the final era.
Deviations from the original plan (with reasons):
  - Tectonic dt = (era.tectonicSpeed / 50) × (params.tectonicSpeedMultiplier / 50)
  - dayOfYear = (tick × 73) mod 365 (5 ticks per seasonal cycle; tick % 365 would cover only
    ~1 year in the whole run)
  - params.eraCount truncates ERA_CONFIG (default 7 = all eras)
  - Extra message types: preview, done, error; progress carries EraStats
Verification: npm test (step10) — 7 progress yields, all finite, < 60 s (≈4–5 s measured);
  "review: slider extremes" — every slider extreme ends with 20–70% land
