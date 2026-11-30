// solver.mjs — multi-view Kociemba two-phase solver for rubiks-cube-solver-01.
// Fresh code written for this entry. It drives the kit's MIT two-phase search
// (twophase.mjs, cubejs 1.3.2 via make.fun's kit, plus a third phase-1 pruning
// table in the style of min2phase's TwistFlipPrun) over six views of the
// cube — one per face chosen as U — and keeps the shortest solution it finds
// within a fixed, deterministic node budget. No clock, no randomness, no
// environment.
//
// Why six views: phase 2 of Kociemba's algorithm only turns U/D freely and the
// other faces by half turns, so which face is "up" changes the subgroup the
// search lives in. A cube that needs a long phase 1 in one view is often short
// in another. The house baseline uses one view and its first solution of at
// most 22 moves; we search every view for the shortest solution inside the
// budget and keep the best.
//
// v3 adds an adaptive deep pass (driven by main.ts): after the standard pass,
// the worst-solved cubes get extra targeted search — deep slices that start
// phase 1 at depth 12 or 13 on the most promising views, in two enumeration
// orders — paid for out of one fixed node budget shared across the set.

import { Cube, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';

export const FACES = 'URFDLB';

// ---------------------------------------------------------------- 3D geometry
// A sticker is (face, row, col) in the facelet string, row-major as seen from
// outside the face (see cube.mjs header). Its outward normal and its position
// on the unit cube, axes x right, y up, z out of the front face.

const NORMAL = [
  [0, 1, 0], // U
  [1, 0, 0], // R
  [0, 0, 1], // F
  [0, -1, 0], // D
  [-1, 0, 0], // L
  [0, 0, -1], // B
];

function posOf(face, r, c) {
  switch (face) {
    case 0: return [c - 1, 1, r - 1]; // U: top row is the B side
    case 1: return [1, 1 - r, 1 - c]; // R: left column is the F side
    case 2: return [c - 1, 1 - r, 1]; // F
    case 3: return [c - 1, -1, 1 - r]; // D: top row is the F side
    case 4: return [-1, 1 - r, c - 1]; // L: left column is the B side
    default: return [1 - c, 1 - r, -1]; // B: left column is the R side
  }
}

function rowColOf(face, x, y, z) {
  switch (face) {
    case 0: return [z + 1, x + 1];
    case 1: return [1 - y, 1 - z];
    case 2: return [1 - y, x + 1];
    case 3: return [1 - z, x + 1];
    case 4: return [1 - y, z + 1];
    default: return [1 - y, 1 - x];
  }
}

function faceOfNormal(n) {
  for (let f = 0; f < 6; f++) {
    if (NORMAL[f][0] === n[0] && NORMAL[f][1] === n[1] && NORMAL[f][2] === n[2]) return f;
  }
  return -1;
}

// A rotation is a 3x3 matrix (rows) mapping old coordinates to new ones.
const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function applyMat(m, v) {
  return [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
}
function transpose(m) {
  return [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
}

/** All 24 rotations of the cube, as matrices. */
export function allRotations() {
  const out = [];
  for (const ex of AXES) {
    for (const ey of AXES) {
      if (dot(ex, ey) !== 0) continue;
      const ez = cross(ex, ey);
      out.push([ex, ey, ez]); // rows: images of x, y, z axes
    }
  }
  return out;
}

// A rotation is stored as [ex, ey, ez] rows: the images of the x, y, z axes.
// With applyMat as the standard matrix-vector product, applyMat(rot, v) is
// R^-1 . v and applyMat(transpose(rot), v) is R . v, where R is the rotation
// whose columns are those images. (The stored matrix is R^T; the set of all
// 24 is closed under transpose, so allRotations still lists every rotation.)
//
// A "view" rotates the cube AND renames the colours by the same rotation, so
// the viewed cube's facelet string still has the U centre reading 'U', the R
// centre 'R', and so on — the string the checker and Cube.fromFacelets read.
// The sticker now at (normal n, position p) is the one that was at
// (R^-1 n, R^-1 p), and its colour letter g is renamed to the face R sends
// g's face to.

/**
 * The facelet string of the cube in view `rot`.
 */
export function rotateFacelets(facelets, rot) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const nOld = applyMat(rot, NORMAL[f]);
        const pOld = applyMat(rot, posOf(f, r, c));
        const fOld = faceOfNormal(nOld);
        const [rOld, cOld] = rowColOf(fOld, pOld[0], pOld[1], pOld[2]);
        const g = FACES.indexOf(facelets[fOld * 9 + rOld * 3 + cOld]);
        const renamed = faceOfNormal(applyMat(transpose(rot), NORMAL[g]));
        out[f * 9 + r * 3 + c] = FACES[renamed];
      }
    }
  }
  return out.join('');
}

/**
 * Map a move number of the viewed cube back to the original cube: a turn of
 * face f' in the view is a turn of the face whose colour was renamed to f',
 * i.e. R^-1 . f', with the same power (rotations preserve handedness).
 */
export function unrotateMove(m, rot) {
  const face = (m / 3) | 0;
  const fOld = faceOfNormal(applyMat(rot, NORMAL[face]));
  return fOld * 3 + (m % 3);
}

