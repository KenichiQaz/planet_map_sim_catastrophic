# Proofs of LAWS.bend. Gate: `bend PROOF.bend` must print ALL PROOFS CHECK.
#
# Base ships almost no arithmetic lemmas, so this file first builds a small
# library (Bool, order, addition, subtraction), then proves each law.

import Base
import ./LAWS.bend as Laws
import ./bend/model.bend as M

# ---- Bool ------------------------------------------------------------------

def IsTrue(b: Bool) -> Type:
  match b:
    case False{}:
      Unit
    case True{}:
      Empty

def elim_empty(-G: Type, e: Empty) -> G:
  match e:

law false_ne_true:
  for h: {False{} == True{} : Bool}
  Empty

def false_ne_true(h):
  %h : IsTrue(_)
  Unit{}

# Ex falso: a hypothesis False == True proves anything.
def absurd(-G: Type, h: {False{} == True{} : Bool}) -> G:
  elim_empty(G, false_ne_true(h))

# ---- order -----------------------------------------------------------------

law le_refl:
  for +a: Nat
  {Nat.is_le(a, a) == True{} : Bool}

def le_refl(a):
  match a:
    case 0n:
      {==}
    case 1n+p:
      le_refl(p)

law le_zero:
  for +x: Nat
  {Nat.is_le(0n, x) == True{} : Bool}

def le_zero(x):
  match x:
    case 0n:
      {==}
    case 1n+p:
      {==}

law le_zero_eq:
  for +m: Nat
  for h: {Nat.is_le(m, 0n) == True{} : Bool}
  {m == 0n : Nat}

def le_zero_eq(m, h):
  match m:
    case 0n:
      {==}
    case 1n+p:
      absurd({1n+p == 0n : Nat}, h)

law not_lt_zero:
  for +x: Nat
  for h: {Nat.is_lt(x, 0n) == True{} : Bool}
  Empty

def not_lt_zero(x, h):
  match x:
    case 0n:
      false_ne_true(h)
    case 1n+p:
      false_ne_true(h)

law le_succ_r:
  for +x: Nat
  for +y: Nat
  for h: {Nat.is_le(x, y) == True{} : Bool}
  {Nat.is_le(x, 1n+y) == True{} : Bool}

def le_succ_r(x, y, h):
  match x y:
    case 0n _:
      {==}
    case 1n+xp 0n:
      absurd({Nat.is_le(1n+xp, 1n) == True{} : Bool}, h)
    case 1n+xp 1n+yp:
      le_succ_r(xp, yp, h)

law le_trans:
  for +a: Nat
  for +b: Nat
  for +c: Nat
  for hab: {Nat.is_le(a, b) == True{} : Bool}
  for hbc: {Nat.is_le(b, c) == True{} : Bool}
  {Nat.is_le(a, c) == True{} : Bool}

def le_trans(a, b, c, hab, hbc):
  match a b c:
    case 0n _ _:
      le_zero(c)
    case 1n+ap 0n _:
      absurd({Nat.is_le(1n+ap, c) == True{} : Bool}, hab)
    case 1n+ap 1n+bp 0n:
      absurd({Nat.is_le(1n+ap, 0n) == True{} : Bool}, hbc)
    case 1n+ap 1n+bp 1n+cp:
      le_trans(ap, bp, cp, hab, hbc)

law lt_succ_le:
  for +a: Nat
  for +p: Nat
  for h: {Nat.is_lt(a, 1n+p) == True{} : Bool}
  {Nat.is_le(a, p) == True{} : Bool}

def lt_succ_le(a, p, h):
  match a p:
    case 0n _:
      le_zero(p)
    case 1n+ap 0n:
      elim_empty({Nat.is_le(1n+ap, 0n) == True{} : Bool}, not_lt_zero(ap, h))
    case 1n+ap 1n+pp:
      lt_succ_le(ap, pp, h)

law ge_of_le:
  for +a: Nat
  for +b: Nat
  for h: {Nat.is_le(b, a) == True{} : Bool}
  {Nat.is_ge(a, b) == True{} : Bool}

