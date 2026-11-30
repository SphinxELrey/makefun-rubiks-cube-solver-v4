# makefun-rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/SphinxELrey/makefun-rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/SphinxELrey/makefun-rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A fast Rubik's Cube solver for [Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) ($175, 50 places). One program answers all 10 cubes of a set in a single 60-second run: each cube is a 16–18-move scramble, and the score is 200 + 800 × (par/moves)² per solved cube (par = scramble length − 2), so every move saved is worth real points. A reward needs a score strictly above the house baseline, make.fun's two-phase 1.0.0.

## How it works

Herbert Kociemba's two-phase algorithm, run over **six views** of each cube — one per face chosen as U. Phase 2 only turns U/D freely and the other faces by half turns, so which face is "up" changes the subgroup the search lives in, and a cube that needs a long phase 1 in one view is often short in another. The solver keeps the shortest solution it finds inside a fixed node budget (1,500,000 nodes per view), and stops early at 14 moves — perfect for any cube in this contest.

**Inverse pass.** After the six views, the same search runs over six views of the *inverse* cube (the state that undoes the scramble), and each solution found there is inverted back to a solution of the original cube. The inverse search explores a genuinely different tree for the same optimum, and it regularly finds shorter solutions the forward search misses. The inverse is computed exactly from the cubie model (`invertCube` in `solver.mjs`: invert each permutation, negate each corner twist), and every inverted solution is verified to solve the original cube before it is kept.

**v3 adds a third phase-1 pruning table and an adaptive deep pass.** The phase-1 heuristic is now the max of three tables — slice+twist, slice+flip, and the joint corner/edge-orientation table `TwistFlipPrun` (see "What v3 learned from other solvers" below) — which roughly halves the cost of completing phase-1 depth 12. After the standard pass, the cubes left worst-solved (18 moves or more) get extra targeted search out of one fixed node budget shared across the set (280M nodes): deep slices that start phase 1 at depth 12 (8M nodes, completing depth 12, where the short phase-2 completions live) and at depth 13 in the reversed face order (10M nodes, a different slice of depth 13), run round-robin over the worst cubes so the budget spreads instead of being spent on the first cube alone. Slice shapes, cutoff and budget are structural — decided from each cube's own solution length and search results, never from an instance id.

- `main.ts` — entry point: reads `/input/<id>/cube.txt`, writes `/output/<id>/solution.txt` (moves in the half-turn metric, space-separated); runs the standard pass for all cubes, then the deep rounds over the worst ones.
- `solver.mjs` — the multi-view driver and the 3D rotation machinery (facelet-string rotations with colour renaming, move mapping back to the original cube), written for this entry; also the standard pass (with per-view tracking) and the deep-slice runner.
- `twophase.mjs` — the kit's two-phase search (cubejs 1.3.2 via make.fun's kit, MIT), used as the search engine; it keeps searching after its first solution for shorter ones until its node budget is spent. v3 adds the TwistFlipPrun table (built by BFS at init, ~1 s), a `d1Start` option so a search can start phase 1 at a deep level, and a permuted face order for the move lists.
- `cube.mjs` — the kit's cubie model shared by the generator, the checker and the solver (MIT), with `NOTICE` carrying the upstream copyright lines.

No network, no clock, no environment reads: every budget is counted in search nodes, so two executions write the same bytes (verified: two runs on the practice set produce byte-identical outputs).

## Practice-set results

Measured on the kit's practice set (10 cubes, scrambles 16–18 moves, par 14–16), scored with the kit's own scorer:

| Solver | Total moves | Score (of 1,000,000) | Wall |
| --- | --- | --- | --- |
| House baseline (two-phase 1.0.0, first solution ≤ 22) | 218 | 564,967 | ~2 s |
| v1, 2M nodes/view | 192 | 679,977 | ~10 s |
| v1, 3M nodes/view (submitted as the first entry) | 191 | 684,838 | ~15 s |
| v2, 3M nodes/view + inverse pass | 185 | 715,552 | ~25 s |
| v3, TwistFlip + adaptive deep pass | 176 | 768,410 | ~47 s |
| **v4, v3 + ~1.45x faster engine + fully funded B rounds (this entry)** | **176** | **768,410** | **~39 s** |

Per-cube v4 lengths (par in brackets): i001 16 [14], i002 17 [15], i003 16 [14], i004 20 [14], i005 17 [16], i006 19 [14], i007 16 [14], i008 19 [15], i009 19 [16], i010 17 [15] — all 10 solved, byte-identical solutions to v3's. v4 does **not** beat v3's practice score: the two-phase search is mined out on this set (see below). What v4 buys is safety and headroom for the unseen graded set: the same answers in ~39 s instead of ~47 s (~21 s of margin to the 60 s wall instead of ~12 s), and the B deep rounds fully funded — v3's 280M-node budget only ran 12 of its 20 B slices, while v4's 360M runs all 20.

