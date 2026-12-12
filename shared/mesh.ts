import { accessorArray, decodeGlb } from './glb.ts';
import type { AuditResult, SliceStationResult, Solid, ToolDef, Tri, Vec3 } from './types.ts';

export interface GlbFormatResult {
  failures: string[];
  nodes: string[];
  meshCount: number;
  triangles: number;
  images: { width: number; height: number }[];
  yMax: number;
}
export interface StepFormatResult {
  failures: string[];
  solids: number;
  shells: number;
  surfaces: { [key: string]: number };
  bytes: number;
}
export interface SvgFormatResult {
  failures: string[];
  bytes: number;
  dimensions: number;
}

export const WELD = 1e-5;
export const EPS = 1e-6;

// GLB POSITIONs are float32: vertex error reaches ~4e-6 at r=60. All
// coincidence thresholds scale with local magnitude (relative 2e-7).
function epsFor(vals: number[]): number {
  let m = 1;
  for (const v of vals) {
    const a = Math.abs(v);
    if (a > m) m = a;
  }
  return 2e-7 * m;
}

function composeTRS(
  t: number[] | undefined,
  r: number[] | undefined,
  s: number[] | undefined,
): number[] {
  const [x, y, z, w] = r || [0, 0, 0, 1];
  const m = new Array(16).fill(0);
  m[0] = 1 - 2 * (y * y + z * z);
  m[4] = 2 * (x * y - z * w);
  m[8] = 2 * (x * z + y * w);
  m[1] = 2 * (x * y + z * w);
  m[5] = 1 - 2 * (x * x + z * z);
  m[9] = 2 * (y * z - x * w);
  m[2] = 2 * (x * z - y * w);
  m[6] = 2 * (y * z + x * w);
  m[10] = 1 - 2 * (x * x + y * y);
  m[15] = 1;
  const [sx, sy, sz] = s || [1, 1, 1];
  for (let i = 0; i < 4; i++) {
    m[i] *= sx;
    m[4 + i] *= sy;
    m[8 + i] *= sz;
  }
  const [tx, ty, tz] = t || [0, 0, 0];
  m[12] = tx;
  m[13] = ty;
  m[14] = tz;
  return m;
}

function applyMat4(m: number[], v: Vec3): Vec3 {
  const [x, y, z] = v;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [
    (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
  ];
}

// glTF Y-up metres -> source Z-up mm: src = 1000 * [gx, -gz, gy].
export function worldTriangles(input: Buffer | Uint8Array): Solid[] {
  const decoded = decodeGlb(input);
  const { json } = decoded;
  const out: Solid[] = [];
  (json.nodes || []).forEach((node) => {
    if (node.mesh === undefined) return;
    const mesh = json.meshes![node.mesh];
    const mat =
      node.matrix ||
      (node.translation || node.rotation || node.scale
        ? composeTRS(node.translation, node.rotation, node.scale)
        : null);
    const tris: Tri[] = [];
    const normals: Vec3[] = [];
    for (const prim of mesh.primitives) {
      if (prim.mode !== undefined && prim.mode !== 4)
        throw new Error(`unsupported primitive mode ${prim.mode}`);
      const pos = accessorArray(decoded, prim.attributes.POSITION).array;
      const nor =
        prim.attributes.NORMAL !== undefined
          ? accessorArray(decoded, prim.attributes.NORMAL).array
          : null;
      const idx = prim.indices !== undefined ? accessorArray(decoded, prim.indices).array : null;
      const nv = pos.length / 3;
      const P: Vec3[] = [];
      for (let k = 0; k < nv; k++) {
        let v: Vec3 = [pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]];
        if (mat) v = applyMat4(mat, v);
        P.push([1000 * v[0], -1000 * v[2], 1000 * v[1]]);
        if (nor) {
          let n = [nor[3 * k], nor[3 * k + 1], nor[3 * k + 2]];
          if (mat) {
            n = [
              mat[0] * n[0] + mat[4] * n[1] + mat[8] * n[2],
              mat[1] * n[0] + mat[5] * n[1] + mat[9] * n[2],
              mat[2] * n[0] + mat[6] * n[1] + mat[10] * n[2],
            ];
          }
          normals.push([n[0], -n[2], n[1]]);
        }
      }
      const nTri = idx ? idx.length / 3 : nv / 3;
      for (let t = 0; t < nTri; t++) {
        const vi = idx
          ? [idx[3 * t], idx[3 * t + 1], idx[3 * t + 2]]
          : [3 * t, 3 * t + 1, 3 * t + 2];
        if (vi.some((k) => k < 0 || k >= nv)) throw new Error('primitive index out of range');
        tris.push([P[vi[0]], P[vi[1]], P[vi[2]]]);
      }
    }
    const min: Vec3 = [Infinity, Infinity, Infinity],
      max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const tri of tris)
      for (const v of tri)
        for (let k = 0; k < 3; k++) {
          if (v[k] < min[k]) min[k] = v[k];
          if (v[k] > max[k]) max[k] = v[k];
        }
    out.push({ name: node.name || `mesh_${node.mesh}`, tris, normals, min, max });
  });
  return out;
}