def ge_of_le(a, b, h):
  match a b:
    case 0n 0n:
      {==}
    case 0n 1n+bp:
      absurd({Nat.is_ge(0n, 1n+bp) == True{} : Bool}, h)
    case 1n+ap 0n:
      {==}
    case 1n+ap 1n+bp:
      ge_of_le(ap, bp, h)

law le_of_ge:
  for +a: Nat
  for +b: Nat
  for h: {Nat.is_ge(a, b) == True{} : Bool}
  {Nat.is_le(b, a) == True{} : Bool}

def le_of_ge(a, b, h):
  match a b:
    case 0n 0n:
      {==}
    case 0n 1n+bp:
      absurd({Nat.is_le(1n+bp, 0n) == True{} : Bool}, h)
    case 1n+ap 0n:
      {==}
    case 1n+ap 1n+bp:
      le_of_ge(ap, bp, h)

law min_le_r:
  for +k: Nat
  for +c: Nat
  {Nat.is_le(Nat.min(k, c), c) == True{} : Bool}

def min_le_r(k, c):
  match k c:
    case 0n _:
      le_zero(c)
    case 1n+kp 0n:
      {==}
    case 1n+kp 1n+cp:
      min_le_r(kp, cp)

# ---- addition and subtraction ----------------------------------------------

law add_zero_r:
  for +a: Nat
  {Nat.add(a, 0n) == a : Nat}

def add_zero_r(a):
  match a:
    case 0n:
      {==}
    case 1n+p:
      %add_zero_r(p) : {1n+Nat.add(p, 0n) == 1n+_ : Nat}
      {==}

law add_succ_r:
  for +a: Nat
  for +b: Nat
  {Nat.add(a, 1n+b) == 1n+Nat.add(a, b) : Nat}

def add_succ_r(a, b):
  match a:
    case 0n:
      {==}
    case 1n+p:
      %add_succ_r(p, b) : {1n+Nat.add(p, 1n+b) == 1n+_ : Nat}
      {==}

law add_comm:
  for +a: Nat
  for +b: Nat
  {Nat.add(a, b) == Nat.add(b, a) : Nat}

def add_comm(a, b):
  match a:
    case 0n:
      Equal.sym(Nat, Nat.add(b, 0n), b, add_zero_r(b))
    case 1n+p:
      %Equal.sym(Nat, Nat.add(b, 1n+p), 1n+Nat.add(b, p), add_succ_r(b, p)) : {1n+Nat.add(p, b) == _ : Nat}
      %add_comm(p, b) : {1n+Nat.add(p, b) == 1n+_ : Nat}
      {==}

law add_assoc:
  for +a: Nat
  for +b: Nat
  for +c: Nat
  {Nat.add(Nat.add(a, b), c) == Nat.add(a, Nat.add(b, c)) : Nat}

def add_assoc(a, b, c):
  match a:
    case 0n:
      {==}
    case 1n+p:
      %add_assoc(p, b, c) : {1n+Nat.add(Nat.add(p, b), c) == 1n+_ : Nat}
      {==}

# (a + m) + t == (a + t) + m
law add_swap:
  for +a: Nat
  for +m: Nat
  for +t: Nat
  {Nat.add(Nat.add(a, m), t) == Nat.add(Nat.add(a, t), m) : Nat}

def add_swap(a, m, t):
  match a:
    case 0n:
      add_comm(m, t)
    case 1n+p:
      %add_swap(p, m, t) : {1n+Nat.add(Nat.add(p, m), t) == 1n+_ : Nat}
      {==}

law sub_zero_r:
  for +y: Nat
  {Nat.sub(y, 0n) == y : Nat}

def sub_zero_r(y):
  match y:
    case 0n:
      {==}
    case 1n+p:
      {==}

# (x - m) + m == x, when m <= x
law sub_add_cancel:
  for +x: Nat
  for +m: Nat
  for h: {Nat.is_le(m, x) == True{} : Bool}
  {Nat.add(Nat.sub(x, m), m) == x : Nat}

def sub_add_cancel(x, m, h):
  match x m:
    case 0n _:
      le_zero_eq(m, h)
    case 1n+xp 0n:
      add_zero_r(1n+xp)
    case 1n+xp 1n+mp:
      %Equal.sym(Nat, Nat.add(Nat.sub(xp, mp), 1n+mp), 1n+Nat.add(Nat.sub(xp, mp), mp), add_succ_r(Nat.sub(xp, mp), mp)) : {_ == 1n+xp : Nat}
      %sub_add_cancel(xp, mp, h) : {1n+Nat.add(Nat.sub(xp, mp), mp) == 1n+_ : Nat}
      {==}

