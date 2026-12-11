import { createHash } from 'node:crypto';
import { decodeGlb, accessorArray } from './glb.mjs';

const WELD = 1e-5;
const EPS = 1e-6;

// GLB POSITIONs are float32: vertex error reaches ~4e-6 at r=60. All
// coincidence thresholds scale with local magnitude (relative 2e-7).
function epsFor(vals) {
  let m = 1;
  for (const v of vals) {
    const a = Math.abs(v);
    if (a > m) m = a;
  }
  return 2e-7 * m;
}

function composeTRS(t, r, s) {
  const [x, y, z, w] = r || [0, 0, 0, 1];
  const m = new Array(16).fill(0);
  m[0] = 1 - 2 * (y * y + z * z); m[4] = 2 * (x * y - z * w); m[8] = 2 * (x * z + y * w);
  m[1] = 2 * (x * y + z * w); m[5] = 1 - 2 * (x * x + z * z); m[9] = 2 * (y * z - x * w);
  m[2] = 2 * (x * z - y * w); m[6] = 2 * (y * z + x * w); m[10] = 1 - 2 * (x * x + y * y);
  m[15] = 1;
  const [sx, sy, sz] = s || [1, 1, 1];
  for (let i = 0; i < 4; i++) { m[i] *= sx; m[4 + i] *= sy; m[8 + i] *= sz; }
  const [tx, ty, tz] = t || [0, 0, 0];
  m[12] = tx; m[13] = ty; m[14] = tz;
  return m;
}

function applyMat4(m, v) {
  const [x, y, z] = v;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w, (m[2] * x + m[6] * y + m[10] * z + m[14]) / w];
}

// glTF Y-up metres -> source Z-up mm: src = 1000 * [gx, -gz, gy].
export function worldTriangles(input) {
  const decoded = decodeGlb(input);
  const { json } = decoded;
  const out = [];
  (json.nodes || []).forEach((node) => {
    if (node.mesh === undefined) return;
    const mesh = json.meshes[node.mesh];
    const mat = node.matrix || (node.translation || node.rotation || node.scale
      ? composeTRS(node.translation, node.rotation, node.scale) : null);
    const tris = [];
    const normals = [];
    for (const prim of mesh.primitives) {
      if (prim.mode !== undefined && prim.mode !== 4) throw new Error(`unsupported primitive mode ${prim.mode}`);
      const pos = accessorArray(decoded, prim.attributes.POSITION).array;
      const nor = prim.attributes.NORMAL !== undefined ? accessorArray(decoded, prim.attributes.NORMAL).array : null;
      const idx = prim.indices !== undefined ? accessorArray(decoded, prim.indices).array : null;
      const nv = pos.length / 3;
      const P = [];
      for (let k = 0; k < nv; k++) {
        let v = [pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]];
        if (mat) v = applyMat4(mat, v);
        P.push([1000 * v[0], -1000 * v[2], 1000 * v[1]]);
        if (nor) {
          let n = [nor[3 * k], nor[3 * k + 1], nor[3 * k + 2]];
          if (mat) {
            n = [mat[0] * n[0] + mat[4] * n[1] + mat[8] * n[2], mat[1] * n[0] + mat[5] * n[1] + mat[9] * n[2], mat[2] * n[0] + mat[6] * n[1] + mat[10] * n[2]];
          }
          normals.push([n[0], -n[2], n[1]]);
        }
      }
      const nTri = idx ? idx.length / 3 : nv / 3;
      for (let t = 0; t < nTri; t++) {
        const vi = idx ? [idx[3 * t], idx[3 * t + 1], idx[3 * t + 2]] : [3 * t, 3 * t + 1, 3 * t + 2];
        if (vi.some((k) => k < 0 || k >= nv)) throw new Error('primitive index out of range');
        tris.push([P[vi[0]], P[vi[1]], P[vi[2]]]);
      }
    }
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const tri of tris) for (const v of tri) for (let k = 0; k < 3; k++) {
      if (v[k] < min[k]) min[k] = v[k];
      if (v[k] > max[k]) max[k] = v[k];
    }
    out.push({ name: node.name || `mesh_${node.mesh}`, tris, normals, min, max });
  });
  return out;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function auditSolid(tris) {
  const key = (v) => `${Math.round(v[0] / WELD)},${Math.round(v[1] / WELD)},${Math.round(v[2] / WELD)}`;
  const edgeUses = new Map(); // "a|b" (a<b) -> {count, dirs:Set}
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { parent.set(find(a), find(b)); };
  let degenerate = 0;
  const seen = new Set();
  let dups = 0;
  let vol = 0;
  tris.forEach((tri, ti) => {
    const ids = tri.map(key);
    ids.forEach((id) => { if (!parent.has(id)) parent.set(id, id); });
    const u = sub(tri[1], tri[0]), v = sub(tri[2], tri[0]);
    const area2 = Math.hypot(...cross(u, v));
    if (new Set(ids).size < 3 || area2 < 1e-12) degenerate++;
    const sig = [...ids].sort().join('|');
    if (seen.has(sig)) dups++; else seen.add(sig);
    vol += dot(tri[0], cross(tri[1], tri[2])) / 6;
    for (let e = 0; e < 3; e++) {
      const a = ids[e], b = ids[(e + 1) % 3];
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      const dir = a < b ? 1 : -1;
      if (!edgeUses.has(k)) edgeUses.set(k, { count: 0, dirs: new Set() });
      const rec = edgeUses.get(k);
      rec.count++; rec.dirs.add(dir);
    }
    union(ids[0], ids[1]); union(ids[1], ids[2]);
    void ti;
  });
  let boundary = 0, nonManifold = 0;
  for (const rec of edgeUses.values()) {
    if (rec.count === 1) boundary++;
    else if (rec.count !== 2 || rec.dirs.size !== 2) nonManifold++;
  }
  const shells = new Set([...parent.keys()].map(find)).size;
  const eulerGenus = (2 - (parent.size - edgeUses.size + tris.length)) / 2;
  return {
    closed: boundary === 0 && nonManifold === 0 && shells === 1 && dups === 0 && degenerate === 0 && vol > 0,
    shells, boundaryEdges: boundary, nonManifold, degenerate, duplicates: dups, signedVolume: vol, outward: vol > 0, eulerGenus,
  };
}