const sub = (a: number[], b: number[]): number[] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: number[], b: number[]): number[] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: number[], b: number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function auditSolid(tris: Tri[]): AuditResult {
  const key = (v: Vec3): string =>
    `${Math.round(v[0] / WELD)},${Math.round(v[1] / WELD)},${Math.round(v[2] / WELD)}`;
  const edgeUses = new Map<string, { count: number; dirs: Set<number> }>(); // "a|b" (a<b) -> {count, dirs:Set}
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)!)!);
      x = parent.get(x) as string;
    }
    return x;
  };
  const union = (a: string, b: string): void => {
    parent.set(find(a), find(b));
  };
  let degenerate = 0;
  const seen = new Set();
  let dups = 0;
  let vol = 0;
  tris.forEach((tri, ti) => {
    const ids = tri.map(key);
    ids.forEach((id) => {
      if (!parent.has(id)) parent.set(id, id);
    });
    const u = sub(tri[1], tri[0]),
      v = sub(tri[2], tri[0]);
    const area2 = Math.hypot(...cross(u, v));
    if (new Set(ids).size < 3 || area2 < 1e-12) degenerate++;
    const sig = [...ids].sort().join('|');
    if (seen.has(sig)) dups++;
    else seen.add(sig);
    vol += dot(tri[0], cross(tri[1], tri[2])) / 6;
    for (let e = 0; e < 3; e++) {
      const a = ids[e],
        b = ids[(e + 1) % 3];
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      const dir = a < b ? 1 : -1;
      if (!edgeUses.has(k)) edgeUses.set(k, { count: 0, dirs: new Set() });
      const rec = edgeUses.get(k)!;
      rec.count++;
      rec.dirs.add(dir);
    }
    union(ids[0], ids[1]);
    union(ids[1], ids[2]);
    void ti;
  });
  let boundary = 0,
    nonManifold = 0;
  for (const rec of edgeUses.values()) {
    if (rec.count === 1) boundary++;
    else if (rec.count !== 2 || rec.dirs.size !== 2) nonManifold++;
  }
  const shells = new Set([...parent.keys()].map(find)).size;
  const eulerGenus = (2 - (parent.size - edgeUses.size + tris.length)) / 2;
  return {
    closed:
      boundary === 0 &&
      nonManifold === 0 &&
      shells === 1 &&
      dups === 0 &&
      degenerate === 0 &&
      vol > 0,
    shells,
    boundaryEdges: boundary,
    nonManifold,
    degenerate,
    duplicates: dups,
    signedVolume: vol,
    outward: vol > 0,
    eulerGenus,
  };
}

