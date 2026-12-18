Purpose: Two renderers — WebGL2 globe for live simulation preview, Canvas 2D for final map export.
Ownership: Pure consumers of WorldState. No simulation logic here. May import src/core and
generation/noise.ts (parchment + detail noise).
Local contracts:
  - GlobeRenderer.update(state, mode?) re-uploads the color buffer only (bufferSubData);
    geometry never rebuilds at runtime
  - exportMap(state, opts?) returns Promise<HTMLCanvasElement>, MAP_WIDTH (4096) wide and
    width / projection.aspect tall; stroke widths, hachure spacing and paper grain scale
    with width / 2048. opts: style (MapStyleId), projection (ProjectionId), title
    (null = no cartouche), upsampled (reuse one level-7 upsample across previews)
  - Every layer reads its colors and on/off switches from a MapStyle (MAP_STYLES); add a
    style there rather than branching in the painters
  - Projections map page (u, v) <-> lat/lon both ways and supply their outline; pixels
    outside the outline are NaN in MapRaster.elevation and inside = 0. Lines that cross a
    gap in the map (antimeridian, between hemispheres) must break: use splits() / jumps
  - Shaders are embedded as template literal strings in shaders.ts; no external .glsl files
  - raster.ts and contours.ts are DOM-free (tested in Node); map2d.ts owns all Canvas work
Files:
  shaders.ts   VERTEX_SRC / FRAGMENT_SRC (vertex colors + simple Lambert light)
  mat4.ts      minimal matrix helpers
  colors.ts    globe ramps (elevation/biome/temperature/precipitation/plates), MAP_BIOME_COLORS
  globe.ts     GlobeRenderer: init(grid), update(state, mode), setMode, resize; drag/wheel input
  projections.ts  equirectangular, mercator (±82°), equal-earth, mollweide, hemispheres
  raster.ts    upsample(state) to level 7 via midParents + fbm detail; rasterize(..., proj)
               via coherent nearestCell walk + gaussian neighbor blend; per-pixel ground
               metres along page x and y (mppX/mppY) for slopes in any projection
  contours.ts  marchingSquares (optional horizontal wrap, skips NaN), downsample
  map2d.ts     MAP_STYLES (parchment, atlas, satellite, ink) + exportMap: ocean -> land
               fills -> hillshade -> offshore ripples -> 200 m contours -> rivers ->
               coastline -> hachures -> paper -> graticule/outline -> frame/title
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
Verification: npm test (step11 raster, projections); e2e via
  ?seed=42&run&export&style=atlas&projection=mollweide&title=off in a browser