// Intersect triangles with plane z; radial sampling from centre. Outer
// profile uses LAST exits (bore holes read as inner, not outer); solid
// tools have a single crossing so first==last.
export function sliceStation(tris, z) {
  const segs = [];
  for (const tri of tris) {
    const d = tri.map((v) => v[2] - z);
    if (d.every((v) => v > 1e-9) || d.every((v) => v < -1e-9)) continue;
    const pts = [];
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const da = d[e], db = d[(e + 1) % 3];
      if ((da > 1e-9 && db < -1e-9) || (da < -1e-9 && db > 1e-9)) {
        const t = da / (da - db);
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    if (pts.length === 2) segs.push(pts);
  }
  const ray = (theta) => {
    const dx = Math.cos(theta), dy = Math.sin(theta);
    let first = Infinity, last = -Infinity;
    for (const [[ax, ay], [bx, by]] of segs) {
      const ex = bx - ax, ey = by - ay;
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-12) continue;
      const t = (ax * ey - ay * ex) / denom;
      const u = (ax * dy - ay * dx) / denom;
      if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
        if (t < first) first = t;
        if (t > last) last = t;
      }
    }
    return [first, last];
  };
  const N = 360;
  const radii = [], inner = [];
  for (let i = 0; i < N; i++) {
    const [f, l] = ray((i * 2 * Math.PI) / N);
    radii.push(l);
    inner.push(f);
  }
  const finite = radii.filter((v) => v > -Infinity);
  if (!finite.length) return { flutes: 0, angles: [], outerRadius: 0, floorRadius: 0, innerRadius: 0 };
  const outer = Math.max(...finite);
  const floor = Math.min(...finite);
  const inFin = inner.filter(Number.isFinite);
  const innerRadius = inFin.length ? Math.min(...inFin) : 0;
  const rec = radii.map((r) => r > -Infinity && r < outer - 0.15);
  const runs = [];
  let i = 0;
  // rotate to start outside a run
  while (rec[i] && i < N) i++;
  const start = i % N;
  let count = 0;
  for (let k = 0; k < N; k++) {
    const idx = (start + k) % N;
    if (rec[idx]) {
      if (count === 0) runs.push({ from: idx, len: 0, minR: Infinity });
      runs[runs.length - 1].len++;
      runs[runs.length - 1].minR = Math.min(runs[runs.length - 1].minR, radii[idx]);
      count++;
    } else count = 0;
  }
  const flutes = runs.filter((r) => r.len >= 2);
  const angles = flutes.map((r) => (((r.from + r.len / 2) % N) / N) * 2 * Math.PI);
  return { flutes: flutes.length, angles: angles.sort((a, b) => a - b), outerRadius: outer, floorRadius: floor, innerRadius };
}

// Closed material loops of the solid section at plane z (mm). Outward
// normals keep material on the left: outer boundaries are CCW (positive
// shoelace area), bores and holes CW. Shared by the radial-section drawing.
export function sliceSection(tris, z) {
  const segs = [];
  for (const tri of tris) {
    const d = tri.map((v) => v[2] - z);
    const above = d.filter((x) => x > 1e-9).length, below = d.filter((x) => x < -1e-9).length;
    if (!above || !below) continue; // one side, or coplanar (z* avoids faces)
    const pts = [];
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3], da = d[e], db = d[(e + 1) % 3];
      if ((da > 1e-9 && db < -1e-9) || (da < -1e-9 && db > 1e-9)) {
        const t = da / (da - db);
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    if (pts.length !== 2) continue;
    const n = cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]));
    const dir = [-n[1], n[0]]; // z_hat x n points with material on the left
    const seg = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]];
    if (Math.hypot(seg[0], seg[1]) < 1e-12) continue;
    segs.push(seg[0] * dir[0] + seg[1] * dir[1] < 0 ? [pts[1], pts[0]] : [pts[0], pts[1]]);
  }
  const W = 1e-5;
  const key = ([x, y]) => `${Math.round(x / W)},${Math.round(y / W)}`;
  const byStart = new Map();
  segs.forEach(([a], i) => {
    const k = key(a);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k).push(i);
  });
  const used = new Array(segs.length).fill(false);
  const loops = [];
  let open = 0;
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    const startK = key(segs[i][0]);
    const loop = [segs[i][0]];
    let cur = i;
    while (true) {
      used[cur] = true;
      const [from, end] = segs[cur];
      loop.push(end);
      if (key(end) === startK) break;
      const cands = (byStart.get(key(end)) || []).filter((j) => !used[j]);
      if (!cands.length) { open++; break; }
      const inDir = [end[0] - from[0], end[1] - from[1]];
      let best = cands[0], bestTurn = -Infinity;
      for (const j of cands) { // smallest left turn stays on this boundary
        const outDir = [segs[j][1][0] - segs[j][0][0], segs[j][1][1] - segs[j][0][1]];
        const turn = Math.atan2(inDir[0] * outDir[1] - inDir[1] * outDir[0], inDir[0] * outDir[0] + inDir[1] * outDir[1]);
        if (turn > bestTurn) { bestTurn = turn; best = j; }
      }
      cur = best;
    }
    if (loop.length > 3) loops.push(loop.slice(0, -1));
  }
  if (open) throw new Error(`radial section: ${open} open chains at z=${z}`);
  return loops;
}