# b + (e - b) == e, when b <= e
law add_sub_cancel_l:
  for +b: Nat
  for +e: Nat
  for h: {Nat.is_le(b, e) == True{} : Bool}
  {Nat.add(b, Nat.sub(e, b)) == e : Nat}

def add_sub_cancel_l(b, e, h):
  match b e:
    case 0n _:
      sub_zero_r(e)
    case 1n+bp 0n:
      absurd({Nat.add(1n+bp, Nat.sub(0n, 1n+bp)) == 0n : Nat}, h)
    case 1n+bp 1n+ep:
      %add_sub_cancel_l(bp, ep, h) : {1n+Nat.add(bp, Nat.sub(ep, bp)) == 1n+_ : Nat}
      {==}

# (b + d) - x == b + (d - x), when x <= d
law add_sub_assoc:
  for +b: Nat
  for +d: Nat
  for +x: Nat
  for h: {Nat.is_le(x, d) == True{} : Bool}
  {Nat.sub(Nat.add(b, d), x) == Nat.add(b, Nat.sub(d, x)) : Nat}

def add_sub_assoc(b, d, x, h):
  match d x:
    case 0n 0n:
      %Equal.sym(Nat, 0n, Nat.sub(0n, 0n), {==}) : {Nat.sub(Nat.add(b, 0n), 0n) == Nat.add(b, _) : Nat}
      sub_zero_r(Nat.add(b, 0n))
    case 1n+dp 0n:
      sub_zero_r(Nat.add(b, 1n+dp))
    case 0n 1n+xp:
      absurd({Nat.sub(Nat.add(b, 0n), 1n+xp) == Nat.add(b, Nat.sub(0n, 1n+xp)) : Nat}, h)
    case 1n+dp 1n+xp:
      %Equal.sym(Nat, Nat.add(b, 1n+dp), 1n+Nat.add(b, dp), add_succ_r(b, dp)) : {Nat.sub(_, 1n+xp) == Nat.add(b, Nat.sub(dp, xp)) : Nat}
      add_sub_assoc(b, dp, xp, h)

# ---- order meets addition --------------------------------------------------

law le_add_r:
  for +a: Nat
  for +r: Nat
  {Nat.is_le(a, Nat.add(a, r)) == True{} : Bool}

def le_add_r(a, r):
  match a:
    case 0n:
      le_zero(r)
    case 1n+p:
      le_add_r(p, r)

law le_add_l:
  for +b: Nat
  for +c: Nat
  {Nat.is_le(c, Nat.add(b, c)) == True{} : Bool}

def le_add_l(b, c):
  match b:
    case 0n:
      le_refl(c)
    case 1n+p:
      le_succ_r(c, Nat.add(p, c), le_add_l(p, c))

law le_add_mono_l:
  for +a: Nat
  for +b: Nat
  for +c: Nat
  for h: {Nat.is_le(a, b) == True{} : Bool}
  {Nat.is_le(Nat.add(a, c), Nat.add(b, c)) == True{} : Bool}

def le_add_mono_l(a, b, c, h):
  match a b:
    case 0n _:
      le_add_l(b, c)
    case 1n+ap 0n:
      absurd({Nat.is_le(Nat.add(1n+ap, c), Nat.add(0n, c)) == True{} : Bool}, h)
    case 1n+ap 1n+bp:
      le_add_mono_l(ap, bp, c, h)

law le_add_mono_r:
  for +a: Nat
  for +c: Nat
  for +d: Nat
  for h: {Nat.is_le(c, d) == True{} : Bool}
  {Nat.is_le(Nat.add(a, c), Nat.add(a, d)) == True{} : Bool}

def le_add_mono_r(a, c, d, h):
  match a:
    case 0n:
      h
    case 1n+p:
      le_add_mono_r(p, c, d, h)

# a - e <= (a + r) - e
law sub_mono_l:
  for +a: Nat
  for +e: Nat
  for +r: Nat
  {Nat.is_le(Nat.sub(a, e), Nat.sub(Nat.add(a, r), e)) == True{} : Bool}

