# Planet Map Sim: Catastrophic

A browser planet simulator that breaks a world apart and exports what is left as a fantasy map.

A water canopy collapses, the supercontinent fractures into plates, and fountains of subsurface water flood the surface. Then ten eras of tectonics, volcanism, erosion and climate shape the planet. Ocean currents and mountains shape the climate, meteors can strike at any time, and the result is exported as a 4096×2048 map in one of four styles and five projections.

**[▶ Try it in your browser](https://kenichiqaz.github.io/planet_map_sim_catastrophic/)**: no install needed.

![Exported fantasy map of seed 42](docs/images/map-seed-42.jpg)

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Quick start](#quick-start)
- [Usage](#usage)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [Testing](#testing)
- [Formal verification with Bend](#formal-verification-with-bend)
- [Contributing](#contributing)
- [License](#license)

## Features

- **Physically motivated pipeline.** It simulates plate tectonics (major, minor and micro plates; every venting crack pushes the plates on both sides apart; all plates step together on one clock; plates that scrape past each other drag, slow and tear slivers off one another, the heavier plate more; the most shattered plates move fastest and their broken crust erodes fastest; arriving continents dock and build ranges; trenches up to ~9 km; squeezed plates buckle into basins and swells, and ranges bend foreland basins), lakes whose floods breach their rims and carve canyons, broad mountain belts that reach 5–7 km, hotspot and boundary volcanism, a sea level that conserves water volume, priority-flood river routing with lakes, stream-power erosion, seasonal insolation, three-cell wind circulation, wind-driven ocean gyres with coastal upwelling, mountains that block and dry the wind (rain shadows, föhn), and Whittaker biomes.
- **Deterministic.** The same seed and parameters always produce the same planet.
- **Fast.** A full ten-era run takes about 40 seconds in Node (about a minute in the browser) on a 40,962-cell icosphere, inside a Web Worker, so the UI never blocks.
- **Interactive globe.** WebGL2 renders the planet live every 5 ticks, so you watch continents drift. You can view it by elevation, biome, temperature, precipitation or plate.
- **Keep the world going.** After a run you can add another era of deep time, or aim a meteor (small, large or cataclysmic) by clicking the globe. Impacts dig craters with rims and central peaks, throw out ejecta, trigger volcanism and cause an impact winter. Random strikes also happen during the eras.
- **Map studio.** Preview the map before downloading it, in parchment, atlas, satellite or ink style, on an equirectangular, Mercator, Equal Earth, Mollweide or twin-hemisphere projection, with or without the title cartouche.
- **Map export.** The map is rendered at 163,842-cell resolution, with hillshading, hachured mountains, contour lines, rivers, lakes and a parchment texture.
- **Zero runtime dependencies.** It uses plain TypeScript, raw WebGL2 and Canvas 2D. The only dev dependencies are Vite and TypeScript.
- **Proven invariants.** The core conservation and drainage rules are stated as laws and machine-checked in [Bend](#formal-verification-with-bend).

## Screenshots

| During the catastrophe | After all eras |
| --- | --- |
| ![Globe flooded during the catastrophe era](docs/images/app-catastrophe.jpg) | ![Globe with biomes after the final era](docs/images/app-finished.jpg) |
| Era 1: the fountains have flooded the whole planet. | Era 7: continents, lakes and biomes have formed. |

## Quick start

**Requirements:** Node.js 22.6 or newer (the test runner uses `--experimental-strip-types`), and a browser with WebGL2.

```bash
git clone https://github.com/KenichiQaz/planet_map_sim_catastrophic.git
cd planet_map_sim_catastrophic
npm install
npm run dev
```

Open http://localhost:5173, choose your parameters and press **Run simulation**. When the run finishes, press **Export map** to download `planet-<seed>.png`.

To build for production, run `npm run build`. The static site goes to `dist/`, and `npm run preview` serves it.

## Usage

### Parameters

| Parameter | Range | Default | Effect |
| --- | --- | --- | --- |
| Seed | integer ≥ 0 | random | Selects the planet. Same seed, same world. |
| Axial tilt | 0–90° | 0° | Seasonality. High tilt warms the poles and widens climate bands. |
| Major plates | 5–25 | 12 | Number of major plates the supercontinent fractures into. Twice as many minor plates and four times as many micro plates are carved out along their boundaries (12 → 12 + 24 + 48). |
| Subsurface water | ×0.5–×2 | ×1.0 | Water released by the fountains, which sets how deep the flood is. |
| Canopy water | 0–0.3 | 0.15 | Water mass of the collapsing canopy. |
| Tectonic speed | 1–100 | 50 | Scales plate motion in every era. |
| Meteor showers | off–×3 | ×1.0 | How often random meteors strike during the run (about three per run at ×1). |

The simulation keeps at least about 25% of the surface dry, even at extreme settings.

### URL options

You can link to a specific run, or automate one, with query parameters:

| Query | Effect |
| --- | --- |
| `?seed=42` | Preset the seed |
| `?tilt=23.5` | Preset the axial tilt |
| `?run` | Start the simulation on load |
| `?export` | Open the map studio when the run finishes |
| `?style=atlas` | Studio style: `parchment`, `atlas`, `satellite` or `ink` |
| `?projection=mollweide` | Studio projection: `equirectangular`, `mercator`, `equal-earth`, `mollweide` or `hemispheres` |
| `?title=off` | Export without the title cartouche |
| `?impact=large` | Strike a `small`, `large` or `cataclysmic` meteor when the run finishes |

For example, [`?seed=42&tilt=23.5&run&export`](https://kenichiqaz.github.io/planet_map_sim_catastrophic/?seed=42&tilt=23.5&run&export) reproduces the map at the top of this page.

## How it works

The simulation advances in ticks, grouped into ten eras. Each era has its own tectonic speed and erosion strength, and they change in small steps from one era to the next:

| # | Era | Ticks | What happens |
| --- | --- | --- | --- |
| 1 | Catastrophe | 10 | The canopy collapses, the supercontinent fractures and the fountains open |
| 2 | Rapid tectonics | 60 | Plates race apart; new ocean crust forms and cools |
| 3 | Rift widening | 40 | Plates begin to slow as young oceans widen between them |
| 4 | Flood recession | 50 | Water drains into the deepening ocean basins |
| 5 | Tectonic slowdown | 50 | Mountains rise at collisions and erosion takes over |
| 6 | Tectonic settling | 50 | Plates nearly stop; ranges and basins settle |
| 7 | Climate lock | 50 | Winds, rainfall and temperature settle |
| 8 | River maturation | 50 | River networks organize; deltas and lakes develop |
| 9 | Valley carving | 50 | Full-strength erosion deepens river valleys |
| 10 | Biome assignment | 10 | Every cell gets a Whittaker biome from temperature and rainfall |

Each tick runs these steps in order:

canopy collapse → fountains → (meteor) → tectonics → volcanism → hydrology → erosion → atmosphere (with ocean currents)

After the run, *Run another era* adds 100 ticks of slow drift and full erosion (deep time), and a meteor strike is followed by a 30-tick aftermath era.

The pipeline is a pure TypeScript generator (`worker/pipeline.ts`). The Web Worker and the Node test suite run exactly the same code. World state is stored as column-oriented `Float32Array`s, which are handed between the worker and the main thread without copying.

The map export takes the final state and does the following:

1. Upsamples it from the 40,962-cell simulation grid to a 163,842-cell grid.
2. Projects it with the chosen projection.
3. Draws the layers: biome colors with a domain-warped boundary, hillshade, contours (marching squares), hachures, rivers whose width grows with flow, coastlines and the style's finish.

## Project structure

```
src/
  core/         simulation engines: icosphere grid, plates, volcanism, hydrology, erosion, atmosphere
  generation/   initial supercontinent, canopy, and the catastrophe trigger
  rendering/    WebGL2 globe, rasterizer, contours, 2D map export
  ui/           parameter panel and app wiring
worker/         era pipeline (generator), Web Worker wrapper, message protocol
tests/          dependency-free Node test suite
bend/           integer reference models of the engines
LAWS.bend       invariants the simulation must uphold
PROOF.bend      machine-checked proofs of those invariants
docs/images/    README screenshots
```

Every source folder has an `AGENTS.md` that describes its contracts, its files and any deviations from [`PLAN.md`](PLAN.md), the original design.

## Testing

```bash
npm test                # full suite (≈23 tests, under a minute)
npm test -- hydrology   # only tests whose name matches the filter
npm run typecheck       # tsc --noEmit
```

The suite runs TypeScript directly in Node, so it needs no test framework. It covers the following:

- grid geometry and generation
- conservation of water through plate advection
- sea-level solving and river drainage
- erosion behavior
- climate bands and rain shadows
- full ten-era runs, including every slider at its extreme
- map rasterization

## Formal verification with Bend

[Bend](https://bend-lang.com) proves the key invariants of the simulation. Floating-point code can't be proven directly, so `bend/model.bend` restates the relevant algorithms over natural numbers. [`LAWS.bend`](LAWS.bend) then states four laws:

1. **`flooded_monotone`.** Raising the sea level never takes less water. The bisection sea-level solver relies on this.
2. **`transfer_conserves`.** Moving water between cells never creates or destroys it. This covers the fountains, plate advection and soil creep.
3. **`incision_keeps_outlet`.** River incision never cuts a cell below its outlet.
4. **`rivers_reach_ocean`.** If every cell drains to an earlier cell in priority-flood order, every river reaches the ocean, with no loops and no dead ends.

The premise of law 4 is also checked against real simulation output in `tests/hydrology.test.ts`.

```bash
bend PROOF.bend             # prints ALL PROOFS CHECK
bend PROOF.bend --verdict   # recheck with the verified kernel
```

## Contributing

1. Read the `AGENTS.md` in the folder you are changing. It lists that module's contracts.
2. Keep the simulation deterministic: use the seeded RNG in `src/core/random.ts`, never `Math.random`.
3. Before committing, run `npm test`, `npm run build` and `bend PROOF.bend`.
4. Laws in `LAWS.bend` are owned by the maintainer. Propose changes in an issue rather than editing them directly.

## License

Released under the [BSD 3-Clause License](LICENSE). You may use, modify and redistribute the code, including in commercial projects, as long as you keep the copyright notice and do not use the author's name to endorse derived products. Maps you export with the simulator are yours to use.