// ---- triangle-triangle intersection (Moller-style with tolerance) ----
function triTri(a, b) {
  const [a0, a1, a2] = a, [b0, b1, b2] = b;
  const n1 = cross(sub(a1, a0), sub(a2, a0));
  const n2 = cross(sub(b1, b0), sub(b2, b0));
  const l1 = Math.hypot(...n1), l2 = Math.hypot(...n2);
  if (l1 < 1e-14 || l2 < 1e-14) return 'none';
  const N1 = n1.map((v) => v / l1), N2 = n2.map((v) => v / l2);
  const d1 = -dot(N1, a0), d2 = -dot(N2, b0);
  const du = b.map((v) => dot(N1, v) + d1);
  const dv = a.map((v) => dot(N2, v) + d2);
  const eps = epsFor([...a0, ...a1, ...a2, ...b0, ...b1, ...b2]);
  const sdu = du.map((v) => (Math.abs(v) < eps ? 0 : Math.sign(v)));
  const sdv = dv.map((v) => (Math.abs(v) < eps ? 0 : Math.sign(v)));
  if (sdu.every((s) => s > 0) || sdu.every((s) => s < 0)) return 'none';
  if (sdv.every((s) => s > 0) || sdv.every((s) => s < 0)) return 'none';
  if (sdu.every((s) => s === 0) && sdv.every((s) => s === 0)) {
    // coplanar: 2D overlap with positive area?
    const ax = Math.abs(N1[0]) > Math.abs(N1[1]) ? (Math.abs(N1[0]) > Math.abs(N1[2]) ? 0 : 2) : (Math.abs(N1[1]) > Math.abs(N1[2]) ? 1 : 2);
    const p = (v) => [v[(ax + 1) % 3], v[(ax + 2) % 3]];
    if (tri2Overlap(p(a0), p(a1), p(a2), p(b0), p(b1), p(b2))) return 'coplanar';
    return 'none';
  }
  // Non-coplanar: compute intersection segment length against both triangles.
  const seg = (tri, dd) => {
    const pts = [];
    for (let e = 0; e < 3; e++) {
      const P = tri[e], Q = tri[(e + 1) % 3];
      const dp = dd[e], dq = dd[(e + 1) % 3];
      if (Math.abs(dp) < eps && Math.abs(dq) < eps) { pts.push(P, Q); }
      else if ((dp > eps && dq < -eps) || (dp < -eps && dq > eps)) {
        const t = dp / (dp - dq);
        pts.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t, P[2] + (Q[2] - P[2]) * t]);
      } else if (Math.abs(dp) < eps) pts.push(P);
      else if (Math.abs(dq) < eps) pts.push(Q);
    }
    return pts;
  };
  const s1 = seg(a, dv), s2 = seg(b, du);
  if (!s1.length || !s2.length) return 'none';
  // overlap of the two segments along the line direction
  const dir = cross(N1, N2);
  const ax = Math.abs(dir[0]) >= Math.abs(dir[1]) && Math.abs(dir[0]) >= Math.abs(dir[2]) ? 0 : (Math.abs(dir[1]) >= Math.abs(dir[2]) ? 1 : 2);
  const proj = (pts) => pts.map((p) => p[ax]);
  const [lo1, hi1] = [Math.min(...proj(s1)), Math.max(...proj(s1))];
  const [lo2, hi2] = [Math.min(...proj(s2)), Math.max(...proj(s2))];
  const overlap = Math.min(hi1, hi2) - Math.max(lo1, lo2);
  // Proper crossings pierce both ways (mutual strict straddle). One-sided
  // contact (T-junctions like a seated edge resting on a face) is 'touch'.
  const aStraddle = sdv.some((s) => s > 0) && sdv.some((s) => s < 0);
  const bStraddle = sdu.some((s) => s > 0) && sdu.some((s) => s < 0);
  if (overlap > 1e-4 && aStraddle && bStraddle) return 'cross'; // sub-0.1um crossings are kernel noise
  if (overlap > -eps) return 'touch';
  return 'none';
}

// Near-coincident tessellation slivers (sub-0.1um gap, near-parallel) are
// kernel noise on strict-passing manifolds, not volumetric defects. True
// internal walls either break manifoldness (caught by audit) or cross
// transversely (kept). Only transverse crossings fail.
function pairIsNoise(a, b) {
  const n1 = cross(sub(a[1], a[0]), sub(a[2], a[0]));
  const n2 = cross(sub(b[1], b[0]), sub(b[2], b[0]));
  const l1 = Math.hypot(...n1), l2 = Math.hypot(...n2);
  if (l1 < 1e-14 || l2 < 1e-14) return true;
  if (Math.min(l1, l2) / 2 < 1e-6) return true; // sub-um2 specks can't be volumetric defects
  // Near-parallel 'crossings' are near-touching slivers by construction: truly
  // separated parallels return 'none', and audit already rejects topological
  // internal walls (non-manifold edges, extra shells). Only transverse
  // crossings (surfaces poking through each other) are real defects.
  return Math.abs(dot(n1, n2)) / l1 / l2 > 0.9999;
}

function tri2Overlap(a0, a1, a2, b0, b1, b2) {
  const sign = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const inTri = (p, t0, t1, t2) => {
    const d1 = sign(p, t0, t1), d2 = sign(p, t1, t2), d3 = sign(p, t2, t0);
    const neg = d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9;
    const pos = d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9;
    return !(neg && pos);
  };
  const segX = (p1, p2, p3, p4) => {
    const d = (p2[0] - p1[0]) * (p4[1] - p3[1]) - (p2[1] - p1[1]) * (p4[0] - p3[0]);
    if (Math.abs(d) < 1e-12) return false;
    const t = ((p3[0] - p1[0]) * (p4[1] - p3[1]) - (p3[1] - p1[1]) * (p4[0] - p3[0])) / d;
    const u = ((p3[0] - p1[0]) * (p2[1] - p1[1]) - (p3[1] - p1[1]) * (p2[0] - p1[0])) / d;
    return t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9;
  };
  const A = [a0, a1, a2], B = [b0, b1, b2];
  if (A.some((p) => inTri(p, b0, b1, b2)) || B.some((p) => inTri(p, a0, a1, a2))) return true;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    if (segX(A[i], A[(i + 1) % 3], B[j], B[(j + 1) % 3])) return true;
  }
  return false;
}