def sub_mono_l(a, e, r):
  match a e:
    case 0n _:
      le_zero(Nat.sub(Nat.add(0n, r), e))
    case 1n+ap 0n:
      le_add_r(ap, r)
    case 1n+ap 1n+ep:
      sub_mono_l(ap, ep, r)

# (1 + e) - c == 1 + (e - c), when c <= e
law sub_succ_l:
  for +e: Nat
  for +c: Nat
  for h: {Nat.is_le(c, e) == True{} : Bool}
  {Nat.sub(1n+e, c) == 1n+Nat.sub(e, c) : Nat}

def sub_succ_l(e, c, h):
  match e c:
    case _ 0n:
      %Equal.sym(Nat, Nat.sub(e, 0n), e, sub_zero_r(e)) : {1n+e == 1n+_ : Nat}
      {==}
    case 0n 1n+cp:
      absurd({Nat.sub(1n, 1n+cp) == 1n+Nat.sub(0n, 1n+cp) : Nat}, h)
    case 1n+ep 1n+cp:
      sub_succ_l(ep, cp, h)

# b + c <= e  implies  b <= e - c
law le_sub_of_add_le:
  for +b: Nat
  for +c: Nat
  for +e: Nat
  for +h: {Nat.is_le(Nat.add(b, c), e) == True{} : Bool}
  {Nat.is_le(b, Nat.sub(e, c)) == True{} : Bool}

def le_sub_of_add_le(b, c, e, h):
  match b e:
    case 0n _:
      le_zero(Nat.sub(e, c))
    case 1n+bp 0n:
      absurd({Nat.is_le(1n+bp, Nat.sub(0n, c)) == True{} : Bool}, h)
    case 1n+bp 1n+ep:
      +hc = le_trans(c, Nat.add(bp, c), ep, le_add_l(bp, c), h)
      %Equal.sym(Nat, Nat.sub(1n+ep, c), 1n+Nat.sub(ep, c), sub_succ_l(ep, c, hc)) : {Nat.is_le(1n+bp, _) == True{} : Bool}
      le_sub_of_add_le(bp, c, ep, h)

# ---- law 1: flooded_monotone -----------------------------------------------

def Laws.flooded_monotone(sea, rise, es):
  match es:
    case Nil{}:
      {==}
    case Con{e, t}:
      +x = Nat.sub(sea, e)
      +y = Nat.sub(Nat.add(sea, rise), e)
      +f = M.flooded(sea, t)
      +g = M.flooded(Nat.add(sea, rise), t)
      le_trans(Nat.add(x, f), Nat.add(y, f), Nat.add(y, g), le_add_mono_l(x, y, f, sub_mono_l(sea, e, rise)), le_add_mono_r(y, f, g, Laws.flooded_monotone(sea, rise, t)))

# ---- law 2: transfer_conserves ---------------------------------------------

# Removing m (no more than the cell holds) lowers the total by exactly m.
law total_sub_at:
  for +i: Nat
  for +m: Nat
  for +xs: +List<Nat>
  for h: {Nat.is_le(m, M.at(i, xs)) == True{} : Bool}
  {Nat.add(M.total(M.sub_at(i, m, xs)), m) == M.total(xs) : Nat}

def total_sub_at(i, m, xs, h):
  match i xs:
    case _ Nil{}:
      le_zero_eq(m, h)
    case 0n Con{x, t}:
      %add_swap(Nat.sub(x, m), m, M.total(t)) : {_ == Nat.add(x, M.total(t)) : Nat}
      %sub_add_cancel(x, m, h) : {Nat.add(Nat.add(Nat.sub(x, m), m), M.total(t)) == Nat.add(_, M.total(t)) : Nat}
      {==}
    case 1n+p Con{x, t}:
      %Equal.sym(Nat, Nat.add(Nat.add(x, M.total(M.sub_at(p, m, t))), m), Nat.add(x, Nat.add(M.total(M.sub_at(p, m, t)), m)), add_assoc(x, M.total(M.sub_at(p, m, t)), m)) : {_ == Nat.add(x, M.total(t)) : Nat}
      %total_sub_at(p, m, t, h) : {Nat.add(x, Nat.add(M.total(M.sub_at(p, m, t)), m)) == Nat.add(x, _) : Nat}
      {==}