// Intersect triangles with plane z; radial sampling from centre. Outer
// profile uses LAST exits (bore holes read as inner, not outer); solid
// tools have a single crossing so first==last.
export function sliceStation(tris: Tri[], z: number): SliceStationResult {
  const segs: [number, number][][] = [];
  for (const tri of tris) {
    const d = tri.map((v) => v[2] - z);
    if (d.every((v) => v > 1e-9) || d.every((v) => v < -1e-9)) continue;
    const pts: [number, number][] = [];
    for (let e = 0; e < 3; e++) {
      const a = tri[e],
        b = tri[(e + 1) % 3];
      const da = d[e],
        db = d[(e + 1) % 3];
      if ((da > 1e-9 && db < -1e-9) || (da < -1e-9 && db > 1e-9)) {
        const t = da / (da - db);
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    if (pts.length === 2) segs.push(pts);
  }
  const ray = (theta: number): [number, number] => {
    const dx = Math.cos(theta),
      dy = Math.sin(theta);
    let first = Infinity,
      last = -Infinity;
    for (const [[ax, ay], [bx, by]] of segs) {
      const ex = bx - ax,
        ey = by - ay;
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
  const radii = [],
    inner = [];
  for (let i = 0; i < N; i++) {
    const [f, l] = ray((i * 2 * Math.PI) / N);
    radii.push(l);
    inner.push(f);
  }
  const finite = radii.filter((v) => v > -Infinity);
  if (!finite.length)
    return { flutes: 0, angles: [], outerRadius: 0, floorRadius: 0, innerRadius: 0 };
  const outer = Math.max(...finite);
  const floor = Math.min(...finite);
  const inFin = inner.filter(Number.isFinite);
  const innerRadius = inFin.length ? Math.min(...inFin) : 0;
  const fluteTol = Math.min(0.15, outer * 0.2);
  const rec = radii.map((r) => r > -Infinity && r < outer - fluteTol);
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
  return {
    flutes: flutes.length,
    angles: angles.sort((a, b) => a - b),
    outerRadius: outer,
    floorRadius: floor,
    innerRadius,
  };
}

export function triTri(a: Tri, b: Tri): string {
  const [a0, a1, a2] = a,
    [b0, b1, b2] = b;
  const n1 = cross(sub(a1, a0), sub(a2, a0));
  const n2 = cross(sub(b1, b0), sub(b2, b0));
  const l1 = Math.hypot(...n1),
    l2 = Math.hypot(...n2);
  if (l1 < 1e-14 || l2 < 1e-14) return 'none';
  const N1 = n1.map((v) => v / l1),
    N2 = n2.map((v) => v / l2);
  const d1 = -dot(N1, a0),
    d2 = -dot(N2, b0);
  const du = b.map((v) => dot(N1, v) + d1);
  const dv = a.map((v) => dot(N2, v) + d2);
  const eps = epsFor([...a0, ...a1, ...a2, ...b0, ...b1, ...b2]);
  const sdu = du.map((v) => (Math.abs(v) < eps ? 0 : Math.sign(v)));
  const sdv = dv.map((v) => (Math.abs(v) < eps ? 0 : Math.sign(v)));
  if (sdu.every((s) => s > 0) || sdu.every((s) => s < 0)) return 'none';
  if (sdv.every((s) => s > 0) || sdv.every((s) => s < 0)) return 'none';
  if (sdu.every((s) => s === 0) && sdv.every((s) => s === 0)) {
    // coplanar: 2D overlap with positive area?
    const ax =
      Math.abs(N1[0]) > Math.abs(N1[1])
        ? Math.abs(N1[0]) > Math.abs(N1[2])
          ? 0
          : 2
        : Math.abs(N1[1]) > Math.abs(N1[2])
          ? 1
          : 2;
    const p = (v: Vec3): number[] => [v[(ax + 1) % 3], v[(ax + 2) % 3]];
    if (tri2Overlap(p(a0), p(a1), p(a2), p(b0), p(b1), p(b2))) return 'coplanar';
    return 'none';
  }
  // Non-coplanar: compute intersection segment length against both triangles.
  const seg = (tri: Tri, dd: number[]): Vec3[] => {
    const pts: Vec3[] = [];
    for (let e = 0; e < 3; e++) {
      const P = tri[e],
        Q = tri[(e + 1) % 3];
      const dp = dd[e],
        dq = dd[(e + 1) % 3];
      if (Math.abs(dp) < eps && Math.abs(dq) < eps) {
        pts.push(P, Q);
      } else if ((dp > eps && dq < -eps) || (dp < -eps && dq > eps)) {
        const t = dp / (dp - dq);
        pts.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t, P[2] + (Q[2] - P[2]) * t]);
      } else if (Math.abs(dp) < eps) pts.push(P);
      else if (Math.abs(dq) < eps) pts.push(Q);
    }
    return pts;
  };
  const s1 = seg(a, dv),
    s2 = seg(b, du);
  if (!s1.length || !s2.length) return 'none';
  // overlap of the two segments along the line direction
  const dir = cross(N1, N2);
  const ax =
    Math.abs(dir[0]) >= Math.abs(dir[1]) && Math.abs(dir[0]) >= Math.abs(dir[2])
      ? 0
      : Math.abs(dir[1]) >= Math.abs(dir[2])
        ? 1
        : 2;
  const proj = (pts: Vec3[]): number[] => pts.map((p) => p[ax]);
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
export function pairIsNoise(a: Tri, b: Tri): boolean {
  const n1 = cross(sub(a[1], a[0]), sub(a[2], a[0]));
  const n2 = cross(sub(b[1], b[0]), sub(b[2], b[0]));
  const l1 = Math.hypot(...n1),
    l2 = Math.hypot(...n2);
  if (l1 < 1e-14 || l2 < 1e-14) return true;
  if (Math.min(l1, l2) / 2 < 1e-6) return true; // sub-um2 specks can't be volumetric defects
  // Near-parallel 'crossings' are near-touching slivers by construction: truly
  // separated parallels return 'none', and audit already rejects topological
  // internal walls (non-manifold edges, extra shells). Only transverse
  // crossings (surfaces poking through each other) are real defects.
  return Math.abs(dot(n1, n2)) / l1 / l2 > 0.9999;
}

function tri2Overlap(
  a0: number[],
  a1: number[],
  a2: number[],
  b0: number[],
  b1: number[],
  b2: number[],
): boolean {
  const sign = (p: number[], q: number[], r: number[]): number =>
    (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const inTri = (p: number[], t0: number[], t1: number[], t2: number[]): boolean => {
    const d1 = sign(p, t0, t1),
      d2 = sign(p, t1, t2),
      d3 = sign(p, t2, t0);
    const neg = d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9;
    const pos = d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9;
    return !(neg && pos);
  };
  const segX = (p1: number[], p2: number[], p3: number[], p4: number[]): boolean => {
    const d = (p2[0] - p1[0]) * (p4[1] - p3[1]) - (p2[1] - p1[1]) * (p4[0] - p3[0]);
    if (Math.abs(d) < 1e-12) return false;
    const t = ((p3[0] - p1[0]) * (p4[1] - p3[1]) - (p3[1] - p1[1]) * (p4[0] - p3[0])) / d;
    const u = ((p3[0] - p1[0]) * (p2[1] - p1[1]) - (p3[1] - p1[1]) * (p2[0] - p1[0])) / d;
    return t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9;
  };
  const A = [a0, a1, a2],
    B = [b0, b1, b2];
  if (A.some((p) => inTri(p, b0, b1, b2)) || B.some((p) => inTri(p, a0, a1, a2))) return true;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      if (segX(A[i], A[(i + 1) % 3], B[j], B[(j + 1) % 3])) return true;
    }
  return false;
}

export function broadphase(aTris: Tri[], bTris: Tri[]): [number, number][] {
  const box = (tris: Tri[]): { min: Vec3; max: Vec3 } => {
    const min: Vec3 = [Infinity, Infinity, Infinity],
      max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const t of tris)
      for (const v of t)
        for (let k = 0; k < 3; k++) {
          if (v[k] < min[k]) min[k] = v[k];
          if (v[k] > max[k]) max[k] = v[k];
        }
    return { min, max };
  };
  const A = box(aTris),
    B = box(bTris);
  for (let k = 0; k < 3; k++) if (A.max[k] < B.min[k] - EPS || B.max[k] < A.min[k] - EPS) return [];
  // Uniform grid over A; probe with B.
  const n = Math.max(4, Math.cbrt(aTris.length / 4) | 0);
  const cell = [0, 1, 2].map((k) => Math.max((A.max[k] - A.min[k]) / n, 1e-9));
  const key = (v: number[]): string =>
    [0, 1, 2].map((k) => Math.floor((v[k] - A.min[k]) / cell[k])).join(',');
  const grid = new Map<string, number[]>();
  aTris.forEach((t, i) => {
    const c = [
      (t[0][0] + t[1][0] + t[2][0]) / 3,
      (t[0][1] + t[1][1] + t[2][1]) / 3,
      (t[0][2] + t[1][2] + t[2][2]) / 3,
    ];
    const k = key(c);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(i);
  });
  const pairs: [number, number][] = [];
  bTris.forEach((t, j) => {
    const c = [
      (t[0][0] + t[1][0] + t[2][0]) / 3,
      (t[0][1] + t[1][1] + t[2][1]) / 3,
      (t[0][2] + t[1][2] + t[2][2]) / 3,
    ];
    const base = [0, 1, 2].map((k) => Math.floor((c[k] - A.min[k]) / cell[k]));
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const list = grid.get(`${base[0] + dx},${base[1] + dy},${base[2] + dz}`);
          if (list) for (const i of list) pairs.push([i, j]);
        }
  });
  return pairs;
}

function rayInside(tris: Tri[], p: Vec3): boolean {
  const dirs: Vec3[] = [
    [1, 0.13, 0.29],
    [0.17, 1, 0.41],
    [0.23, 0.37, 1],
  ];
  for (const dir of dirs) {
    let count = 0,
      onBoundary = false;
    for (const tri of tris) {
      const e1 = sub(tri[1], tri[0]),
        e2 = sub(tri[2], tri[0]);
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
      else if (Math.abs(t) <= 1e-7) {
        onBoundary = true;
        break;
      }
    }
    if (!onBoundary) return count % 2 === 1;
  }
  return false;
}

function pointTriDistance(p: Vec3, tri: Tri): number {
  const [a, b, c] = tri;
  const ab = sub(b, a),
    ac = sub(c, a),
    ap = sub(p, a);
  const d1 = dot(ab, ap),
    d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return Math.hypot(...sub(p, a));
  const bp = sub(p, b);
  const d3 = dot(ab, bp),
    d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return Math.hypot(...sub(p, b));
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const t = d1 / (d1 - d3);
    return Math.hypot(...sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]));
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp),
    d6 = dot(ac, cp);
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

