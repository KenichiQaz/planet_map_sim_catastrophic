Purpose: Shared grid geometry, world state buffer, TypeScript types, and the per-tick simulation
engines (tectonics, volcanism, hydrology, erosion, atmosphere) used by the worker pipeline.
Ownership: All modules import from core; nothing in core imports from siblings.
Local contracts:
  - IcoGrid is the only grid type; expose subdivide(level: number) => IcoGrid (memoized)
  - WorldCell data is TypedArray-backed for cache efficiency (no object arrays): one
    Float32Array per attribute in CELL_ATTRIBUTES (world.ts), all transferable
  - SIM_GRID_LEVEL 6 = 40,962 cells (~110 km; simulation), level 7 = 163,842 cells (export)
  - Engine constants are tuned on REFERENCE_GRID_LEVEL 5 (10,242 cells, ~220 km).
    gridScale(grid) = 2^(level − 5) converts them so a finer grid keeps the same physical
    scale: lengths in hops ×res, per-hop falloffs ^(1/res), cell-count thresholds and
    volumes ×res², per-step events ÷res, diffusion passes ×res², reliefs per reference
    spacing (relief per hop ×res). Any new hop/cell constant must go through gridScale
  - neighbors array: each cell index maps to 5 or 6 neighbor indices
  - Subdivision is append-only: level-k vertices are the first N_k vertices of level k+1, and
    midParents records each new vertex's edge endpoints (used for upsampling)
  - Units: elevation in metres vs. a fixed datum (initial sea level 0); water volumes in
    metre·cells (cells are ~equal area); slopes in radians with VERTICAL_EXAGGERATION = 60
Files:
  types.ts       RockType, BiomeType (12 Whittaker), BoundaryType, SimParams, DEFAULT_PARAMS
  random.ts      mulberry32, deriveSeed, randomUnitVector
  heap.ts        typed-array MinHeap (priority flood, continent growth)
  icosphere.ts   subdivide, nearestCell (greedy walk), cellsWithinHops, lat/lon of a cell
  world.ts       WorldState, createWorldState, cloneWorldState, (de)serializeWorldState
  plates.ts      Plate, stepTectonics(state, plates, dt) => BoundaryMap (incl. scraping friction)
  volcanism.ts   createHotspots, stepVolcanism(state, boundaries, dt), erupt
  hydrology.ts   solveSeaLevel, stepHydrology(state) => { order, filled }, isRiver,
                 sequesterExcessWater (mantle hydration of excess flood water)
  erosion.ts     stepErosion(state, eraPhase, order?)
  atmosphere.ts  solarInsolation, dailyInsolation, annualInsolation, stepAtmosphere,
                 assignBiomes, whittaker, orographicLift
  impacts.ts     impact (crater bowl + rim + central peak + ejecta, magma, impactWinter),
                 IMPACT_SIZES; the pipeline decays impactWinter by WINTER_DECAY per tick
  ocean.ts       computeCurrents (zonal wind + gyre boundary currents + upwelling),
                 stepOcean (SST advection -> anomaly, blown inland), inwardDirections
