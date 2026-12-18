# Laws of the planet simulator — approved by the project owner 2026-12-18.
#
# Each law is an open claim about the integer reference models in bend/model.bend,
# which mirror the TypeScript engines. Per Bend convention, a human owns this file;
# PROOF.bend must prove every law, and `bend PROOF.bend` must
# print ALL PROOFS CHECK before committing.

import Base
import ./bend/model.bend as M

# 1. Raising the sea never needs less water.
#    Guards: solveSeaLevel (src/core/hydrology.ts) bisects on the flooded volume,
#    which is only correct if that volume never decreases as the sea rises.
law flooded_monotone:
  for +sea: Nat
  for +rise: Nat
  for +es: +List<Nat>
  {Nat.is_le(M.flooded(sea, es), M.flooded(Nat.add(sea, rise), es)) == True{} : Bool}

# 2. Moving water between two cells never creates or destroys it.
#    Guards: stepFountains migration/venting (src/generation/catastrophe.ts), the
#    water renormalization in plate advection (src/core/plates.ts) and soil creep
#    (src/core/erosion.ts). The destination must be a real cell.
law transfer_conserves:
  for +xs: +List<Nat>
  for +i: Nat
  for +j: Nat
  for in_range: {Nat.is_lt(j, M.len(xs)) == True{} : Bool}
  for k: Nat
  {M.total(M.transfer(i, j, k, xs)) == M.total(xs) : Nat}

# 3. River incision never cuts a cell below its outlet.
#    Guards: stepErosion (src/core/erosion.ts) caps a cut at 30% of the drop so
#    drainage stays intact (no new pits behind a river cell).
law incision_keeps_outlet:
  for +base: Nat
  for +e: Nat
  for above: {Nat.is_ge(e, base) == True{} : Bool}
  for k: Nat
  {Nat.is_ge(M.incise(e, base, k), base) == True{} : Bool}

# 4. Every river reaches the ocean.
#    Guards: priority-flood routing in stepHydrology (src/core/hydrology.ts).
#    Number cells in the order the flood pops them (cell 0 = ocean). If every
#    cell drains to an earlier-numbered cell (`downhill`), following the drainage
#    from any cell i reaches the ocean within i steps: no loops, no dead ends.
#    A TypeScript test checks the `downhill` premise on real simulation output.
law rivers_reach_ocean:
  for +ds: +List<Nat>
  for drains: {M.downhill(ds) == True{} : Bool}
  for +i: Nat
  {M.follow(i, i, ds) == True{} : Bool}
