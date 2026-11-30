// rubiks-cube-solver-01 entry v4: multi-view Kociemba two-phase solver with
// a third phase-1 pruning table (TwistFlipPrun, in the style of min2phase)
// and an adaptive deep pass over the worst-solved cubes. v4 keeps v3's
// search shapes exactly and adds a ~1.45x faster search engine (a small
// slice move table plus early-exit phase-1/phase-2 heuristics — the search
// tree is unchanged, so the outputs are byte-identical to v3's at the same
// budgets), which cuts the wall from ~47 s to ~32 s; the freed budget fully
// funds the B deep rounds, which v3's 280M-node budget cut off partway
// (only 12 of 20 B slices ran). Two extra slice shapes (depth 12 reversed,
// depth 13 default) were tried and dropped: they found nothing new on the
// practice set and cost too much wall for lottery tickets.
//
// Reads every instance under /input/<id>/cube.txt (MAKEFUN_INPUT_DIR) and
// writes /output/<id>/solution.txt (MAKEFUN_OUTPUT_DIR), one move string per
// cube in the half-turn metric. Node 22 runs `node /bot/main.ts` with no
// network, 1 CPU, 512 MB and a 60 s wall budget for the whole set of 10.
//
// Strategy (see solver.mjs): the kit's two-phase search (twophase.mjs) run
// over six views of each cube — one per face chosen as U — keeping the
// shortest solution inside a fixed node budget; then the same search over
// six views of the INVERSE cube, whose solutions invert to solutions of the
// original. That standard pass runs at 1,500,000 nodes per view.
//
// Then the adaptive deep pass: the cubes the standard pass solved worst
// (longest solutions) get extra targeted search, paid for out of ONE fixed
// node budget shared across the set (DEEP_NODES below) — never the clock, so
// two executions write the same bytes. The deep pass runs in ROUNDS, one
// slice shape at a time, round-robin over the ranked cubes, so the budget
// spreads across cubes instead of being spent on the first cube alone:
//   Rounds A — the "d1 >= 12" slice (8M nodes) on the two most promising
//     views of each direction (forward and inverse), best view first. The
//     slice completes phase-1 depth 12, where the short phase-2 completions
//     live: on the practice set this finds 17-move (12,5) and 16-move
//     (12,4) solutions the standard pass misses.
//   Rounds B — the "d1 >= 13" slice (10M nodes) in the reversed face order,
//     same views. It explores a different part of phase-1 depth 13 and
//     finds solutions (13,3) and (13,6) the default order misses.
// The slice shapes, the 18-move cutoff and the budget are structural —
// decided from each cube's own solution length and search results, never
// from an instance id — so the same program adapts to any drawn set.
//
// If a search ever finds nothing (it never has on the practice set), fall
// back to the house baseline's own first-solution call so every instance is
// still answered in the stated format.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';
import { solveStandard, solveDeepSlice, sixViews, invertCube, DEEP_A, DEEP_B } from './solver.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Fixed, deterministic search budgets (node counts, never wall-clock time).
const PER_VIEW_NODES = 1500000; // standard pass, per view
const DEEP_NODES = 360000000; // whole deep pass, shared across the set (v4: raised from 280M — the faster engine affords fully funding the B rounds, which v3's budget cut off partway; that is the whole point of the speedup)
const DEEP_MIN_LEN = 18; // only cubes the standard pass left this long get deep slices

initTables();

const ids = readdirSync(I).sort();
const state = new Map();
for (const id of ids) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const r = solveStandard(facelets, { perViewNodes: PER_VIEW_NODES, stopAt: 14 });
  state.set(id, { facelets, ...r, stdLen: r.moves === null ? 99 : r.moves.length });
}

// Rank the cubes the standard pass left worst: longest solution first,
// ties by instance id (deterministic, and independent of any draw).
const ranked = [...state.entries()]
  .filter(([, s]) => s.stdLen >= DEEP_MIN_LEN)
  .sort((a, b) => b[1].stdLen - a[1].stdLen || (a[0] < b[0] ? -1 : 1))
  .map(([id]) => id);

const views = sixViews();
function bestViews(perView) {
  if (!perView || perView.length === 0) return [];
  return perView.map((len, v) => [len, v]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 2).map(([, v]) => v);
}

let deepLeft = DEEP_NODES;
function runSlice(id, dir, viewIdx, slice) {
  if (deepLeft < slice.nodes) return;
  const s = state.get(id);
  const cube = Cube.fromFacelets(s.facelets);
  const src = dir === 'inv' ? invertCube(cube).toFacelets() : s.facelets;
  const r = solveDeepSlice(cube, src, views[viewIdx], dir === 'inv', slice);
  deepLeft -= r.nodes;
  if (r.moves !== null && (s.moves === null || r.moves.length < s.moves.length)) s.moves = r.moves;
}

// Deep rounds: one slice shape at a time, round-robin over the ranked
// cubes. A round runs a slice only while the shared budget affords it;
// a slice that does not fit is skipped and the round moves on, so a
// cheaper later round can still use what is left.
const ROUNDS = [
  [DEEP_A, 'fwd', 0], [DEEP_A, 'fwd', 1], [DEEP_A, 'inv', 0], [DEEP_A, 'inv', 1],
  [DEEP_B, 'fwd', 0], [DEEP_B, 'fwd', 1], [DEEP_B, 'inv', 0], [DEEP_B, 'inv', 1],
];
for (const [slice, dir, rank] of ROUNDS) {
  for (const id of ranked) {
    const s = state.get(id);
    const vs = bestViews(dir === 'inv' ? s.perViewInv : s.perViewFwd);
    if (rank < vs.length) runSlice(id, dir, vs[rank], slice);
  }
}

for (const id of ids) {
  let moves = state.get(id).moves;
  if (moves === null) {
    const facelets = state.get(id).facelets;
    const cube = Cube.fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const r = solve(cube, { maxLength: 22, first: true });
    moves = r.moves ?? [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