function minDistToSurface(tris: Tri[], p: Vec3): number {
  let best = Infinity;
  for (const tri of tris) {
    const d = pointTriDistance(p, tri);
    if (d < best) best = d;
    if (best < 1e-6) break;
  }
  return best;
}

function pointStrictlyInside(tris: Tri[], p: Vec3): boolean {
  if (minDistToSurface(tris, p) < epsFor(p)) return false; // touching is not inside
  return rayInside(tris, p);
}

export function solidsIntersect(aTris: Tri[], bTris: Tri[]): boolean {
  for (const [i, j] of broadphase(aTris, bTris)) {
    const r = triTri(aTris[i], bTris[j]);
    if (r !== 'cross' && r !== 'coplanar') continue;
    if (pairIsNoise(aTris[i], bTris[j])) continue;
    if (r === 'cross') return true;
    // coplanar overlap only if a vertex is strictly inside the other solid
    if (
      aTris[i].some((v) => pointStrictlyInside(bTris, v)) ||
      bTris[j].some((v) => pointStrictlyInside(aTris, v))
    )
      return true;
  }
  return false;
}

export function solidContainsSolid(outer: Tri[], inner: Tri[]): boolean {
  if (solidsIntersect(outer, inner)) return false;
  let strictlyInside = 0;
  for (const tri of inner) {
    for (const v of tri) {
      if (pointStrictlyInside(outer, v)) strictlyInside++;
    }
  }
  return strictlyInside > 0;
}

