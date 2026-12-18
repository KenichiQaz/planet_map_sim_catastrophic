# Integer reference models of the simulation's conservation and drainage rules.
# The TypeScript engines run in floating point; these Nat models state the same
# algorithms exactly so their invariants can be proven in LAWS.bend / PROOF.bend.
# Units: elevations and water in whole metres (offset so they are non-negative).

import Base

# ---- lists of cells -------------------------------------------------------

# Value at index i (0 past the end).
def at(i: Nat, +xs: +List<Nat>) -> Nat:
  match i xs:
    case _ Nil{}:
      0n
    case 0n Con{h, t}:
      h
    case 1n+p Con{h, t}:
      at(p, t)

# Sum of all cells.
def total(xs: +List<Nat>) -> Nat:
  match xs:
    case Nil{}:
      0n
    case Con{h, t}:
      Nat.add(h, total(t))

# Remove m from cell i (truncating at zero).
def sub_at(i: Nat, m: Nat, xs: +List<Nat>) -> +List<Nat>:
  match i xs:
    case _ Nil{}:
      Nil{}
    case 0n Con{h, t}:
      Nat.sub(h, m) <> t
    case 1n+p Con{h, t}:
      h <> sub_at(p, m, t)

# Add m to cell j (dropped if j is past the end).
def add_at(j: Nat, m: Nat, xs: +List<Nat>) -> +List<Nat>:
  match j xs:
    case _ Nil{}:
      Nil{}
    case 0n Con{h, t}:
      Nat.add(h, m) <> t
    case 1n+p Con{h, t}:
      h <> add_at(p, m, t)

# Number of cells.
def len(xs: +List<Nat>) -> Nat:
  match xs:
    case Nil{}:
      0n
    case Con{h, t}:
      1n+len(t)

# ---- sea level (src/core/hydrology.ts solveSeaLevel) ----------------------

# Water needed to raise the sea to `sea` over cells with elevations `es`:
# the sum of max(0, sea - e). solveSeaLevel bisects on this function.
def flooded(+sea: Nat, es: +List<Nat>) -> Nat:
  match es:
    case Nil{}:
      0n
    case Con{e, t}:
      Nat.add(Nat.sub(sea, e), flooded(sea, t))

# ---- moving water (fountains, plate advection, soil creep) ----------------

# Move up to k units from cell i to cell j. Never moves more than cell i holds.
def transfer(+i: Nat, j: Nat, k: Nat, +xs: +List<Nat>) -> +List<Nat>:
  +m = Nat.min(k, at(i, xs))
  add_at(j, m, sub_at(i, m, xs))

# ---- river incision (src/core/erosion.ts) ---------------------------------

# floor(3d / 10), by structural recursion (equal to Nat.div(Nat.mul(d, 3n), 10n);
# checked for d in 0..250). Written this way so proofs can reason about it.
def three_tenths(d: Nat) -> Nat:
  match d:
    case 10n+p:
      3n+three_tenths(p)
    case 9n:
      2n
    case 8n:
      2n
    case 7n:
      2n
    case 6n:
      1n
    case 5n:
      1n
    case 4n:
      1n
    case 3n:
      0n
    case 2n:
      0n
    case 1n:
      0n
    case 0n:
      0n

# Cut a cell at elevation e toward its outlet at `base` by up to k metres,
# capped at 30% of the drop (MAX_INCISION_FRACTION).
def incise(+e: Nat, +base: Nat, k: Nat) -> Nat:
  +drop = Nat.sub(e, base)
  +cap = three_tenths(drop)
  Nat.sub(e, Nat.min(k, cap))

# ---- drainage (src/core/hydrology.ts priority flood) ----------------------

# downhill(ds): every cell k > 0 drains to a cell with a smaller index.
# Cells are numbered in priority-flood pop order; cell 0 is the ocean.
def downhill_from(ds: +List<Nat>, +k: Nat) -> Bool:
  match ds:
    case Nil{}:
      True{}
    case Con{d, t}:
      Bool.and(Bool.or(Nat.is_eq(k, 0n), Nat.is_lt(d, k)), downhill_from(t, 1n+k))

def downhill(ds: +List<Nat>) -> Bool:
  downhill_from(ds, 0n)

# Follow the drainage from cell i for at most `fuel` steps; True once the ocean is reached.
def follow(fuel: Nat, +i: Nat, +ds: +List<Nat>) -> Bool:
  match fuel i:
    case _ 0n:
      True{}
    case 0n 1n+p:
      False{}
    case 1n+f 1n+p:
      follow(f, at(i, ds), ds)