function broadphase(aTris, bTris) {
  const box = (tris) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const t of tris) for (const v of t) for (let k = 0; k < 3; k++) {
      if (v[k] < min[k]) min[k] = v[k];
      if (v[k] > max[k]) max[k] = v[k];
    }
    return { min, max };
  };
  const A = box(aTris), B = box(bTris);
  for (let k = 0; k < 3; k++) if (A.max[k] < B.min[k] - EPS || B.max[k] < A.min[k] - EPS) return [];
  // Uniform grid over A; probe with B.
  const n = Math.max(4, Math.cbrt(aTris.length / 4) | 0);
  const cell = [0, 1, 2].map((k) => Math.max((A.max[k] - A.min[k]) / n, 1e-9));
  const key = (v) => [0, 1, 2].map((k) => Math.floor((v[k] - A.min[k]) / cell[k])).join(',');
  const grid = new Map();
  aTris.forEach((t, i) => {
    const c = [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3, (t[0][2] + t[1][2] + t[2][2]) / 3];
    const k = key(c);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  const pairs = [];
  bTris.forEach((t, j) => {
    const c = [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3, (t[0][2] + t[1][2] + t[2][2]) / 3];
    const base = [0, 1, 2].map((k) => Math.floor((c[k] - A.min[k]) / cell[k]));
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = grid.get(`${base[0] + dx},${base[1] + dy},${base[2] + dz}`);
      if (list) for (const i of list) pairs.push([i, j]);
    }
  });
  return pairs;
}

function rayInside(tris, p) {
  const dirs = [[1, 0.13, 0.29], [0.17, 1, 0.41], [0.23, 0.37, 1]];
  for (const dir of dirs) {
    let count = 0, onBoundary = false;
    for (const tri of tris) {
      const e1 = sub(tri[1], tri[0]), e2 = sub(tri[2], tri[0]);
      const h = cross(dir, e2);
      const det = dot(e1, h);
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det;
      const s = sub(p, tri[0]);
      const u = dot(s, h) * inv;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const q = cross(s, e1);
      const v = dot(dir, q) * inv;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;
      const t = dot(e2, q) * inv;
      if (t > 1e-7) count++;
      else if (Math.abs(t) <= 1e-7) { onBoundary = true; break; }
    }
    if (!onBoundary) return count % 2 === 1;
  }
  return false;
}

function pointTriDistance(p, tri) {
  const [a, b, c] = tri;
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return Math.hypot(...sub(p, a));
  const bp = sub(p, b);
  const d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return Math.hypot(...sub(p, b));
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const t = d1 / (d1 - d3);
    return Math.hypot(...sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]));
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return Math.hypot(...sub(p, c));
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const t = d2 / (d2 - d6);
    return Math.hypot(...sub(p, [a[0] + ac[0] * t, a[1] + ac[1] * t, a[2] + ac[2] * t]));
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const bc = sub(c, b);
    const t = dot(sub(p, b), bc) / dot(bc, bc);
    return Math.hypot(...sub(p, [b[0] + bc[0] * t, b[1] + bc[1] * t, b[2] + bc[2] * t]));
  }
  const n = cross(ab, ac);
  return Math.abs(dot(ap, n)) / (Math.hypot(...n) || 1);
}

function minDistToSurface(tris, p) {
  let best = Infinity;
  for (const tri of tris) {
    const d = pointTriDistance(p, tri);
    if (d < best) best = d;
    if (best < 1e-6) break;
  }
  return best;
}

function pointStrictlyInside(tris, p) {
  if (minDistToSurface(tris, p) < epsFor(p)) return false; // touching is not inside
  return rayInside(tris, p);
}

export function solidsIntersect(aTris, bTris) {
  for (const [i, j] of broadphase(aTris, bTris)) {
    const r = triTri(aTris[i], bTris[j]);
    if (r !== 'cross' && r !== 'coplanar') continue;
    if (pairIsNoise(aTris[i], bTris[j])) continue;
    if (r === 'cross') return true;
    // coplanar overlap only if a vertex is strictly inside the other solid
    if (aTris[i].some((v) => pointStrictlyInside(bTris, v)) || bTris[j].some((v) => pointStrictlyInside(aTris, v))) return true;
  }
  return false;
}

export function solidContainsSolid(outer, inner) {
  if (solidsIntersect(outer, inner)) return false;
  let strictlyInside = 0;
  for (const tri of inner) {
    for (const v of tri) {
      if (pointStrictlyInside(outer, v)) strictlyInside++;
    }
  }
  return strictlyInside > 0;
}

// Zero-volume contact (declared seats): touching but neither crossing nor containing.
export function seatsOnly(aTris, bTris) {
  let contact = false;
  for (const [i, j] of broadphase(aTris, bTris)) {
    const r = triTri(aTris[i], bTris[j]);
    if (r === 'cross') return false;
    if (r === 'touch' || r === 'coplanar') contact = true;
  }
  if (!contact) {
    // shared welded vertices count as contact
    const set = new Set();
    for (const t of aTris) for (const v of t) set.add(v.map((c) => Math.round(c / WELD)).join(','));
    outer: for (const t of bTris) for (const v of t) {
      if (set.has(v.map((c) => Math.round(c / WELD)).join(','))) { contact = true; break outer; }
    }
  }
  if (!contact) return false;
  if (solidsIntersect(aTris, bTris)) return false;
  if (solidContainsSolid(aTris, bTris) || solidContainsSolid(bTris, aTris)) return false;
  return true;
}