/** Six views: one rotation per face chosen as the new U face. */
export function sixViews() {
  const seen = new Set();
  const views = [];
  for (const rot of allRotations()) {
    // Which original face lands on U? The face f with R . NORMAL[f] = (0,1,0),
    // i.e. NORMAL[f] = R^-1 . (0,1,0) = applyMat(rot, (0,1,0)).
    const up = faceOfNormal(applyMat(rot, [0, 1, 0]));
    if (!seen.has(up)) { seen.add(up); views.push(rot); }
  }
  return views;
}

// ---------------------------------------------------------------- the inverse
//
// The inverse of a cube state (cp, co, ep, eo): invert each permutation and
// negate each corner twist (edge flips are their own inverse). If S solves
// the inverse cube, the inverted sequence (reversed, every move inverted)
// solves the original cube, with the same length — so searching the inverse
// is a genuinely different search tree for the same optimum, and it often
// finds shorter solutions than searching the cube itself.

/** The cube state that undoes `cube`. */
export function invertCube(cube) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[cube.cp[i]] = i; co[cube.cp[i]] = (3 - cube.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[cube.ep[i]] = i; eo[cube.ep[i]] = cube.eo[i]; }
  return new Cube({ cp, co, ep, eo });
}

/** Invert a move sequence: reverse the order, invert every move. */
export function invertMoves(moves) {
  return moves.map((m) => { const f = (m / 3) | 0, p = m % 3; return f * 3 + (p === 1 ? 1 : 2 - p); }).reverse();
}

// ---------------------------------------------------------------- the solver

/**
 * v3 standard pass: six views of the cube, then six views of its inverse,
 * keeping the shortest solution inside a fixed node budget per view.
 * Returns {moves, perViewFwd, perViewInv, nodes}: the per-view arrays hold
 * each view's best solution length (99 when a view found nothing), which the
 * deep pass uses to pick the most promising views. Deterministic: node
 * budgets only. Every candidate solution is verified to solve the cube
 * before it is kept.
 */
export function solveStandard(facelets, { perViewNodes = 1500000, stopAt = 14, maxLength = 22 } = {}) {
  initTables();
  const cube = Cube.fromFacelets(facelets);
  if (cube === null) throw new Error('cube.txt names no cube');
  let best = null;
  let nodes = 0;
  const views = sixViews();
  const perViewFwd = [];
  const perViewInv = [];
  for (const rot of views) {
    const rotated = rotateFacelets(facelets, rot);
    const rc = Cube.fromFacelets(rotated);
    const r = solve(rc, { maxLength, nodes: perViewNodes, first: false });
    nodes += r.nodes;
    perViewFwd.push(r.moves === null ? 99 : r.moves.length);
    if (r.moves !== null && (best === null || r.moves.length < best.length)) {
      best = r.moves.map((m) => unrotateMove(m, rot));
      const check = cube.clone().apply(best);
      if (!check.isSolved()) throw new Error('internal: mapped-back solution does not solve the cube');
      if (best.length <= stopAt) break;
    }
  }
  if (best !== null && best.length <= stopAt) return { moves: best, perViewFwd, perViewInv, nodes };
  const invFacelets = invertCube(cube).toFacelets();
  for (const rot of views) {
    const rotated = rotateFacelets(invFacelets, rot);
    const rc = Cube.fromFacelets(rotated);
    const r = solve(rc, { maxLength, nodes: perViewNodes, first: false });
    nodes += r.nodes;
    perViewInv.push(r.moves === null ? 99 : r.moves.length);
    if (r.moves !== null) {
      const seq = invertMoves(r.moves.map((m) => unrotateMove(m, rot)));
      const check = cube.clone().apply(seq);
      if (!check.isSolved()) throw new Error('internal: inverted solution does not solve the cube');
      if (best === null || seq.length < best.length) best = seq;
      if (best !== null && best.length <= stopAt) break;
    }
  }
  return { moves: best, perViewFwd, perViewInv, nodes };
}

/** The two deep-slice shapes (see main.ts for how they are budgeted). */
export const DEEP_A = { nodes: 8000000, d1Start: 12, order: null }; // completes phase-1 depth 12 (the (12,4)/(12,5) solutions live there)
export const DEEP_B = { nodes: 10000000, d1Start: 13, order: [5, 4, 3, 2, 1, 0] }; // a different slice of depth 13, reversed face order
export const REV_ORDER = [5, 4, 3, 2, 1, 0];

/**
 * One deep slice: run the search over `srcFacelets` (the cube or its
 * inverse) in view `rot` with the given slice options, and map the result
 * back to a solution of the original cube (inverting it when `inverse`).
 * Returns {moves, nodes} with moves null when the slice found nothing; the
 * mapped-back solution is verified by replay before it is returned.
 */
export function solveDeepSlice(cube, srcFacelets, rot, inverse, { nodes, d1Start, order, maxLength = 22 } = {}) {
  initTables();
  const rotated = rotateFacelets(srcFacelets, rot);
  const rc = Cube.fromFacelets(rotated);
  const r = solve(rc, { maxLength, nodes, first: false, d1Start, order });
  if (r.moves === null) return { moves: null, nodes: r.nodes };
  const seq = inverse
    ? invertMoves(r.moves.map((m) => unrotateMove(m, rot)))
    : r.moves.map((m) => unrotateMove(m, rot));
  const check = cube.clone().apply(seq);
  if (!check.isSolved()) throw new Error('internal: deep-slice solution does not solve the cube');
  return { moves: seq, nodes: r.nodes };
}

export { moveName };