# Adding m to a real cell raises the total by exactly m.
law total_add_at:
  for +j: Nat
  for +m: Nat
  for +xs: +List<Nat>
  for h: {Nat.is_lt(j, M.len(xs)) == True{} : Bool}
  {M.total(M.add_at(j, m, xs)) == Nat.add(M.total(xs), m) : Nat}

def total_add_at(j, m, xs, h):
  match j xs:
    case _ Nil{}:
      elim_empty({M.total(M.add_at(j, m, Nil{})) == Nat.add(0n, m) : Nat}, not_lt_zero(j, h))
    case 0n Con{x, t}:
      add_swap(x, m, M.total(t))
    case 1n+p Con{x, t}:
      %Equal.sym(Nat, M.total(M.add_at(p, m, t)), Nat.add(M.total(t), m), total_add_at(p, m, t, h)) : {Nat.add(x, _) == Nat.add(Nat.add(x, M.total(t)), m) : Nat}
      Equal.sym(Nat, Nat.add(Nat.add(x, M.total(t)), m), Nat.add(x, Nat.add(M.total(t), m)), add_assoc(x, M.total(t), m))

law len_sub_at:
  for +i: Nat
  for +m: Nat
  for +xs: +List<Nat>
  {M.len(xs) == M.len(M.sub_at(i, m, xs)) : Nat}

def len_sub_at(i, m, xs):
  match i xs:
    case _ Nil{}:
      {==}
    case 0n Con{x, t}:
      {==}
    case 1n+p Con{x, t}:
      %len_sub_at(p, m, t) : {1n+M.len(t) == 1n+_ : Nat}
      {==}

law cast_lt_r:
  for +j: Nat
  for -a: Nat
  for -b: Nat
  for e: {a == b : Nat}
  for h: {Nat.is_lt(j, a) == True{} : Bool}
  {Nat.is_lt(j, b) == True{} : Bool}

def cast_lt_r(j, a, b, e, h):
  %e : {Nat.is_lt(j, _) == True{} : Bool}
  h

law transfer_conserves_aux:
  for +xs: +List<Nat>
  for +i: Nat
  for +j: Nat
  for in_range: {Nat.is_lt(j, M.len(xs)) == True{} : Bool}
  for +k: Nat
  {M.total(M.transfer(i, j, k, xs)) == M.total(xs) : Nat}

def transfer_conserves_aux(xs, i, j, in_range, k):
  +m = Nat.min(k, M.at(i, xs))
  +ys = M.sub_at(i, m, xs)
  range = cast_lt_r(j, M.len(xs), M.len(ys), len_sub_at(i, m, xs), in_range)
  Equal.trans(Nat, M.total(M.add_at(j, m, ys)), Nat.add(M.total(ys), m), M.total(xs), total_add_at(j, m, ys, range), total_sub_at(i, m, xs, min_le_r(k, M.at(i, xs))))

def Laws.transfer_conserves(xs, i, j, in_range, k):
  transfer_conserves_aux(xs, i, j, in_range, k)

# ---- law 3: incision_keeps_outlet ------------------------------------------

law le_of_eq:
  for +x: Nat
  for -y: Nat
  for e: {x == y : Nat}
  {Nat.is_le(x, y) == True{} : Bool}

def le_of_eq(x, y, e):
  %e : {Nat.is_le(x, _) == True{} : Bool}
  le_refl(x)

law three_tenths_le:
  for +d: Nat
  {Nat.is_le(M.three_tenths(d), d) == True{} : Bool}

def three_tenths_le(d):
  match d:
    case 10n+p:
      le_trans(M.three_tenths(p), p, 7n+p, three_tenths_le(p), le_add_l(7n, p))
    case 9n:
      {==}
    case 8n:
      {==}
    case 7n:
      {==}
    case 6n:
      {==}
    case 5n:
      {==}
    case 4n:
      {==}
    case 3n:
      {==}
    case 2n:
      {==}
    case 1n:
      {==}
    case 0n:
      {==}