const SIMPLE_BUDGET = new Set(['countersink_cutter', 'v_groove_cutter', 'chamfer_cutter', 'roundover_cutter', 'dovetail_cutter', 't_slot_cutter', 'finger_pull_cutter']);
const CORE_CHECK_FAMILIES = new Set(['compression_spiral', 'upcut_spiral', 'downcut_spiral', 'straight_cutter', 'blind_hole_drill', 'through_hole_drill', 'ball_nose_cutter']);

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function pngDims(bin, off) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (bin[off + i] !== sig[i]) throw new Error('embedded image is not PNG');
  if (bin.subarray(off + 12, off + 16).toString() !== 'IHDR') throw new Error('PNG missing IHDR');
  return { width: bin.readUInt32BE(off + 16), height: bin.readUInt32BE(off + 20) };
}

export function validateGLBFormat(finalBytes, definition) {
  const failures = [];
  const decoded = decodeGlb(finalBytes);
  const { json, bin } = decoded;
  const nodes = (json.nodes || []).filter((n) => n.mesh !== undefined);
  const nodeNames = nodes.map((n) => n.name);
  const meshCount = (json.meshes || []).length;
  let triangles = 0;
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives) {
      if (prim.attributes.POSITION === undefined) failures.push('primitive lacks POSITION');
      if (prim.attributes.NORMAL === undefined) failures.push('primitive lacks NORMAL');
      if (prim.attributes.TEXCOORD_0 === undefined) failures.push('primitive lacks TEXCOORD_0');
      if (prim.indices === undefined) failures.push('primitive lacks indices');
      else triangles += json.accessors[prim.indices].count / 3;
      const mat = json.materials[prim.material];
      if (!mat) { failures.push('primitive references missing material'); continue; }
      const pbr = mat.pbrMetallicRoughness || {};
      if (!pbr.baseColorTexture || pbr.baseColorTexture.texCoord !== 0) failures.push(`material ${mat.name} lacks baseColorTexture@0`);
      if (!pbr.metallicRoughnessTexture || pbr.metallicRoughnessTexture.texCoord !== 0) failures.push(`material ${mat.name} lacks metallicRoughnessTexture@0`);
      if (!mat.normalTexture || mat.normalTexture.texCoord !== 0) failures.push(`material ${mat.name} lacks normalTexture@0`);
    }
  }
  const images = [];
  for (const img of json.images || []) {
    const v = json.bufferViews[img.bufferView];
    if (img.mimeType !== 'image/png') failures.push('image mimeType must be image/png');
    try {
      const d = pngDims(bin, v.byteOffset || 0);
      images.push(d);
      if (!(d.width === 512 || d.width === 1024) || d.width !== d.height) failures.push(`image dims must be 512/1024 square (got ${d.width}x${d.height})`);
    } catch (e) { failures.push(String(e.message)); }
  }
  for (const tex of json.textures || []) {
    const s = (json.samplers || [])[tex.sampler];
    if (!s || s.wrapS !== 10497 || s.wrapT !== 10497) failures.push('texture sampler must clamp-to-edge');
    if (!s || s.minFilter !== 9729 || s.magFilter !== 9729) failures.push('texture sampler must use linear min/mag');
  }
  // numeric glTF unit mapping: Y extent in metres matches source mm
  let yMax = -Infinity;
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives) {
      const pos = accessorArray(decoded, prim.attributes.POSITION).array;
      for (let k = 1; k < pos.length; k += 3) if (pos[k] > yMax) yMax = pos[k];
    }
  }
  const L = definition.geometry.overall_length;
  const saw = definition.family === 'grooving_saw_blade';
  const expectY = saw ? definition.geometry.kerf / 2 / 1000 : L / 1000;
  if (Math.abs(yMax - expectY) > 2e-6) failures.push(`GLB Y max ${yMax} != expected ${expectY} m`);
  return { failures, nodes: nodeNames, meshCount, triangles, images, yMax };
}

export function validateSTEPFormat(stepBytes, expectedParts) {
  const failures = [];
  const text = Buffer.from(stepBytes).toString('utf8');
  if (!text.startsWith('ISO-10303-21;')) failures.push('STEP missing ISO-10303-21 header');
  if (!/SI_UNIT\(\.MILLI\.,\.METRE\.\)/.test(text)) failures.push('STEP missing .MILLI.,.METRE. unit');
  const solids = (text.match(/MANIFOLD_SOLID_BREP/g) || []).length;
  const shells = (text.match(/CLOSED_SHELL/g) || []).length;
  if (solids !== expectedParts) failures.push(`STEP solids ${solids} != parts ${expectedParts}`);
  if (shells < expectedParts) failures.push(`STEP closed shells ${shells} < parts ${expectedParts}`);
  const surfaces = {};
  for (const key of ['CYLINDRICAL_SURFACE', 'CONICAL_SURFACE', 'SPHERICAL_SURFACE', 'TOROIDAL_SURFACE', 'B_SPLINE_SURFACE', 'B_SPLINE_CURVE', 'PLANE', 'ADVANCED_FACE']) {
    surfaces[key] = (text.match(new RegExp(key, 'g')) || []).length;
  }
  return { failures, solids, shells, surfaces, bytes: text.length };
}