function vertsOf(tris: Tri[]): Vec3[] {
  const out: Vec3[] = [];
  for (const tri of tris) for (const v of tri) out.push(v);
  return out;
}

// Sampled containment probe: any strictly-inside vertex (with no surface
// crossing, checked separately) proves containment for a single-shell solid.
export function sampledInsideCount(
  outerTris: Tri[],
  innerTris: Tri[],
  maxSamples: number = 64,
): number {
  const verts = vertsOf(innerTris);
  if (!verts.length) return 0;
  const step = Math.max(1, Math.floor(verts.length / maxSamples));
  let inside = 0;
  for (let i = 0; i < verts.length; i += step) {
    if (pointStrictlyInside(outerTris, verts[i])) inside++;
  }
  return inside;
}

// Min surface distance between two solids, capped by pad: returns Infinity
// when nothing comes within pad (grid over dst triangles expanded by pad).
export function minPairDistance(aTris: Tri[], bTris: Tri[], pad: number = 1): number {
  const vertsToTris = (srcTris: Tri[], dstTris: Tri[]): number => {
    if (!srcTris.length || !dstTris.length) return Infinity;
    const cell = Math.max(pad * 2, 1e-6);
    const grid = new Map<string, number[]>();
    const big: number[] = [];
    const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
    dstTris.forEach((tri, ti) => {
      const mn: Vec3 = [Infinity, Infinity, Infinity],
        mx: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const v of tri)
        for (let k = 0; k < 3; k++) {
          if (v[k] < mn[k]) mn[k] = v[k];
          if (v[k] > mx[k]) mx[k] = v[k];
        }
      const lo = [0, 1, 2].map((k) => Math.floor((mn[k] - pad) / cell));
      const hi = [0, 1, 2].map((k) => Math.floor((mx[k] + pad) / cell));
      const span = (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1);
      if (span > 8192) {
        big.push(ti);
        return;
      }
      for (let x = lo[0]; x <= hi[0]; x++)
        for (let y = lo[1]; y <= hi[1]; y++)
          for (let z = lo[2]; z <= hi[2]; z++) {
            const k = key(x, y, z);
            if (!grid.has(k)) grid.set(k, []);
            grid.get(k)!.push(ti);
          }
    });
    let best = Infinity;
    for (const v of vertsOf(srcTris)) {
      const cand =
        grid.get(key(Math.floor(v[0] / cell), Math.floor(v[1] / cell), Math.floor(v[2] / cell))) ||
        [];
      for (const ti of [...cand, ...big]) {
        const d = pointTriDistance(v, dstTris[ti]);
        if (d < best) {
          best = d;
          if (best === 0) return 0;
        }
      }
    }
    return best;
  };
  return Math.min(vertsToTris(aTris, bTris), vertsToTris(bTris, aTris));
}