law incision_aux:
  for +base: Nat
  for +e: Nat
  for +above: {Nat.is_ge(e, base) == True{} : Bool}
  for +k: Nat
  {Nat.is_ge(M.incise(e, base, k), base) == True{} : Bool}

def incision_aux(base, e, above, k):
  +d = Nat.sub(e, base)
  +c = Nat.min(k, M.three_tenths(d))
  +hb = le_of_ge(e, base, above)
  +hc = le_trans(c, M.three_tenths(d), d, min_le_r(k, M.three_tenths(d)), three_tenths_le(d))
  +hs = le_trans(Nat.add(base, c), Nat.add(base, d), e, le_add_mono_r(base, c, d, hc), le_of_eq(Nat.add(base, d), e, add_sub_cancel_l(base, e, hb)))
  ge_of_le(Nat.sub(e, c), base, le_sub_of_add_le(base, c, e, hs))

def Laws.incision_keeps_outlet(base, e, above, k):
  incision_aux(base, e, above, k)

# ---- law 4: rivers_reach_ocean ---------------------------------------------

law and_true_l:
  for +a: Bool
  for -b: Bool
  for h: {Bool.and(a, b) == True{} : Bool}
  {a == True{} : Bool}

def and_true_l(a, b, h):
  match a:
    case False{}:
      absurd({False{} == True{} : Bool}, h)
    case True{}:
      {==}

law and_true_r:
  for +a: Bool
  for -b: Bool
  for h: {Bool.and(a, b) == True{} : Bool}
  {b == True{} : Bool}

def and_true_r(a, b, h):
  match a:
    case False{}:
      absurd({b == True{} : Bool}, h)
    case True{}:
      h

# In a list checked from index 1+k on, the cell at offset q drains below index q+1+k.
law drains_from:
  for +ds: +List<Nat>
  for +k: Nat
  for +q: Nat
  for +h: {M.downhill_from(ds, 1n+k) == True{} : Bool}
  {Nat.is_lt(M.at(q, ds), Nat.add(q, 1n+k)) == True{} : Bool}

def drains_from(ds, k, q, h):
  match ds q:
    case Nil{} 0n:
      {==}
    case Nil{} 1n+p:
      {==}
    case Con{d, t} 0n:
      and_true_l(Nat.is_lt(d, 1n+k), M.downhill_from(t, 2n+k), h)
    case Con{d, t} 1n+p:
      %add_succ_r(p, 1n+k) : {Nat.is_lt(M.at(p, t), _) == True{} : Bool}
      drains_from(t, 1n+k, p, and_true_r(Nat.is_lt(d, 1n+k), M.downhill_from(t, 2n+k), h))

# Every land cell drains to a strictly lower-numbered cell.
law drains_down:
  for +ds: +List<Nat>
  for +p: Nat
  for +drains: {M.downhill(ds) == True{} : Bool}
  {Nat.is_lt(M.at(1n+p, ds), 1n+p) == True{} : Bool}

def drains_down(ds, p, drains):
  match ds:
    case Nil{}:
      {==}
    case Con{d, t}:
      %add_zero_r(p) : {Nat.is_lt(M.at(p, t), 1n+_) == True{} : Bool}
      %add_succ_r(p, 0n) : {Nat.is_lt(M.at(p, t), _) == True{} : Bool}
      drains_from(t, 0n, p, drains)

# With fuel >= i, following the drainage from i reaches the ocean.
law reach:
  for +fuel: Nat
  for +i: Nat
  for +ds: +List<Nat>
  for +drains: {M.downhill(ds) == True{} : Bool}
  for +hi: {Nat.is_le(i, fuel) == True{} : Bool}
  {M.follow(fuel, i, ds) == True{} : Bool}

def reach(fuel, i, ds, drains, hi):
  match fuel i:
    case _ 0n:
      {==}
    case 0n 1n+p:
      absurd({M.follow(0n, 1n+p, ds) == True{} : Bool}, hi)
    case 1n+f 1n+p:
      +nx = M.at(1n+p, ds)
      reach(f, nx, ds, drains, le_trans(nx, p, f, lt_succ_le(nx, p, drains_down(ds, p, drains)), hi))

def Laws.rivers_reach_ocean(ds, drains, i):
  reach(i, i, ds, drains, le_refl(i))