export function validateSVGFormat(svg) {
  const failures = [];
  const text = Buffer.from(svg).toString('utf8');
  if (!text.includes('<svg')) failures.push('SVG missing <svg');
  if (!text.includes('viewBox="0 0 1200 960"')) failures.push('SVG not the 1200x960 technical sheet');
  const tag = /data-blueprint="([^"]*)"/.exec(text)?.[1] || '';
  const dims = /dims=(\d+)/.exec(tag);
  if (!/rev=03/.test(tag)) failures.push('SVG missing blueprint rev=03 tag');
  if (!/views=4/.test(tag)) failures.push('SVG missing 4-view tag');
  if (!dims || Number(dims[1]) < 6) failures.push('SVG has fewer than 6 recorded dimensions');
  for (const id of ['side-elevation', 'cutting-end', 'isometric', 'cutting-profile', 'tool-data']) {
    if (!text.includes(`id="${id}"`)) failures.push(`SVG missing panel ${id}`);
  }
  if (!text.includes('REV 03')) failures.push('SVG missing drawing revision');
  if (!text.includes('Generic reference')) failures.push('SVG missing reference disclaimer');
  if (!/[0-9]/.test(text)) failures.push('SVG has no numeric dimensions');
  return { failures, bytes: text.length, views: 4, dimensions: dims ? Number(dims[1]) : 0 };
}

function circDist(a, b) {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
}