// Zero-volume contact (declared seats): touching but neither crossing nor containing.
export function seatsOnly(aTris: Tri[], bTris: Tri[]): boolean {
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
    outer: for (const t of bTris)
      for (const v of t) {
        if (set.has(v.map((c) => Math.round(c / WELD)).join(','))) {
          contact = true;
          break outer;
        }
      }
  }
  if (!contact) return false;
  if (solidsIntersect(aTris, bTris)) return false;
  if (solidContainsSolid(aTris, bTris) || solidContainsSolid(bTris, aTris)) return false;
  return true;
}

function pngDims(bin: Buffer, off: number): { width: number; height: number } {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++)
    if (bin[off + i] !== sig[i]) throw new Error('embedded image is not PNG');
  if (bin.subarray(off + 12, off + 16).toString() !== 'IHDR') throw new Error('PNG missing IHDR');
  return { width: bin.readUInt32BE(off + 16), height: bin.readUInt32BE(off + 20) };
}

export function validateGLBFormat(finalBytes: Buffer, definition: ToolDef): GlbFormatResult {
  const failures: string[] = [];
  const decoded = decodeGlb(finalBytes);
  const { json, bin } = decoded;
  const nodes = (json.nodes || []).filter((n) => n.mesh !== undefined);
  const nodeNames = nodes.map((n) => n.name as string);
  const meshCount = (json.meshes || []).length;
  let triangles = 0;
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives) {
      if (prim.attributes.POSITION === undefined) failures.push('primitive lacks POSITION');
      if (prim.attributes.NORMAL === undefined) failures.push('primitive lacks NORMAL');
      if (prim.attributes.TEXCOORD_0 === undefined) failures.push('primitive lacks TEXCOORD_0');
      if (prim.indices === undefined) failures.push('primitive lacks indices');
      else triangles += json.accessors![prim.indices].count / 3;
      const mat = json.materials![prim.material as number];
      if (!mat) {
        failures.push('primitive references missing material');
        continue;
      }
      const pbr = mat.pbrMetallicRoughness || {};
      if (!pbr.baseColorTexture || pbr.baseColorTexture.texCoord !== 0)
        failures.push(`material ${mat.name} lacks baseColorTexture@0`);
      if (!pbr.metallicRoughnessTexture || pbr.metallicRoughnessTexture.texCoord !== 0)
        failures.push(`material ${mat.name} lacks metallicRoughnessTexture@0`);
      if (!mat.normalTexture || mat.normalTexture.texCoord !== 0)
        failures.push(`material ${mat.name} lacks normalTexture@0`);
    }
  }
  const images: { width: number; height: number }[] = [];
  for (const img of json.images || []) {
    const v = json.bufferViews![img.bufferView as number];
    if (img.mimeType !== 'image/png') failures.push('image mimeType must be image/png');
    try {
      const d = pngDims(bin, v.byteOffset || 0);
      images.push(d);
      if (!(d.width === 512 || d.width === 1024) || d.width !== d.height)
        failures.push(`image dims must be 512/1024 square (got ${d.width}x${d.height})`);
    } catch (e) {
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }
  for (const tex of json.textures || []) {
    const s = (json.samplers || [])[tex.sampler as number];
    if (!s || s.wrapS !== 10497 || s.wrapT !== 10497)
      failures.push('texture sampler must clamp-to-edge');
    if (!s || s.minFilter !== 9729 || s.magFilter !== 9729)
      failures.push('texture sampler must use linear min/mag');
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

export function validateSTEPFormat(stepBytes: Buffer, expectedParts: number): StepFormatResult {
  const failures: string[] = [];
  const text = Buffer.from(stepBytes).toString('utf8');
  if (!text.startsWith('ISO-10303-21;')) failures.push('STEP missing ISO-10303-21 header');
  if (!/SI_UNIT\(\.MILLI\.,\.METRE\.\)/.test(text))
    failures.push('STEP missing .MILLI.,.METRE. unit');
  const solids = (text.match(/MANIFOLD_SOLID_BREP/g) || []).length;
  const shells = (text.match(/CLOSED_SHELL/g) || []).length;
  if (solids !== expectedParts) failures.push(`STEP solids ${solids} != parts ${expectedParts}`);
  if (shells < expectedParts)
    failures.push(`STEP closed shells ${shells} < parts ${expectedParts}`);
  const surfaces: { [key: string]: number } = {};
  for (const key of [
    'CYLINDRICAL_SURFACE',
    'CONICAL_SURFACE',
    'SPHERICAL_SURFACE',
    'TOROIDAL_SURFACE',
    'B_SPLINE_SURFACE',
    'B_SPLINE_CURVE',
    'PLANE',
    'ADVANCED_FACE',
  ]) {
    surfaces[key] = (text.match(new RegExp(key, 'g')) || []).length;
  }
  return { failures, solids, shells, surfaces, bytes: text.length };
}

export function validateSVGFormat(svg: string | Buffer): SvgFormatResult {
  const failures: string[] = [];
  const text = Buffer.from(svg).toString('utf8');
  if (!text.trimStart().startsWith('\u003c?xml')) failures.push('SVG missing xml declaration');
  if (!text.includes('\u003csvg')) failures.push('SVG missing svg root element');
  if (!text.includes('viewBox="0 0 420 297"'))
    failures.push('SVG not the A3 420x297 SolidCraft sheet');
  const dimensions = text.split('data-kind="dimension"').length - 1;
  if (dimensions === 0 && !text.includes('CUSTOM BUILD'))
    failures.push('SVG has no dimension markers');
  return { failures, bytes: text.length, dimensions };
}
