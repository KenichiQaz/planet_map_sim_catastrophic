Purpose: Two renderers — WebGL2 globe for live simulation preview, Canvas 2D for final map export.
Ownership: Pure consumers of WorldState. No simulation logic here. May import src/core and
generation/noise.ts (parchment + detail noise).
Local contracts:
  - GlobeRenderer.update(state, mode?) re-uploads the color buffer only (bufferSubData);
    geometry never rebuilds at runtime
  - exportMap(state, opts?) returns Promise<HTMLCanvasElement> at 4096x2048 (MAP_WIDTH x MAP_HEIGHT); stroke widths, hachure spacing and parchment grain scale with width / 2048
  - Shaders are embedded as template literal strings in shaders.ts; no external .glsl files
  - raster.ts and contours.ts are DOM-free (tested in Node); map2d.ts owns all Canvas work
Files:
  shaders.ts   VERTEX_SRC / FRAGMENT_SRC (vertex colors + simple Lambert light)
  mat4.ts      minimal matrix helpers
  colors.ts    globe ramps (elevation/biome/temperature/precipitation/plates), MAP_BIOME_COLORS
  globe.ts     GlobeRenderer: init(grid), update(state, mode), setMode, resize; drag/wheel input
  raster.ts    upsample(state) to level 7 via midParents + fbm detail; rasterize() to
               equirectangular via coherent nearestCell walk + gaussian neighbor blend
  contours.ts  marchingSquares (horizontal wrap), downsample
  map2d.ts     exportMap: ocean -> biomes -> hillshade (60%) -> offshore ripples -> 200 m
               contours -> rivers -> coastline -> hachures -> parchment (25%) -> frame/title
Deviations from the original plan (with reasons):
  - exportMap is a function, not a MapExporter class
  - Pixel -> cell lookup uses a coherent greedy walk instead of a KD-tree (same result,
    no build step; ~1 s for 2M pixels)
  - Globe colors use height above the current sea level (sea level moves ~1.5 km during the run)
  - Biomes are looked up at a domain-warped position so borders meander instead of tracing
    level-7 cell outlines
  - Hachures follow the fall line (classic hachure direction); slope read with
    HACHURE_EXAGGERATION = 90 so ranges (not plains) pass the 15° threshold
  - Extras: lakes, offshore ripple lines, graticule, double border, title cartouche
Verification: npm test (step11 raster); e2e via ?seed=42&run=1&export=1 in a browser
