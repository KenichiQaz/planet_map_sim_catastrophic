When using Bend:
- run `bend guide` to learn it
- use `LAWS.bend` to keep important rules
- run `bend PROOF.bend` before committing
- parallelize the code whenever possible

Purpose: Planet simulator that runs a catastrophic geological event and exports a 2D fantasy map.
Stack: TypeScript, Vite, WebGL2 (raw), Canvas 2D for final map export.
Global contracts:
  - All simulation logic runs in the Web Worker (worker/sim-worker.ts drives worker/pipeline.ts);
    the main thread never steps the simulation
  - Grid is always an icosphere; never use lat/lon arrays directly. The only lat/lon raster
    is the equirectangular *output* image built by src/rendering/raster.ts at export time
  - Axial tilt is a first-class parameter passed through every climate calculation
    (state.axialTilt, degrees; read by src/core/atmosphere.ts)
  - No external simulation libraries; all physics is hand-written (devDeps: typescript, vite only)
  - Each module exports pure functions or classes with no side effects. Exception: internal
    memoization of immutable data (subdivide() grids, per-tilt base temperatures)
  - Enums are `as const` objects, not TS `enum`, so tests run under Node's type stripping
  - All randomness is seeded (mulberry32 via src/core/random.ts); no Math.random()
Directory structure:
  index.html, src/main.ts        Vite entry -> src/ui/app.ts startApp()
  src/core/                      grid, world state, types, all per-tick engines
  src/generation/                pre-event world, noise, catastrophe trigger
  src/rendering/                 WebGL globe, colors, map rasterizer + 2D painter
  src/ui/                        params form, app shell, styles
  worker/                        pipeline generator, worker entry, message protocol
  tests/                         Node test suite (no deps): npm test [filter]
  LAWS.bend                      laws (human-owned, approved 2026-12-18; do not edit without asking)
  bend/model.bend                integer reference models of the engines the laws talk about
  PROOF.bend                     proofs of every law (+ Nat lemma library); gate: bend PROOF.bend
  public/, assets/               empty (reserved)
Commands:
  npm run dev        Vite dev server (http://localhost:5173)
  npm test           all Node tests (steps 1–11), ~4–5 min
  npm run build      tsc --noEmit + vite build
  bend PROOF.bend [--verdict]   must print ALL PROOFS CHECK before committing
  Dev URL flags: ?seed=N&tilt=D&run=1&export=1 (auto-run / auto-export, used for e2e checks)
Environment notes:
  - Project lives on iCloud Drive: node_modules is a symlink to node_modules.nosync so it is
    not synced. Recreate with: mkdir node_modules.nosync && ln -s node_modules.nosync node_modules
  - If the global npm cache is root-owned, install with --cache <some writable dir>
Child DOX Index:
  - src/core/        AGENTS.md  — grid, world state, shared types, simulation engines
  - src/generation/  AGENTS.md  — procedural world creation + catastrophe trigger
  - src/rendering/   AGENTS.md  — WebGL preview + 2D map export
  - src/ui/          AGENTS.md  — parameter panel, app shell
  - worker/          AGENTS.md  — simulation pipeline orchestration