Deviations from the original plan (with reasons):
  - Extra WorldState attributes: flowDir, precipitation, biome, magmaPressure, windU, windV,
    slope, fracture; extra scalars (canopy progress, eraIndex, seed, ...); hotspots: Float32Array
  - Plate motion is discrete pull-advection on ONE shared clock: all plates step ~0.9 cell
    spacings together, on the tick some plate has gathered a full step; a plate joins once it
    has half a step and carries the remainder (may go negative), so average speeds are exact.
    Separate per-plate clocks let one plate jump while its neighbor waited. (A continuous
    sub-cell parcel scheme was tried: on the irregular grid it churned ~20% of cells per tick
    and eroded coastlines.) Each cell pulls crust from the back-rotated position.
    2+ claims: the higher-ranked (more continental) plate ALWAYS keeps the cell; arriving
    continental crust that loses docks onto it (terrane accretion: the cell turns
    continental) or thickens it (continent-continent). Letting buoyant crust always win let
    continental strips on the subducting plate plow through as straight "fingers". Ocean-
    ocean subduction uses the same rank (per-cell height contests flip-flopped).
    Exception: where the pair is not converging (boundaryFrame norm >= CONVERGENT_DOT) the
    contest is step timing, so arriving continent takes back a cell the winner holds as
    ocean floor (the false gap its last step opened). Accreting it there handed continent
    over a cell per step, carried off as stripes of continent and fresh sea floor.
    No claim: new ridge crust at -2000 m only if the plates there are pulling apart by
    their velocities (gapFiller); a gap from step timing (the follower has not stepped yet)
    is filled from the approaching plate, which overwrites the copy without a collision.
    Opening ocean there cut troughs, then river valleys, through collision belts. Advection
    renormalizes subsurface water and sediment totals (resampling would otherwise create
    water — this flooded seed 0 before the fix)
  - Boundary classification uses the boundary normal averaged over the cell and its same-plate
    neighbours (against the plate it touches most). Classifying from the single most-aligned
    neighbour zig-zagged on the hex grid: sliding boundaries came out as alternating
    convergent/divergent cells (32 of ~1900 boundary cells were transform; now ~200)
  - Scraping friction (not in the plan): boundaries whose approach is < FRICTION_DOT (0.5) of
    the relative motion scrape (BoundaryMap.friction = sliding share). Plate mass = cells, with
    continental cells counted CONTINENTAL_MASS (2)×; each plate is moved by the other in
    proportion to the other's share of their mass, so the heavier affects the lighter more:
    drag (crust within DRAG_REACH cells follows the other plate up to DRAG_COUPLING of its
    motion, fading DRAG_FALLOFF per cell; applied in whole steps with one seeded threshold per
    plate pair per step, since a fractional pull rounds back to the cell and locked the fault),
    slivers (on a step a scraping cell of the lighter plate is torn off to the heavier one with
    chance SLIVER_RATE × share × mass contrast; much higher rates ate the light plate row by
    row) and momentum (Euler vectors pull together by MOMENTUM_COUPLING per scraping cell,
    conserving mass-weighted rotation). Without friction the rank contest shaved every bump off
    a sliding boundary and planed it ruler-straight
  - Soft plates (not in the plan): ranges load the crust and bend a foreland basin
    FLEX_REACH cells beyond them (FLEX_RATIO of the uplift, either plate); a plate squeezed
    at its convergent edges buckles into fold waves 4–9 cells long, fixed in its own frame
    (Plate.frame accumulates its rotation) and growing with compression per sqrt(area).
    Zero-mean; folds and basins are where most lakes form
  - Lake breaches (erosion.ts stepLakeOutlets, not in the plan): each tick a lake overflows
    and breaches its outlet with chance BREACH_CHANCE·eraPhase·min(1, volume/BREACH_VOLUME),
    cutting the rim and CANYON_CELLS cells below it by MAX_INCISION_FRACTION of their drop
    (so never below their outlet: LAWS.bend incision_keeps_outlet). Repeated breaches
    drain lakes and carve canyons; the carved rock is dumped where the canyon ends
  - Trenches: a subducting boundary cell sinks 50%/tick toward a depth between 60% and 100%
    of the way from ABYSSAL_DEPTH to TRENCH_DEPTH (-9500), by convergence rate. Deepening
    the crust bit by bit never got below abyssal depth: each plate step consumes the old
    trench cell
  - Volcanic edifices (`edifice`): hotspot rock on oceanic crust rides on the cooling floor
    (cooling relaxes toward ABYSSAL_DEPTH + edifice), so seamount chains survive
  - Continental hotspot uplift is thermal (`swell`): it decays SWELL_DECAY/tick once the
    crust leaves the plume. Permanent uplift dragged straight ridges across continents
  - Fracture (not in the plan): at the catastrophe each plate gets a fracture intensity =
    crack cells (weighted by vented pressure) / sqrt(plate cells), normalized. It sets 55%
    of the initial plate speed (pressure 15%), and the per-cell `fracture` field (strongest
    within FRACTURE_FALLOFF_HOPS of the cracks, carried by advection, 0 for new crust)
    multiplies river and wave erosion by 1 + FRACTURE_ERODIBILITY·fracture
  - Mountains: continental uplift spreads OROGEN_WIDTH (2) cells inland on the overriding
    plate (×OROGEN_SPREAD per cell); MAX_STABLE_SLOPE 1.15 (~6 km drop between 220 km cells).
    One-cell-wide ridges under the old 0.7 limit were flattened to ~3.5 km peaks
  - Oceanic cooling relaxes toward -4500 m at 1.2%/tick of elapsed time, independent of
    plate speed (the plan's 0.5 m/tick never drained the post-flood ocean)
  - flowDir: ocean cells are -1; coastal land cells point at their ocean neighbor so rivers
    can be drawn to the coast. River incision + sediment transport live in erosion.ts only
  - RIVER_THRESHOLD = 5 precipitation-weighted cells (~10 upstream cells): post-catastrophe
    continents are too narrow on the reference grid for the plan's ~50 (riverThreshold(grid)
    scales it by gridScale²)
  - Mantle hydration (not in the plan): from the climate-lock era on, if the sea would leave
    less than MIN_LAND_FRACTION (25%) dry, 3% of the excess water per tick returns to the
    mantle. Without it, slow plates or extra water left all-ocean planets (0.3–8% land)
  - Soil creep is mass-conserving pairwise diffusion (it used to only lower land)
  - Collision winners are chosen per plate pair (continental crust beats oceanic; otherwise
    the more continental plate overrides), not per cell by height: per-cell height contests
    let winning rows thicken and win again, growing interleaved "fingers" of crust
  - Ocean–ocean convergence builds submarine arcs only (ARC_RATE 0.15, crest -1000 m);
    islands come from arc volcanism. Ridge uplift scales with spreading rate
    (RIDGE_FULL_SPREAD), and all oceanic crust except fresh or subducting cells cools:
    stalled boundaries used to stay shallow and drew straight lines across the oceans
  - River mouths build deltas up to 1 m below sea level and never lower the sea floor
  - Volcanism reads wind from state.windU/windV; magma rate 0.025, eruption sigma 1.0 hop,
    hotspot 150 m/tick (weaker values erased seamount chains via ocean cooling)
  - Temperature uses daily-mean insolation (handles polar day/night, so high tilt warms the
    poles). The plan's noon formula is kept as solarInsolation(). T = -45 + 0.17·I °C
  - Wind = idealized three-cell circulation shifted with the season + thermal pressure
    gradient (from sea-level-equivalent temperature, so cold peaks are not highs)
    deflected by Coriolis. Precipitation = upwind moisture advection with
    orographic rain-out (rain shadows emerge)
  - Mountains: wind loses up to 85% of its uphill component (WIND_BLOCK_RELIEF) and slows
    with height (WIND_ROUGHNESS_HEIGHT); descending lee air warms (FOEHN_WARMING) and dries
  - Ocean currents (not in the plan): interior currents follow the zonal wind only;
    meridional transport runs in boundary currents (western intensified, poleward in
    subtropical gyres; eastern equatorward with coastal upwelling, -7 °C). SST is
    advected along currents, mean anomaly removed (heat moved, not made), and onshore
    wind carries the anomaly inland. Currents and föhn use the previous tick's wind.
    The SST field is warm-started per WorldState object (WeakMap cache)
Verification (npm test):
  step1 grid · step5 tectonics · step6 hydrology · step7 volcanism · step8 erosion · step9 climate