## What v4 changed, and what it tried that did not help

**The faster engine (the v4 change).** Three small, verified-equivalent optimizations in `twophase.mjs`, which together raise throughput from ~10M to ~15M nodes/s on the benchmark workload (~1.45x): a dedicated 495×18 slice move table (the slice after a move depends only on the slice, not on the order of the edges within it — verified against the FRtoBR table for every sub-index at init, a mismatch throws), and early-exit phase-1/phase-2 heuristics (`dist1gt`/`dist2gt`: the first pruning term already over the remaining depth short-circuits the other lookups; exact enough for both call sites, since the depth-0 site only needs "max === 0"). The search tree is unchanged, so at the same budgets the outputs are byte-identical to v3's (verified: full-pipeline diff clean).

**Tried and ruled out for v4 (all measured on the practice set):**
- Two extra deep-slice shapes on every view — C (depth 12, reversed face order) and D (depth 13, default order) — plus the A/B shapes on the non-best views, across all 10 cubes (~2.3B extra search nodes): **no improvement anywhere**. The (12,≤6) and (13,≤5) solution space is exhausted on this set.
- Two more face orders (rotations of the face order) at depth 13 on i006/i008: no improvement.
- Raising the deep budget to 560M to fund C/D as well: wall 52 s — too close to the 60 s limit for lottery tickets, so dropped; the budget went to fully funding the proven B rounds instead.
- The remaining deficit lives at phase-1 depth 14+ (~1.3B nodes per view to complete); only a Cube-Explorer-class optimal solver or min2phase-style symmetry coordinates could reach it, and neither fits this contest's limits — see the v3 notes.

## What v3 learned from other solvers

Before building v3 we studied existing Rubik's Cube solvers on GitHub — for techniques, not for code; nothing below is vendored, all of it is reimplemented in our own files:

- **[cs0x7f/min2phase](https://github.com/cs0x7f/min2phase)** (Chen Shuang's optimized Kociemba two-phase solver, the engine behind csTimer/TNoodle) — the main source. Adopted: **TwistFlipPrun**, the joint (twist × flip) phase-1 pruning table, used as a third term in the phase-1 heuristic (max of slice+twist, slice+flip, twist+flip). min2phase stores it symmetry-compressed (324 × 2048); we build the raw version (2187 × 2048, 4.5 MB) by BFS at startup instead, which keeps the code simple and the repo small. Measured here: completing phase-1 depth 12 drops from ~15M nodes to ~7M, depth 13 from ~218M to ~96M. Also adopted in spirit: iterating for shorter solutions with more phase-2 probes, and the pre-move idea (tested, see below). Not adopted: min2phase's symmetry-coordinate machinery (sym classes, conjugate pruning) — it would require reimplementing its whole coordinate system, and the measured gain from TwistFlip alone did not justify that risk inside the 60 s budget.
- **[ldez/cubejs](https://github.com/ldez/cubejs)** — the JavaScript Kociemba port the kit's engine derives from; the baseline our search is built on.
- **[hkociemba/CubeExplorer](https://github.com/hkociemba/CubeExplorer)** — Kociemba's own optimal solver (IDA* with pattern databases, 128 MB–3 GB RAM, minutes per cube). Studied and ruled out: a true optimal solver cannot fit this contest's 60 s / 512 MB / 1 MiB limits.
- **[reddragonnm/rubiks-cube-solver](https://github.com/reddragonnm/rubiks-cube-solver)** — a C++ two-phase solver whose phase-1 pruning table is exactly the (twist × flip) joint table, confirming the TwistFlip design as a standalone technique.
- **[ehrlich-b/cube](https://github.com/ehrlich-b/cube)** — a Go cube toolkit whose phase-1 tables quotient twist/slice and slice/flip under the 16 U/D-axis symmetries; another data point for the symmetry direction, likewise not adopted.

Things tried that did **not** help and are not in the shipped solver: larger node budgets (6M/view: identical score), all 24 rotations instead of 6 views (no gain), a 30M-node uniform deep search (only i002, i003, i007 improve, at ~215 s wall — far over budget), a mirror-cube pass (same lengths as forward/inverse at the standard budget), single premoves (find the same improvements the deep slices find, at ~2× the cost), extra move orders on the two cubes nothing helps (i006, i008), and completing phase-1 depth 13 on the stubborn cubes (96M nodes per view, still no improvement — their shorter solutions live at depth 14+, which is out of reach in 60 s).

## Run it locally

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
# score it with the kit's scorer:
# MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=practice/reference MAKEFUN_SCORES_DIR=scores node <kit>/program/scorer/score.ts
```

The entry runs as `node /bot/main.ts` on Node 22 with no installed dependencies; the whole repository is 48 KB, far under the 1 MiB cap.

---

<sub>Entered on [make.fun](https://make.fun/?ref=71s0vnnx&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