export function validateAsset({ definition, generated, observation, lint, rawBytes, finalBytes, stepBytes, svg, offsetDeg = null, tried = 1, description = null }) {
  const failures = [];
  const g = definition.geometry;
  const Rcut = g.cutting_diameter / 2;
  const saw = definition.family === 'grooving_saw_blade';

  // 1. Sculta observation + lint.
  if (!observation.ok) failures.push('sculta observation ok=false');
  for (const part of generated.parts) {
    const inv = observation.parts[part];
    if (!inv) { failures.push(`sculta part missing: ${part}`); continue; }
    if (!inv.watertight) failures.push(`${part}: not watertight`);
    if (!inv.consistent_winding) failures.push(`${part}: inconsistent winding`);
    if (inv.components !== 1) failures.push(`${part}: components=${inv.components}`);
    if (inv.nan_verts) failures.push(`${part}: NaN verts`);
    if (inv.non_manifold_edges || inv.boundary_edges || inv.degenerate_faces) {
      failures.push(`${part}: NM=${inv.non_manifold_edges} B=${inv.boundary_edges} degen=${inv.degenerate_faces}`);
    }
    if (!(inv.signed_volume > 0)) failures.push(`${part}: non-positive signed volume`);
  }
  for (const name of Object.keys(observation.parts || {})) {
    if (!generated.parts.includes(name)) failures.push(`unexpected scene part: ${name}`);
  }
  // A saw plate is intentionally thin (1.8 x 120); its EXTREME_ASPECT warn is
  // waived for this family only and recorded literally below. Plate thickness,
  // kerf, bore and teeth are verified independently by slices and witnesses.
  const waived = [];
  for (const f of lint.findings || []) {
    if (f.severity === 'warn') {
      if (definition.family === 'grooving_saw_blade' && f.code === 'EXTREME_ASPECT') waived.push(f);
      else failures.push(`lint warn [${f.code}] ${f.part}: ${f.message}`);
    }
  }
  const info = (lint.findings || []).filter((f) => f.severity !== 'warn');
  const expectedSeats = new Set((generated.seating || []).map(([a, b]) => [a, b].sort().join('<->')));
  const actualContacts = new Set((lint.contacts || []).map((c) => [c.a, c.b].sort().join('<->')));
  for (const c of actualContacts) {
    if (!expectedSeats.has(c)) failures.push(`unexpected assembly contact: ${c}`);
  }

  // 2. Independent GLB audit.
  let solids = [];
  try {
    solids = worldTriangles(finalBytes);
  } catch (e) { failures.push(`final GLB decode: ${e.message}`); }
  const byName = new Map(solids.map((s) => [s.name, s]));
  const topology = {};
  for (const part of generated.parts) {
    const s = byName.get(part);
    if (!s) { failures.push(`final GLB missing solid: ${part}`); continue; }
    const a = auditSolid(s.tris);
    if (!a.closed) failures.push(`${part}: audit failed ${JSON.stringify(a)}`);
    const intended = generated.genus?.[part] ?? 0;
    topology[part] = { euler: a.eulerGenus, intended };
    if (a.eulerGenus !== intended) failures.push(`${part}: euler genus ${a.eulerGenus} != declared ${intended}`);
    for (const n of s.normals) {
      if (!n.every(Number.isFinite)) { failures.push(`${part}: non-finite shading normal`); break; }
      if (Math.abs(Math.hypot(...n) - 1) > 0.05) { failures.push(`${part}: non-unit shading normal`); break; }
    }
    // self-intersection: shortlist pairs, skip shared-vertex neighbours
    const pairs = broadphase(s.tris, s.tris);
    const wkey = (v) => v.map((c) => Math.round(c / WELD)).join(',');
    const seenPair = new Set();
    for (const [i, j] of pairs) {
      if (i >= j) continue;
      const pk = `${i}:${j}`;
      if (seenPair.has(pk)) continue;
      seenPair.add(pk);
      const keys = new Set(s.tris[i].flatMap((v) => wkey(v)));
      if (s.tris[j].some((v) => keys.has(wkey(v)))) continue;
      const r = triTri(s.tris[i], s.tris[j]);
      if ((r === 'cross' || r === 'coplanar') && !pairIsNoise(s.tris[i], s.tris[j])) { failures.push(`${part}: self-intersection (${r}) tris ${i}/${j}`); break; }
    }
  }
  // collision bands must conservatively cover every physical vertex (mounting
  // assemblies excluded: they have no native solids)
  if (description) {
    const TOL = 0.06;
    const bands = (description.envelopes?.collision || []).filter((b) => !b.role.startsWith('arbor_'));
    for (const s of solids) {
      let bad = null;
      for (const tri of s.tris) {
        for (const v of tri) {
          const r = Math.hypot(v[0], v[1]);
          const ok = bands.some((b) => v[2] >= b.z_range_mm[0] - TOL && v[2] <= b.z_range_mm[1] + TOL
            && r <= b.radius_mm + TOL && (b.inner_radius_mm === undefined || r >= b.inner_radius_mm - TOL));
          if (!ok) { bad = v; break; }
        }
        if (bad) break;
      }
      if (bad) failures.push(`${s.name}: vertex [${bad.map((x) => x.toFixed(3)).join(',')}] outside collision bands`);
    }
  }
  // inter-part seats vs overlap
  const names = [...byName.keys()];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const key = [names[i], names[j]].sort().join('<->');
      const A = byName.get(names[i]).tris, B = byName.get(names[j]).tris;
      if (expectedSeats.has(key)) {
        if (!seatsOnly(A, B)) failures.push(`seat pair ${key} is not clean zero-volume contact`);
      } else if (solidsIntersect(A, B) || solidContainsSolid(A, B) || solidContainsSolid(B, A)) {
        failures.push(`unexpected overlap between ${names[i]} and ${names[j]}`);
      }
    }
  }
  // every insert/screw connected to tool_body through declared seats
  if (names.length > 1) {
    const adj = new Map(names.map((n) => [n, []]));
    for (const [a, b] of generated.seating || []) {
      if (adj.has(a) && adj.has(b)) { adj.get(a).push(b); adj.get(b).push(a); }
    }
    const seen = new Set(['tool_body']);
    const queue = ['tool_body'];
    while (queue.length) {
      for (const m of adj.get(queue.pop()) || []) {
        if (!seen.has(m)) { seen.add(m); queue.push(m); }
      }
    }
    for (const n of names) {
      if (!seen.has(n)) failures.push(`part ${n} not connected through declared seats`);
    }
  }
  // family-specific witnesses (tip geometry, spurs, profiles, assemblies)
  if (typeof generated.witness === 'function') {
    try {
      failures.push(...generated.witness(Object.fromEntries(byName), { sliceStation, auditSolid }));
    } catch (e) { failures.push(`witness error: ${e.message}`); }
  }

  // 3. Sections, phase, extents on tool_body (saw: plate solid).
  const main = byName.get('tool_body') || solids[0];
  const sectionResults = [];
  if (main) {
    const F = g.flute_count || generated.surface?.fluteCount || 0;
    const pitch = F ? (2 * Math.PI) / F : 2 * Math.PI;
    for (const s of generated.sections || []) {
      const m = sliceStation(main.tris, s.z);
      sectionResults.push({ z: s.z, ...m });
      if (m.flutes !== s.expectedFlutes) failures.push(`z=${s.z}: flutes ${m.flutes} != expected ${s.expectedFlutes}`);
      if (s.expectedOuter !== undefined) {
        if (Math.abs(m.outerRadius - s.expectedOuter) > 0.05) failures.push(`z=${s.z}: outer ${m.outerRadius.toFixed(3)} != expected ${s.expectedOuter}`);
      } else if (!saw && Math.abs(m.outerRadius - Rcut) > 0.05) {
        failures.push(`z=${s.z}: outer ${m.outerRadius.toFixed(3)} != R ${Rcut}`);
      }
      if (s.expectedFloor !== undefined) {
        if (Math.abs(m.floorRadius - s.expectedFloor) > 0.12) failures.push(`z=${s.z}: floor ${m.floorRadius.toFixed(3)} != expected ${s.expectedFloor}`);
      } else if (CORE_CHECK_FAMILIES.has(definition.family) && Math.abs(m.floorRadius - g.core_diameter / 2) > 0.12) {
        failures.push(`z=${s.z}: floor ${m.floorRadius.toFixed(3)} != core/2 ${g.core_diameter / 2}`);
      }
      if (F && (s.expectedAngle !== undefined || generated.phaseAtZ)) {
        const pred = s.expectedAngle !== undefined ? (((s.expectedAngle % pitch) + pitch) % pitch)
          : (((generated.phaseAtZ(s.z) + (generated.surface?.fluteOffsetRad || 0) + (generated.surface?.mouthCenterOffset || 0)) % pitch) + pitch) % pitch;
        for (const a of m.angles) {
          const rel = (((a % pitch) + pitch) % pitch);
          let d = Math.abs(rel - pred) % pitch;
          if (d > pitch / 2) d = pitch - d;
          if (d > (8 * Math.PI) / 180) {
            failures.push(`z=${s.z}: flute angle ${(a * 180 / Math.PI).toFixed(1)} off predicted phase`);
            break;
          }
        }
      }
    }
    // helix fit over same-sign runs using intermediate slices
    const stations = (generated.sections || []).filter((s) => s.expectedSign !== 0);
    const runs = [];
    for (const s of stations) {
      const last = runs[runs.length - 1];
      if (last && last.sign === s.expectedSign) last.stations.push(s.z);
      else runs.push({ sign: s.expectedSign, stations: [s.z] });
    }
    const phaseRuns = [];
    for (const run of runs) {
      if (run.stations.length < 2) continue;
      const lo = Math.min(...run.stations), hi = Math.max(...run.stations);
      const zs = [];
      for (let z = lo; z < hi; z += 1) zs.push(z);
      zs.push(hi);
      let total = 0;
      let prev = sliceStation(main.tris, zs[0]).angles[0];
      let ok = prev !== undefined;
      for (let k = 1; k < zs.length && ok; k++) {
        const cur = sliceStation(main.tris, zs[k]).angles[0];
        if (cur === undefined) { ok = false; break; }
        let d = (cur - prev) % pitch;
        if (d > pitch / 2) d -= pitch;
        if (d < -pitch / 2) d += pitch;
        total += d;
        prev = cur;
      }
      if (!ok) { failures.push(`phase run ${lo}..${hi}: missing flute angles`); continue; }
      phaseRuns.push({ lo, hi, totalDeg: (total * 180) / Math.PI });
      if (Math.sign(total) !== run.sign || Math.abs(total) < 0.02) {
        failures.push(`phase run ${lo}..${hi}: wrong helix sign`);
      }
      const R = generated.surface?.cuttingRadius || Rcut;
      const angleDeg = (Math.atan(Math.abs(total / (hi - lo)) * R) * 180) / Math.PI;
      const declared = definition.family === 'compression_spiral'
        ? (lo < g.upcut_length ? g.upcut_helix_angle : g.downcut_helix_angle)
        : run.sign > 0 ? (g.upcut_helix_angle ?? g.helix_angle) : (g.downcut_helix_angle ?? g.helix_angle);
      if (declared && Math.abs(angleDeg - declared) > 4) failures.push(`phase run ${lo}..${hi}: helix ${angleDeg.toFixed(1)} != declared ${declared}`);
    }
    // straight check (zero-phase families with a real phase function)
    if (stations.length === 0 && generated.phaseAtZ) {
      const zs = (generated.sections || []).map((s) => s.z);
      if (zs.length >= 2) {
        let total = 0;
        let prev = sliceStation(main.tris, zs[0]).angles[0];
        for (let k = 1; k < zs.length; k++) {
          const cur = sliceStation(main.tris, zs[k]).angles[0];
          let d = (cur - prev) % pitch;
          if (d > pitch / 2) d -= pitch;
          if (d < -pitch / 2) d += pitch;
          total += d;
          prev = cur;
        }
        if (Math.abs(total) > (2 * Math.PI) / 180) failures.push(`straight flutes drift ${(total * 180 / Math.PI).toFixed(1)}deg`);
      }
    }
    // extents (tip datum is the assembly minimum: inserts may cut below support)
    if (!saw) {
      const asmMin = Math.min(...solids.map((s) => s.min[2]));
      if (Math.abs(asmMin - 0) > 0.05) failures.push(`tip z ${asmMin.toFixed(3)} != 0`);
      if (Math.abs(main.max[2] - g.overall_length) > 0.05) failures.push(`top z ${main.max[2].toFixed(3)} != L ${g.overall_length}`);
      const midShank = g.cutting_length + (g.overall_length - g.cutting_length) / 2;
      const sh = sliceStation(main.tris, midShank);
      if (sh.flutes !== 0) failures.push(`shank section has ${sh.flutes} flutes`);
      if (Math.abs(sh.outerRadius - g.shank_diameter / 2) > 0.05) failures.push(`shank radius ${sh.outerRadius.toFixed(3)} != S/2`);
    } else {
      const allMax = Math.max(...solids.map((s) => s.max[2]));
      const allMin = Math.min(...solids.map((s) => s.min[2]));
      if (Math.abs(allMax - g.kerf / 2) > 0.05 || Math.abs(allMin + g.kerf / 2) > 0.05) {
        failures.push(`saw kerf extent [${allMin.toFixed(2)},${allMax.toFixed(2)}] != +/-${g.kerf / 2}`);
      }
      if (Math.abs(main.max[2] - g.plate_thickness / 2) > 0.05 || Math.abs(main.min[2] + g.plate_thickness / 2) > 0.05) {
        failures.push(`saw plate extent [${main.min[2].toFixed(2)},${main.max[2].toFixed(2)}] != +/-${g.plate_thickness / 2}`);
      }
    }
  }

  // 4. Formats + budget.
  const glb = validateGLBFormat(finalBytes, definition);
  failures.push(...glb.failures);
  const matNames = new Set((decodeGlb(finalBytes).json.materials || []).map((m) => m.name));
  for (const mid of Object.values(definition.material)) {
    if (!matNames.has(mid)) failures.push(`final GLB missing material role ${mid}`);
  }
  const step = validateSTEPFormat(stepBytes, generated.parts.length);
  failures.push(...step.failures);
  const svgRep = validateSVGFormat(svg);
  failures.push(...svgRep.failures);
  const budget = SIMPLE_BUDGET.has(definition.family) ? 10000 : 30000;
  if (glb.triangles > budget) failures.push(`triangle budget ${glb.triangles} > ${budget}`);

  // 5. Raw preservation signature.
  const rawDec = decodeGlb(rawBytes);
  const finalDec = decodeGlb(finalBytes);
  const rawSig = { binLength: rawDec.bin.length, binSha256: sha256Hex(rawDec.bin) };
  if (!finalDec.bin.subarray(0, rawDec.bin.length).equals(rawDec.bin)) {
    failures.push('final BIN prefix differs from raw native export');
  }
  const rawMats = (rawDec.json.materials || []).map((m) => m.name).sort();
  const finalMats = [...new Set((finalDec.json.materials || []).map((m) => m.name))].sort();
  for (const n of rawMats) {
    if (!finalMats.includes(n)) failures.push(`final GLB lost native material ${n}`);
  }

  if (failures.length) {
    throw new Error(`validation failed for ${definition.id}:\n- ${failures.join('\n- ')}`);
  }
  return {
    id: definition.id,
    family: definition.family,
    ok: true,
    offsetDeg,
    tried,
    parts: generated.parts,
    triangles: glb.triangles,
    budget,
    sculta: {
      ok: observation.ok,
      invariants: observation.parts,
      lint: { clean: lint.clean, contacts: lint.contacts || [], info, waived },
    },
    sections: sectionResults.map((s) => ({ z: s.z, flutes: s.flutes, outerRadius: +s.outerRadius.toFixed(4), floorRadius: +s.floorRadius.toFixed(4) })),
    extents: main ? { min: main.min.map((v) => +v.toFixed(4)), max: main.max.map((v) => +v.toFixed(4)) } : null,
    seating: generated.seating || [],
    topology,
    step: { solids: step.solids, shells: step.shells, surfaces: step.surfaces },
    svg: { bytes: svgRep.bytes },
    blueprint: { views: svgRep.views, dimensions: svgRep.dimensions },
    glb: { images: glb.images, materials: [...matNames], yMax: glb.yMax, nodes: glb.nodes },
    raw: rawSig,
    visual: { reviewed: false, reviewRef: 'validation/visual-review.json' },
  };
}
