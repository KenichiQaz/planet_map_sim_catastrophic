Purpose: HTML/CSS parameter panel and app wiring.
Ownership: Imports rendering (globe, exportMap), plus core types/world (de)serialization and
the worker message protocol types. No simulation logic here.
Local contracts:
  - All worker communication goes through app.ts; params.ts is a pure form/validation module
  - Export button is disabled until worker posts era === totalEras, and stays disabled if
    a new run starts while an export is still rendering
  - Globe renderer lives on the main canvas; map export renders to an offscreen canvas
  - Between eras app.ts clones the state for the globe, then returns the transferred
    buffers with { type: 'resume' } (ping/pong); the final era's buffers are kept for export
Files:
  params.ts   buildParamsForm(container, initial?), getParams(form) (clamped), setFormEnabled
  app.ts      startApp(root): globe, panel, progress bar, export overlay, worker wiring,
              downloadPNG(canvas, filename) -> planet-<seed>.png
  styles.css  panel / progress / overlay styling
Deviations from the original plan (with reasons):
  - Also imports from src/core and worker/protocol.ts (types + buffer (de)serialization only)
  - Seed default is Date.now() mod 2^31 (fits the PRNG); a dice button re-rolls it
  - Changing the seed asks the worker for a 'preview' (pre-event world) so the globe shows
    the supercontinent before running
  - Globe view selector (elevation/biome/temperature/precipitation/plates)
  - Export shows the map in an overlay and downloads it; URL flags ?seed ?tilt ?run ?export
Verification: in a browser, Run simulation -> 10 eras -> Export map downloads planet-<seed>.png
