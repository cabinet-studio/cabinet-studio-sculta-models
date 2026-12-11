// Vector hidden-line projection for technical sheets.
// Consumes read-only {name, tris} in source mm (Z-up); direction points from
// the part toward the camera (orthographic). No mesh mutation, no invented edges.

import { sliceSection } from './validate.mjs';

const WELD = 1e-5;
const SNAP = 1e-4;
const EDGE_ON = 1e-9;
const FEATURE_DIHEDRAL = Math.PI / 6; // 30deg

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 0)) throw new Error('blueprint: degenerate view vector');
  return [v[0] / l, v[1] / l, v[2] / l];
};

function basis(direction, up) {
  const fwd = norm(direction);
  let right = cross(up, fwd);
  const rl = Math.hypot(...right);
  if (!(rl > 1e-9)) throw new Error('blueprint: view up parallel to direction');
  right = [right[0] / rl, right[1] / rl, right[2] / rl];
  const up2 = cross(fwd, right); // already unit: fwd ⊥ right
  return { fwd, right, up2 };
}

// Clip segment a+t*d (t in [0,1]) to the inside of triangle p (CCW-sign aware).
// Returns [t0,t1] or null.
function clipToTriangle(a, d, p) {
  const area2 = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
  if (Math.abs(area2) < 1e-18) return null;
  const s = area2 > 0 ? 1 : -1;
  let t0 = 0, t1 = 1;
  for (let e = 0; e < 3; e++) {
    const e0 = p[e], e1 = p[(e + 1) % 3];
    const ex = e1[0] - e0[0], ey = e1[1] - e0[1];
    // inward normal (flip by orientation sign)
    const nx = -s * ey, ny = s * ex;
    const num = nx * (a[0] - e0[0]) + ny * (a[1] - e0[1]);
    const den = nx * d[0] + ny * d[1];
    if (Math.abs(den) < 1e-18) {
      if (num < -1e-12) return null;
      continue;
    }
    const t = -num / den;
    if (den > 0) { if (t > t0) t0 = t; }
    else { if (t < t1) t1 = t; }
    if (t0 > t1) return null;
  }
  return [Math.max(0, t0), Math.min(1, t1)];
}

function baryDepths(q, p, depths) {
  const d0x = p[1][0] - p[0][0], d0y = p[1][1] - p[0][1];
  const d1x = p[2][0] - p[0][0], d1y = p[2][1] - p[0][1];
  const det = d0x * d1y - d1x * d0y;
  if (Math.abs(det) < 1e-24) return null;
  const qx = q[0] - p[0][0], qy = q[1] - p[0][1];
  const w1 = (qx * d1y - qy * d1x) / det;
  const w2 = (d0x * qy - d0y * qx) / det;
  const w0 = 1 - w1 - w2;
  return w0 * depths[0] + w1 * depths[1] + w2 * depths[2];
}

function mergeIntervals(iv) {
  iv.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of iv) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-9) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const snapV = (v) => Math.round(v / SNAP) * SNAP;

function canonicalSeg(x0, y0, x1, y1) {
  x0 = snapV(x0); y0 = snapV(y0); x1 = snapV(x1); y1 = snapV(y1);
  if (x0 > x1 || (x0 === x1 && y0 > y1)) [x0, y0, x1, y1] = [x1, y1, x0, y0];
  if (Math.hypot(x1 - x0, y1 - y0) < 1e-12) return null; // snapped to a point
  return [x0, y0, x1, y1];
}

function lineKey(x0, y0, x1, y1) {
  let nx = x1 - x0, ny = y1 - y0;
  const l = Math.hypot(nx, ny);
  nx /= l; ny /= l;
  if (nx < -1e-12 || (Math.abs(nx) <= 1e-12 && ny < 0)) { nx = -nx; ny = -ny; }
  const c = -ny * x0 + nx * y0;
  return `${nx.toFixed(6)},${ny.toFixed(6)},${c.toFixed(4)}`;
}

// Union collinear overlapping/touching ranges within one segment list.
function unionCollinear(segs) {
  const groups = new Map();
  for (const [x0, y0, x1, y1] of segs) {
    const k = lineKey(x0, y0, x1, y1);
    if (!groups.has(k)) groups.set(k, { dir: null, segs: [] });
    groups.get(k).segs.push([x0, y0, x1, y1]);
  }
  const out = [];
  const merged = new Map(); // key -> [{s0,s1,dir,ref}]
  for (const [k, g] of groups) {
    const [x0, y0, x1, y1] = g.segs[0];
    let nx = x1 - x0, ny = y1 - y0;
    const l = Math.hypot(nx, ny);
    nx /= l; ny /= l;
    const iv = g.segs.map(([a0, b0, a1, b1]) => {
      const s0 = nx * (a0 - x0) + ny * (b0 - y0);
      const s1 = nx * (a1 - x0) + ny * (b1 - y0);
      return [Math.min(s0, s1), Math.max(s0, s1)];
    }).sort((a, b) => a[0] - b[0]);
    const runs = [];
    for (const [a, b] of iv) {
      const last = runs[runs.length - 1];
      if (last && a <= last[1] + SNAP) last[1] = Math.max(last[1], b);
      else runs.push([a, b]);
    }
    merged.set(k, { runs, nx, ny, x0, y0 });
    for (const [a, b] of runs) {
      if (b - a < 1e-9) continue;
      const cs = canonicalSeg(x0 + nx * a, y0 + ny * a, x0 + nx * b, y0 + ny * b);
      if (cs) out.push(cs);
    }
  }
  return { out, merged };
}

export function projectVisibleEdges(solids, direction, up) {
  const { fwd, right, up2 } = basis(direction, up);
  const proj = (p) => [dot(p, right), dot(p, up2)];
  const depth = (p) => dot(p, fwd);

  // Scene span for scale-aware tolerance.
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const s of solids) for (const tri of s.tris) for (const v of tri) {
    for (let k = 0; k < 3; k++) {
      if (v[k] < mn[k]) mn[k] = v[k];
      if (v[k] > mx[k]) mx[k] = v[k];
    }
  }
  const span = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const tol = Math.max(1e-5, 2e-7 * span);

  // Global projected triangles (occluders) + per-part welded edges.
  const occ = []; // {p:[[x,y]x3], d:[d0,d1,d2], bb}
  const candidates = []; // {a:[x,y], b:[x,y], da, db, inc:Set, kind}
  for (const s of solids) {
    const idOf = new Map();
    const idPos = [];
    const key = (v) => `${Math.round(v[0] / WELD)},${Math.round(v[1] / WELD)},${Math.round(v[2] / WELD)}`;
    const faces = []; // {ids, n}
    s.tris.forEach((tri) => {
      const n = cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]));
      const nl = Math.hypot(...n);
      if (!(nl > 1e-12)) return; // degenerate: no area, cannot bound or occlude
      const ids = tri.map((v) => {
        const k = key(v);
        if (!idOf.has(k)) { idOf.set(k, idPos.length); idPos.push(v); }
        return idOf.get(k);
      });
      if (new Set(ids).size < 3) return;
      faces.push({ ids, n: [n[0] / nl, n[1] / nl, n[2] / nl] });
      const g = occ.length;
      const p = tri.map(proj), d = tri.map(depth);
      occ.push({
        p, d, g,
        bb: [Math.min(p[0][0], p[1][0], p[2][0]), Math.min(p[0][1], p[1][1], p[2][1]),
          Math.max(p[0][0], p[1][0], p[2][0]), Math.max(p[0][1], p[1][1], p[2][1])],
      });
      faces[faces.length - 1].g = g;
    });
    const dots = faces.map((f) => dot(f.n, fwd));
    const edgeFaces = new Map(); // "a|b" -> [faceIdx]
    faces.forEach((f, fi) => {
      for (let e = 0; e < 3; e++) {
        const a = f.ids[e], b = f.ids[(e + 1) % 3];
        const k = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (!edgeFaces.has(k)) edgeFaces.set(k, []);
        edgeFaces.get(k).push(fi);
      }
    });
    for (const [k, list] of edgeFaces) {
      const [a, b] = k.split('|').map(Number);
      const pa = proj(idPos[a]), pb = proj(idPos[b]);
      if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) < 1e-9) continue;
      const cls = list.map((fi) => (dots[fi] > EDGE_ON ? 1 : dots[fi] < -EDGE_ON ? -1 : 0));
      let kind = null;
      if (list.length === 1) {
        if (cls[0] >= 0) kind = 'outline'; // boundary of a front/edge-on face
      } else {
        const hasF = cls.includes(1), hasB = cls.includes(-1), hasE = cls.includes(0);
        if ((hasF && hasB) || (hasF && hasE)) kind = 'outline';
        else if (hasF || hasE) {
          // coplanar tessellation seams suppressed; real creases kept
          let crease = false;
          for (let i = 0; i < list.length && !crease; i++) {
            for (let j = i + 1; j < list.length && !crease; j++) {
              const c = Math.min(1, Math.max(-1, dot(faces[list[i]].n, faces[list[j]].n)));
              if (Math.acos(c) >= FEATURE_DIHEDRAL) crease = true;
            }
          }
          // boundary-adjacent pairs need only one front face; interior
          // front/front pairs need the crease. edge-on/edge-on never draws.
          if (crease && (hasF || (hasE && list.length === 1))) kind = 'feature';
          else if (hasF && !hasB && !hasE && crease) kind = 'feature';
        }
      }
      if (!kind) continue;
      candidates.push({
        a: pa, b: pb, da: depth(idPos[a]), db: depth(idPos[b]),
        inc: new Set(list.map((fi) => faces[fi].g)), kind,
      });
    }
  }

  // 64x64 bbox grid over projected triangles.
  let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity;
  for (const t of occ) {
    gx0 = Math.min(gx0, t.bb[0]); gy0 = Math.min(gy0, t.bb[1]);
    gx1 = Math.max(gx1, t.bb[2]); gy1 = Math.max(gy1, t.bb[3]);
  }
  const N = 64;
  const gw = (gx1 - gx0 || 1) / N, gh = (gy1 - gy0 || 1) / N;
  const grid = Array.from({ length: N * N }, () => []);
  occ.forEach((t, i) => {
    const x0 = Math.max(0, Math.min(N - 1, Math.floor((t.bb[0] - gx0) / gw)));
    const x1 = Math.max(0, Math.min(N - 1, Math.floor((t.bb[2] - gx0) / gw)));
    const y0 = Math.max(0, Math.min(N - 1, Math.floor((t.bb[1] - gy0) / gh)));
    const y1 = Math.max(0, Math.min(N - 1, Math.floor((t.bb[3] - gy0) / gh)));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) grid[y * N + x].push(i);
  });
  const query = (ax, ay, bx, by) => {
    const x0 = Math.max(0, Math.min(N - 1, Math.floor((Math.min(ax, bx) - gx0) / gw)));
    const x1 = Math.max(0, Math.min(N - 1, Math.floor((Math.max(ax, bx) - gx0) / gw)));
    const y0 = Math.max(0, Math.min(N - 1, Math.floor((Math.min(ay, by) - gy0) / gh)));
    const y1 = Math.max(0, Math.min(N - 1, Math.floor((Math.max(ay, by) - gy0) / gh)));
    const out = new Set();
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      for (const i of grid[y * N + x]) out.add(i);
    }
    return out;
  };

  // Hidden-line removal per candidate.
  const segs = { outline: [], feature: [] };
  for (const c of candidates) {
    const d = [c.b[0] - c.a[0], c.b[1] - c.a[1]];
    const hidden = [];
    for (const i of query(c.a[0], c.a[1], c.b[0], c.b[1])) {
      if (c.inc.has(i)) continue;
      const t = occ[i];
      if (Math.max(c.a[0], c.b[0]) < t.bb[0] || Math.min(c.a[0], c.b[0]) > t.bb[2]
        || Math.max(c.a[1], c.b[1]) < t.bb[1] || Math.min(c.a[1], c.b[1]) > t.bb[3]) continue;
      const inside = clipToTriangle(c.a, d, t.p);
      if (!inside) continue;
      const [ta, tb] = inside;
      if (tb - ta < 1e-12) continue;
      const qa = [c.a[0] + d[0] * ta, c.a[1] + d[1] * ta];
      const qb = [c.a[0] + d[0] * tb, c.a[1] + d[1] * tb];
      const tda = baryDepths(qa, t.p, t.d), tdb = baryDepths(qb, t.p, t.d);
      if (tda === null || tdb === null) continue;
      const eda = c.da + (c.db - c.da) * ta, edb = c.da + (c.db - c.da) * tb;
      const dA = tda - eda, dB = tdb - edb;
      if (dA > tol && dB > tol) hidden.push([ta, tb]);
      else if (dA > tol) hidden.push([ta, ta + ((tol - dA) * (tb - ta)) / (dB - dA)]);
      else if (dB > tol) hidden.push([tb - ((tol - dB) * (tb - ta)) / (dA - dB), tb]);
    }
    let visible = [[0, 1]];
    for (const [h0, h1] of mergeIntervals(hidden)) {
      const next = [];
      for (const [v0, v1] of visible) {
        if (h1 <= v0 || h0 >= v1) { next.push([v0, v1]); continue; }
        if (h0 > v0) next.push([v0, h0]);
        if (h1 < v1) next.push([h1, v1]);
      }
      visible = next;
      if (!visible.length) break;
    }
    for (const [v0, v1] of visible) {
      const x0 = c.a[0] + d[0] * v0, y0 = c.a[1] + d[1] * v0;
      const x1 = c.a[0] + d[0] * v1, y1 = c.a[1] + d[1] * v1;
      if (Math.hypot(x1 - x0, y1 - y0) < 1e-9) continue;
      const cs = canonicalSeg(x0, y0, x1, y1);
      if (cs) segs[c.kind].push(cs);
    }
  }

  // Direction-independent dedupe, collinear union, outline wins.
  for (const k of ['outline', 'feature']) {
    segs[k] = [...new Set(segs[k].map((s) => s.join(',')))].map((s) => s.split(',').map(Number));
  }
  const outU = unionCollinear(segs.outline);
  const featU = unionCollinear(segs.feature);
  const outline = outU.out;
  const features = [];
  for (const [x0, y0, x1, y1] of featU.out) {
    const k = lineKey(x0, y0, x1, y1);
    const o = outU.merged.get(k);
    if (!o) { features.push([x0, y0, x1, y1]); continue; }
    let nx = x1 - x0, ny = y1 - y0;
    const l = Math.hypot(nx, ny);
    nx /= l; ny /= l;
    const s0 = nx * (x0 - o.x0) + ny * (y0 - o.y0);
    const s1 = nx * (x1 - o.x0) + ny * (y1 - o.y0);
    const [fa, fb] = [Math.min(s0, s1), Math.max(s0, s1)];
    // same-line check via perpendicular distance of both endpoints
    const perp = (x, y) => Math.abs(-o.ny * (x - o.x0) + o.nx * (y - o.y0));
    if (Math.min(perp(x0, y0), perp(x1, y1)) > 2 * SNAP) { features.push([x0, y0, x1, y1]); continue; }
    let rem = [[fa, fb]];
    for (const [oa, ob] of o.runs) {
      const next = [];
      for (const [ra, rb] of rem) {
        if (ob <= ra || oa >= rb) { next.push([ra, rb]); continue; }
        if (oa > ra) next.push([ra, oa]);
        if (ob < rb) next.push([ob, rb]);
      }
      rem = next;
      if (!rem.length) break;
    }
    for (const [ra, rb] of rem) {
      if (rb - ra < 1e-6) continue;
      // reconstruct along the feature's own endpoints for snap fidelity
      const t0 = (ra - s0) / (s1 - s0 || 1), t1 = (rb - s0) / (s1 - s0 || 1);
      const ax = x0 + (x1 - x0) * t0, ay = y0 + (y1 - y0) * t0;
      const bx = x0 + (x1 - x0) * t1, by = y0 + (y1 - y0) * t1;
      if (Math.hypot(bx - ax, by - ay) < 1e-9) continue;
      const cs = canonicalSeg(ax, ay, bx, by);
      if (cs) features.push(cs);
    }
  }
  const sortSegs = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];
  outline.sort(sortSegs);
  features.sort(sortSegs);
  return { outline, features };
}
// ---------------------------------------------------------------------------
// Technical sheet renderer: 4-view 1200x960 SVG from native mesh + description.
// Arc branch: 'outer' => arc lies at r >= center_r; 'inner' => r <= center_r.
// ---------------------------------------------------------------------------

const BP_INK = '#111827';
const BP_FEAT = '#4b5563';
const BP_DIM = '#1d4ed8';
const BP_CENTER = '#c2410c';
const BP_SWEEP = '#0284c7';
const BP_HATCH = '#94a3b8';
const BP_ACCENT = 'rgba(14,165,233,0.14)';
const BP_PANEL = '#cbd5e1';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function bpNum(v) {
  if (!Number.isFinite(v)) throw new Error('blueprint: nonfinite coordinate');
  return String(Math.round(v * 100) / 100);
}
function bpDim(v, digits = 3) {
  if (!Number.isFinite(v)) throw new Error('blueprint: nonfinite dimension');
  return String(Number(v.toFixed(digits)));
}

function familyDisplayName(family) {
  const s = family.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  return s.replace('Pcd', 'PCD').replace('T Slot', 'T-Slot').replace('V Groove', 'V-Groove');
}

function sampleArc(seg) {
  const { center_z_mm: cz, center_r_mm: cr, radius_mm: rad, z0_mm: z0, z1_mm: z1, branch } = seg;
  const sgn = branch === 'outer' ? 1 : -1;
  const rAt = (z) => cr + sgn * Math.sqrt(Math.max(0, rad * rad - (z - cz) * (z - cz)));
  const th0 = Math.atan2(z0 - cz, rAt(z0) - cr);
  const th1 = Math.atan2(z1 - cz, rAt(z1) - cr);
  let sweep = th1 - th0;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / ((2 * Math.PI) / 180)));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = th0 + (sweep * i) / n;
    pts.push([cr + rad * Math.cos(t), cz + rad * Math.sin(t)]);
  }
  return pts;
}

function sampleProfileHalf(cutting) {
  const pts = [];
  for (const seg of cutting.profile) {
    if (seg.kind === 'line') pts.push([seg.r0_mm, seg.z0_mm], [seg.r1_mm, seg.z1_mm]);
    else if (seg.kind === 'arc') pts.push(...sampleArc(seg));
    else throw new Error(`blueprint: unknown profile segment ${seg.kind}`);
  }
  return pts.filter(([r, z], i, a) => i === 0 || Math.abs(r - a[i - 1][0]) > 1e-9 || Math.abs(z - a[i - 1][1]) > 1e-9);
}

function segsBounds(segs) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x0, y0, x1, y1] of segs) {
    minX = Math.min(minX, x0, x1); minY = Math.min(minY, y0, y1);
    maxX = Math.max(maxX, x0, x1); maxY = Math.max(maxY, y0, y1);
  }
  if (!segs.length || ![minX, minY, maxX, maxY].every(Number.isFinite)) throw new Error('blueprint: empty view');
  return [minX, minY, maxX, maxY];
}

function fitBounds(minX, minY, maxX, maxY, rect) {
  const bw = maxX - minX, bh = maxY - minY;
  if (!(bw > 0 && bh > 0)) throw new Error('blueprint: empty view');
  const scale = Math.min(rect.w / bw, rect.h / bh);
  const ox = rect.x + (rect.w - bw * scale) / 2;
  const oy = rect.y + (rect.h - bh * scale) / 2;
  return { map: (x, y) => [ox + (x - minX) * scale, oy + (maxY - y) * scale], scale };
}

function segPath(segs, map) {
  const parts = [];
  for (const [x0, y0, x1, y1] of segs) {
    const [a, b] = map(x0, y0), [c, d] = map(x1, y1);
    parts.push(`M${bpNum(a)} ${bpNum(b)}L${bpNum(c)} ${bpNum(d)}`);
  }
  return parts.join('');
}

function txt(x, y, s, o = {}) {
  const { anchor = 'middle', size = 12, fill = BP_INK, weight = 400, halo = true } = o;
  const t = esc(s);
  const attrs = `x="${bpNum(x)}" y="${bpNum(y)}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}"`;
  if (!halo) return `<text ${attrs} fill="${fill}">${t}</text>`;
  return `<text ${attrs} fill="none" stroke="#ffffff" stroke-width="3">${t}</text><text ${attrs} fill="${fill}">${t}</text>`;
}

function vDim(x, yA, yB, label, exts = [], labelAt = 'top') {
  let s = '';
  for (const [ex, ey] of exts) s += `<line x1="${bpNum(ex)}" y1="${bpNum(ey)}" x2="${bpNum(x)}" y2="${bpNum(ey)}" stroke="${BP_DIM}" stroke-width="0.7"/>`;
  s += `<line x1="${bpNum(x)}" y1="${bpNum(yA)}" x2="${bpNum(x)}" y2="${bpNum(yB)}" stroke="${BP_DIM}" stroke-width="0.85" marker-start="url(#bp-arr)" marker-end="url(#bp-arr)"/>`;
  s += txt(x, labelAt === 'bottom' ? Math.max(yA, yB) + 12 : Math.min(yA, yB) - 6, label, { size: 12.5, fill: BP_DIM });
  return s;
}

function hDim(y, xA, xB, label, exts = []) {
  let s = '';
  for (const [ex, ey] of exts) s += `<line x1="${bpNum(ex)}" y1="${bpNum(ey)}" x2="${bpNum(ex)}" y2="${bpNum(y)}" stroke="${BP_DIM}" stroke-width="0.7"/>`;
  s += `<line x1="${bpNum(xA)}" y1="${bpNum(y)}" x2="${bpNum(xB)}" y2="${bpNum(y)}" stroke="${BP_DIM}" stroke-width="0.85" marker-start="url(#bp-arr)" marker-end="url(#bp-arr)"/>`;
  s += txt((xA + xB) / 2, y - 6, label, { size: 12.5, fill: BP_DIM });
  return s;
}

function panelFrame(p, title, sub = '') {
  let s = `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" fill="#ffffff" stroke="${BP_PANEL}" stroke-width="1"/>`;
  s += txt(p.x + 10, p.y + 18, title, { anchor: 'start', size: 13, weight: 700 });
  if (sub) s += txt(p.x + p.w - 10, p.y + 18, sub, { anchor: 'end', size: 11.5, fill: BP_FEAT, halo: false });
  return s;
}

function centerV(x, y1, y2) {
  return `<line x1="${bpNum(x)}" y1="${bpNum(y1)}" x2="${bpNum(x)}" y2="${bpNum(y2)}" stroke="${BP_CENTER}" stroke-width="1" stroke-dasharray="16,5,4,5"/>`;
}
function centerH(y, x1, x2) {
  return `<line x1="${bpNum(x1)}" y1="${bpNum(y)}" x2="${bpNum(x2)}" y2="${bpNum(y)}" stroke="${BP_CENTER}" stroke-width="1" stroke-dasharray="16,5,4,5"/>`;
}

function bandOf(collision, role) {
  return (collision || []).find((b) => b.role === role);
}

function sweepRects(cutting) {
  // Nominal cutting envelope as dashed rects/ticks in model (x=r, y=z) coords.
  const out = [];
  if (cutting.kind === 'radial_bands') {
    for (const b of cutting.bands) {
      const [z0, z1] = b.z_range_mm;
      if (z1 > z0) out.push({ kind: 'rect', x0: -b.outer_radius_mm, x1: b.outer_radius_mm, z0, z1 });
      else out.push({ kind: 'tick', x0: -b.outer_radius_mm, x1: b.outer_radius_mm, z0 });
    }
    // Bands may stop below the head top (e.g. bit lips); cover the rest of
    // the cutting z-range at the widest band radius so the envelope is closed.
    const bandTop = Math.max(...cutting.bands.map((b) => b.z_range_mm[1]));
    const bandR = Math.max(...cutting.bands.map((b) => b.outer_radius_mm));
    if (cutting.z_range_mm[1] > bandTop + 0.01) out.push({ kind: 'rect', x0: -bandR, x1: bandR, z0: bandTop, z1: cutting.z_range_mm[1] });
    for (const seg of cutting.center_profile || []) {
      out.push({ kind: 'tri', r0: 0, r1: seg.r1_mm, z0: seg.z0_mm, z1: seg.z1_mm });
    }
  } else if (cutting.kind === 'revolved_profile') {
    const [z0, z1] = cutting.z_range_mm;
    let rMax = 0;
    for (const seg of cutting.profile) {
      if (seg.kind === 'line') rMax = Math.max(rMax, seg.r0_mm, seg.r1_mm);
      else rMax = Math.max(rMax, seg.center_r_mm + (seg.branch === 'outer' ? seg.radius_mm : 0));
    }
    if (z1 > z0) out.push({ kind: 'rect', x0: -rMax, x1: rMax, z0, z1 });
    else out.push({ kind: 'tick', x0: -rMax, x1: rMax, z0 });
  }
  return out;
}

function renderSide(def, desc, solids, stats) {
  const P = { x: 24, y: 108, w: 566, h: 420 };
  const saw = def.family === 'grooving_saw_blade';
  const draw = saw
    ? { x: P.x + 8, y: P.y + 26, w: P.w - 16, h: 200 }
    : { x: P.x + 8, y: P.y + 26, w: P.w - 8 - 200, h: P.h - 26 - 22 };
  const proj = projectVisibleEdges(solids, [0, -1, 0], [0, 0, 1]);
  const [minX, minY, maxX, maxY] = segsBounds([...proj.outline, ...proj.features]);
  const { map } = fitBounds(minX, minY, maxX, maxY, draw);
  stats.edges.side = { outline: proj.outline.length, features: proj.features.length };
  let s = `<g id="side-elevation">` + panelFrame(P, saw ? 'SIDE ELEVATION (EDGE-ON)' : 'SIDE ELEVATION');
  const eng = desc.engineering;
  if (saw) {
    const R = eng.cutting_diameter_mm / 2, kerf = eng.kerf_mm, plate = eng.plate_thickness_mm;
    s += segPath(proj.outline, map).length ? `<path d="${segPath(proj.outline, map)}" fill="none" stroke="${BP_INK}" stroke-width="1.75" stroke-linejoin="round"/>` : '';
    s += segPath(proj.features, map).length ? `<path d="${segPath(proj.features, map)}" fill="none" stroke="${BP_FEAT}" stroke-width="0.8"/>` : '';
    const [, zc] = map(0, 0);
    s += centerH(zc, draw.x, draw.x + draw.w);
    const [dx0] = map(-R, 0), [dx1] = map(R, 0);
    const dy = draw.y + draw.h + 26;
    s += hDim(dy, dx0, dx1, `Ø${bpDim(eng.cutting_diameter_mm)}`, [[dx0, zc], [dx1, zc]]);
    // magnified thickness detail (vertical only)
    const k = 8, bw = 130, bx = draw.x + 20, by = dy + 30;
    const z2y = (z) => by + 45 - z * k;
    s += txt(bx, by - 8, 'THICKNESS ×8 (VERTICAL)', { anchor: 'start', size: 11, fill: BP_FEAT, halo: false });
    s += `<rect x="${bpNum(bx)}" y="${bpNum(z2y(kerf / 2))}" width="${bw}" height="${bpNum(kerf * k)}" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="5,3"/>`;
    s += `<rect x="${bpNum(bx)}" y="${bpNum(z2y(plate / 2))}" width="${bw}" height="${bpNum(plate * k)}" fill="${BP_ACCENT}" stroke="${BP_INK}" stroke-width="1.25"/>`;
    s += centerH(z2y(0), bx - 8, bx + bw + 8);
    s += vDim(bx + bw + 14, z2y(plate / 2), z2y(-plate / 2), `PLATE ${bpDim(plate)}`, []);
    s += vDim(bx + bw + 104, z2y(kerf / 2), z2y(-kerf / 2), `KERF ${bpDim(kerf)}`, []);
    s += `</g>`;
    return { svg: s, scale: 0 };
  }
  for (const sw of sweepRects(desc.envelopes.cutting)) {
    if (sw.kind === 'rect') {
      const [ax, ay] = map(sw.x0, sw.z1), [bx, by] = map(sw.x1, sw.z0);
      s += `<rect x="${bpNum(ax)}" y="${bpNum(ay)}" width="${bpNum(bx - ax)}" height="${bpNum(by - ay)}" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="6,4"/>`;
    } else if (sw.kind === 'tick') {
      const [ax, ay] = map(sw.x0, sw.z0), [bx] = map(sw.x1, sw.z0);
      s += `<line x1="${bpNum(ax)}" y1="${bpNum(ay)}" x2="${bpNum(bx)}" y2="${bpNum(ay)}" stroke="${BP_SWEEP}" stroke-width="2"/>`;
    } else {
      const [ax, ay] = map(-sw.r1, sw.z1), [bx, by] = map(0, sw.z0), [cx, cy] = map(sw.r1, sw.z1);
      s += `<path d="M${bpNum(ax)} ${bpNum(ay)}L${bpNum(bx)} ${bpNum(by)}L${bpNum(cx)} ${bpNum(cy)}Z" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="6,4"/>`;
    }
  }
  if (proj.outline.length) s += `<path d="${segPath(proj.outline, map)}" fill="none" stroke="${BP_INK}" stroke-width="1.75" stroke-linejoin="round"/>`;
  if (proj.features.length) s += `<path d="${segPath(proj.features, map)}" fill="none" stroke="${BP_FEAT}" stroke-width="0.8"/>`;
  const [cx] = map(0, 0);
  s += centerV(cx, draw.y, draw.y + draw.h);
  const R = eng.cutting_diameter_mm / 2, S = eng.shank_diameter_mm / 2;
  const [z0, z1] = desc.envelopes.cutting.z_range_mm;
  const shank = bandOf(desc.envelopes.collision, 'shank');
  const neck = bandOf(desc.envelopes.collision, 'neck');
  const edgeR = map(maxX, 0)[0];
  const x1 = draw.x + draw.w + 16, x2 = x1 + 46, x3 = x2 + 46, x4 = x3 + 46;
  const yOf = (z) => map(0, z)[1];
  const bands = desc.envelopes.cutting.kind === 'radial_bands' ? [...desc.envelopes.cutting.bands].sort((a, b) => a.z_range_mm[0] - b.z_range_mm[0]) : [];
  const gapped = bands.some((b, i) => i > 0 && b.z_range_mm[0] - bands[i - 1].z_range_mm[1] > 0.01);
  s += vDim(x1, yOf(eng.overall_length_mm), yOf(0), bpDim(eng.overall_length_mm), [[edgeR, yOf(eng.overall_length_mm)], [edgeR, yOf(0)]]);
  s += vDim(x2, yOf(shank.z_range_mm[1]), yOf(shank.z_range_mm[0]), bpDim(eng.shank_length_mm), [[edgeR, yOf(shank.z_range_mm[1])], [edgeR, yOf(shank.z_range_mm[0])]]);
  if (z1 > z0 && !gapped) s += vDim(x3, yOf(z1), yOf(z0), bpDim(z1 - z0), [[edgeR, yOf(z1)], [edgeR, yOf(z0)]]);
  else if (z1 <= z0) {
    const [tx0, ty0] = map(-R, z0), [tx1] = map(R, z0);
    s += `<line x1="${bpNum(tx0)}" y1="${bpNum(ty0)}" x2="${bpNum(tx1)}" y2="${bpNum(ty0)}" stroke="${BP_INK}" stroke-width="2.5"/>`;
    s += txt(tx1 + 6, ty0 + 4, 'active z=0', { anchor: 'start', size: 12, fill: BP_DIM });
  }
  if (neck) {
    const zn0 = neck.z_range_mm[0], zn1 = neck.z_range_mm[1];
    s += vDim(x4, yOf(zn1), yOf(zn0), bpDim(eng.neck_length_mm), [[edgeR, yOf(zn1)], [edgeR, yOf(zn0)]]);
    const zm = (zn0 + zn1) / 2, [nx0, ny] = map(-eng.neck_diameter_mm / 2, zm), [nx1] = map(eng.neck_diameter_mm / 2, zm);
    s += hDim(ny, nx0, nx1, `Ø${bpDim(eng.neck_diameter_mm)}`, []);
  }
  {
    const zm = eng.shank_length_mm / 2 + (eng.overall_length_mm - eng.shank_length_mm);
    const [sx0, sy] = map(-S, zm), [sx1] = map(S, zm);
    s += hDim(sy, sx0, sx1, `Ø${bpDim(eng.shank_diameter_mm)}`, []);
  }
  if (z1 > z0) {
    const zd = z0 - (maxY - minY) * 0.04;
    const [qx0, qy] = map(-R, zd), [qx1] = map(R, zd);
    // Anchor extension lines where the outline actually reaches ±R, not at z0
    // (tapered/ball profiles have r < R at the tip datum).
    let zAnchor = z0, bestAx = -1;
    for (const [x0, y0, x1, y1] of proj.outline) {
      if (Math.abs(x0) > bestAx) { bestAx = Math.abs(x0); zAnchor = y0; }
      if (Math.abs(x1) > bestAx) { bestAx = Math.abs(x1); zAnchor = y1; }
    }
    const [ex0, ey0] = map(-R, zAnchor), [ex1, ey1] = map(R, zAnchor);
    s += hDim(qy, qx0, qx1, `Ø${bpDim(eng.cutting_diameter_mm)}`, [[ex0, ey0], [ex1, ey1]]);
  }
  s += `</g>`;
  const bw = maxX - minX, bh = maxY - minY;
  return { svg: s, scale: Math.min(draw.w / bw, draw.h / bh) };
}

function cellLabel(cx, y, line1, line2) {
  return txt(cx, y, line1, { size: 10.5, weight: 600 }) + txt(cx, y + 12, line2, { size: 10.5, fill: BP_FEAT, halo: false });
}

// Cutting head only: triangles clipped at the cutting z-range top, so the
// shank cannot appear around an enlarged detail's edge and the cut boundary
// is closed (no straddling triangles kept/dropped whole).
function clipTriZ(tri, zMax) {
  const out = [];
  for (let i = 0; i < 3; i++) {
    const a = tri[i], b = tri[(i + 1) % 3];
    const ain = a[2] <= zMax, bin = b[2] <= zMax;
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (zMax - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, zMax]);
    }
  }
  return out;
}
export function headSolids(solids, zTop) {
  // Clip 0.05 below the top: shanks overlap the blank top by ~0.02, and that
  // sliver ring must not appear in the isolated-head detail.
  const zClip = zTop - 0.05;
  return solids
    .map((s) => {
      const tris = [];
      for (const tri of s.tris) {
        const poly = clipTriZ(tri, zClip);
        for (let i = 1; i + 1 < poly.length; i++) tris.push([poly[0], poly[i], poly[i + 1]]);
      }
      return { name: s.name, tris };
    })
    .filter((s) => s.tris.length);
}

// Most informative Z for the physical radial section: mid of the tallest
// non-flute band, else a family feature height derived from the description.
export function radialSectionZ(def, desc) {
  const eng = desc.engineering, cut = desc.envelopes.cutting;
  if (cut.kind === 'radial_bands') {
    const bands = cut.bands.filter((b) => b.role !== 'axial_flutes' && b.z_range_mm[1] > b.z_range_mm[0]);
    if (bands.length) {
      const b = bands.reduce((a, c) => (c.z_range_mm[1] - c.z_range_mm[0] > a.z_range_mm[1] - a.z_range_mm[0] ? c : a));
      const [bz0, bz1] = b.z_range_mm;
      const span = cut.z_range_mm[1] - cut.z_range_mm[0];
      // Tip-only bands (drill teeth, bit lips) section uninformatively; use mid-body.
      if (span > 0 && bz1 - bz0 < 0.15 * span) return Number(((cut.z_range_mm[0] + cut.z_range_mm[1]) / 2).toFixed(3));
      return Number(((bz0 + bz1) / 2 + 0.05).toFixed(3));
    }
  }
  const landMid = eng.tip_length_mm + (eng.cutting_length_mm - eng.tip_length_mm) / 2;
  let v;
  switch (def.family) {
    case 'through_hole_drill':
    case 'countersink_cutter':
    case 'v_groove_cutter':
    case 'chamfer_cutter': v = landMid; break;
    case 'ball_nose_cutter': v = eng.corner_radius_mm * 0.5; break;
    case 'dovetail_cutter': v = eng.flare_height_mm + (eng.cutting_length_mm - eng.flare_height_mm) / 2; break;
    case 'roundover_cutter': v = eng.profile_radius_mm + (eng.cutting_length_mm - eng.profile_radius_mm) / 2; break;
    case 't_slot_cutter': v = eng.cutting_head_height_mm * 0.5; break;
    case 'finger_pull_cutter': v = eng.profile_radius_mm * 0.5; break;
    case 'grooving_saw_blade': v = 0; break;
    case 'surfacing_cutter': v = eng.insert_thickness_mm * 0.5; break;
    default: v = eng.cutting_length_mm * 0.5;
  }
  return Number(v.toFixed(3));
}

function renderEnd(def, desc, solids, stats) {
  const P = { x: 610, y: 108, w: 566, h: 420 };
  const saw = def.family === 'grooving_saw_blade';
  const eng = desc.engineering;
  const R = eng.cutting_diameter_mm / 2;
  const enlarge = !saw && eng.cutting_diameter_mm < 0.75 * eng.shank_diameter_mm;
  const left = { x: 634, y: 134, w: 250, h: 370 };
  const right = { x: 892, y: 134, w: 260, h: 370 };
  const headCell = enlarge ? { ...right, h: 180 } : null;
  const secCell = enlarge ? { x: right.x, y: 318, w: right.w, h: 186 } : right;
  const proj = projectVisibleEdges(solids, [0, 0, -1], [0, -1, 0]);
  stats.edges.cuttingEnd = { outline: proj.outline.length, features: proj.features.length };
  let s = `<g id="cutting-end">` + panelFrame(P, 'CUTTING-END PROJECTION', 'VISIBLE SURFACES · HLR');

  let fullScale = 0;
  {
    const draw = { x: left.x + 6, y: left.y + 6, w: left.w - 12, h: left.h - 34 };
    const [minX, minY, maxX, maxY] = segsBounds([...proj.outline, ...proj.features]);
    const px = (maxX - minX) * 0.05, py = (maxY - minY) * 0.05;
    const fit = fitBounds(minX - px, minY - py, maxX + px, maxY + py, draw);
    const map = fit.map;
    fullScale = fit.scale;
    if (proj.outline.length) s += `<path d="${segPath(proj.outline, map)}" fill="none" stroke="${BP_INK}" stroke-width="1.75" stroke-linejoin="round"/>`;
    if (proj.features.length) s += `<path d="${segPath(proj.features, map)}" fill="none" stroke="${BP_FEAT}" stroke-width="0.8"/>`;
    const [ccx, ccy] = map(0, 0);
    s += centerV(ccx, draw.y, draw.y + draw.h) + centerH(ccy, draw.x, draw.x + draw.w);
    const rr = Math.abs(map(R, 0)[0] - ccx);
    const collR = Math.max(...desc.envelopes.collision.map((b) => b.radius_mm));
    const separate = collR > R + 0.05;
    s += `<circle cx="${bpNum(ccx)}" cy="${bpNum(ccy)}" r="${bpNum(rr)}" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="6,4"/>`;
    if (separate) {
      const crr = Math.abs(map(collR, 0)[0] - ccx);
      s += `<circle cx="${bpNum(ccx)}" cy="${bpNum(ccy)}" r="${bpNum(crr)}" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="6,4"/>`;
      s += txt(ccx, ccy + crr + 14, `COLLISION ENVELOPE Ø${bpDim(collR * 2)}`, { size: 11, fill: BP_DIM });
    }
    s += txt(ccx, ccy - rr - 8, separate ? `CUTTING ENVELOPE Ø${bpDim(eng.cutting_diameter_mm)}` : `CUTTING / COLLISION ENVELOPE Ø${bpDim(eng.cutting_diameter_mm)}`, { size: 11, fill: BP_DIM });
    if (saw) {
      const boreR = eng.bore_diameter_mm / 2;
      const [bx] = map(boreR, 0);
      s += `<circle cx="${bpNum(ccx)}" cy="${bpNum(ccy)}" r="${bpNum(Math.abs(bx - ccx))}" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="6,4"/>`;
      s += txt(ccx, ccy + Math.abs(bx - ccx) + 16, `Ø${bpDim(eng.bore_diameter_mm)} bore`, { size: 12, fill: BP_DIM });
      const dirSgn = eng.rotation_viewed_from_shank_end === 'clockwise' ? 1 : -1;
      const ax = ccx + rr + 26, ay = ccy;
      s += `<line x1="${bpNum(ax)}" y1="${bpNum(ay + dirSgn * 14)}" x2="${bpNum(ax)}" y2="${bpNum(ay - dirSgn * 14)}" stroke="${BP_INK}" stroke-width="1.5" marker-end="url(#bp-arr)"/>`;
      s += txt(ax, ay + dirSgn * 14 + (dirSgn > 0 ? 14 : -8), eng.rotation_viewed_from_shank_end === 'clockwise' ? 'CW' : 'CCW', { size: 12, weight: 700 });
      s += txt(ax, ay + dirSgn * 14 + (dirSgn > 0 ? 28 : -22), 'from shank', { size: 10.5, fill: BP_FEAT, halo: false });
    }
    s += cellLabel(left.x + left.w / 2, left.y + left.h - 16, 'END PROJECTION', 'visible surfaces');
  }

  if (headCell) {
    const draw = { x: headCell.x + 8, y: headCell.y + 6, w: headCell.w - 16, h: headCell.h - 34 };
    const headS = headSolids(solids, desc.envelopes.cutting.z_range_mm[1]);
    if (!headS.length) throw new Error('blueprint: empty cutting head detail');
    const hp = projectVisibleEdges(headS, [0, 0, -1], [0, -1, 0]);
    const [minX, minY, maxX, maxY] = segsBounds([...hp.outline, ...hp.features]);
    const px = (maxX - minX) * 0.08, py = (maxY - minY) * 0.08;
    const { map, scale } = fitBounds(minX - px, minY - py, maxX + px, maxY + py, draw);
    const maxR = Math.max(...headS.flatMap((p) => p.tris.flat()).map(([x, y]) => Math.hypot(x, y)));
    s += `<g id="cutting-head-detail" data-max-r="${bpNum(maxR)}">`;
    s += `<clipPath id="cutend-clip"><rect x="${draw.x}" y="${draw.y}" width="${draw.w}" height="${draw.h}"/></clipPath>`;
    s += `<rect x="${draw.x}" y="${draw.y}" width="${draw.w}" height="${draw.h}" fill="none" stroke="${BP_DIM}" stroke-width="1" stroke-dasharray="7,4"/>`;
    s += `<g clip-path="url(#cutend-clip)">`;
    if (hp.outline.length) s += `<path d="${segPath(hp.outline, map)}" fill="none" stroke="${BP_INK}" stroke-width="1.75" stroke-linejoin="round"/>`;
    if (hp.features.length) s += `<path d="${segPath(hp.features, map)}" fill="none" stroke="${BP_FEAT}" stroke-width="0.8"/>`;
    s += `</g>`;
    const [ccx, ccy] = map(0, 0);
    const hrr = Math.abs(map(R, 0)[0] - ccx);
    s += `<circle cx="${bpNum(ccx)}" cy="${bpNum(ccy)}" r="${bpNum(hrr)}" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="6,4"/>`;
    s += centerV(ccx, draw.y, draw.y + draw.h) + centerH(ccy, draw.x, draw.x + draw.w);
    s += `</g>`;
    s += cellLabel(headCell.x + headCell.w / 2, headCell.y + headCell.h - 16, `ISOLATED HEAD ×${(scale / fullScale).toFixed(1)}`, 'shank excluded');
  }

  {
    const draw = { x: secCell.x + 8, y: secCell.y + 6, w: secCell.w - 16, h: secCell.h - 34 };
    const zS = radialSectionZ(def, desc);
    const loops = sliceSection(solids.flatMap((p) => p.tris), zS);
    if (!loops.length) throw new Error(`blueprint: empty radial section at z=${zS}`);
    const xs = loops.flat().map(([x]) => x), ys = loops.flat().map(([, y]) => y);
    const minX = Math.min(...xs), minY = Math.min(...ys), maxX = Math.max(...xs), maxY = Math.max(...ys);
    const mx = (maxX - minX) * 0.1 || 1, my = (maxY - minY) * 0.1 || 1;
    const { map } = fitBounds(minX - mx, minY - my, maxX + mx, maxY + my, draw);
    const d = loops.map((l) => `M${l.map(([x, y]) => map(x, y).map(bpNum).join(' ')).join('L')}Z`).join('');
    s += `<path d="${d}" fill="url(#bp-hatch)" fill-rule="evenodd" stroke="${BP_INK}" stroke-width="1.25" stroke-linejoin="round"/>`;
    const [ccx, ccy] = map(0, 0);
    const secR = Math.max(...loops.flat().map(([x, y]) => Math.hypot(x, y)));
    const srr = Math.abs(map(secR, 0)[0] - ccx);
    s += `<circle cx="${bpNum(ccx)}" cy="${bpNum(ccy)}" r="${bpNum(srr)}" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="6,4"/>`;
    s += centerV(ccx, draw.y, draw.y + draw.h) + centerH(ccy, draw.x, draw.x + draw.w);
    s += cellLabel(secCell.x + secCell.w / 2, secCell.y + secCell.h - 16, 'RADIAL SECTION', `Z = ${bpDim(zS)} mm · section Ø${bpDim(secR * 2)}`);
  }

  s += `</g>`;
  return { svg: s };
}

function renderIso(def, desc, solids, stats) {
  void def; void desc;
  const P = { x: 24, y: 542, w: 566, h: 296 };
  const cells = [
    { rect: { x: 34, y: 568, w: 265, h: 260 }, dir: [1, -1, 0.8], sub: 'shank side' },
    { rect: { x: 315, y: 568, w: 265, h: 260 }, dir: [1, -1, -0.55], sub: 'cutting end' },
  ];
  let s = `<g id="isometric">` + panelFrame(P, 'ISOMETRIC');
  for (const [i, cell] of cells.entries()) {
    const draw = { x: cell.rect.x + 8, y: cell.rect.y + 6, w: cell.rect.w - 16, h: cell.rect.h - 34 };
    const proj = projectVisibleEdges(solids, cell.dir, [0, 0, 1]);
    const [minX, minY, maxX, maxY] = segsBounds([...proj.outline, ...proj.features]);
    const px = (maxX - minX) * 0.08, py = (maxY - minY) * 0.08;
    const { map } = fitBounds(minX - px, minY - py, maxX + px, maxY + py, draw);
    if (proj.outline.length) s += `<path d="${segPath(proj.outline, map)}" fill="none" stroke="${BP_INK}" stroke-width="1.75" stroke-linejoin="round"/>`;
    if (proj.features.length) s += `<path d="${segPath(proj.features, map)}" fill="none" stroke="${BP_FEAT}" stroke-width="0.8"/>`;
    if (i === 0) stats.edges.iso = { outline: proj.outline.length, features: proj.features.length };
    s += txt(cell.rect.x + cell.rect.w / 2, cell.rect.y + cell.rect.h - 14, 'ISOMETRIC', { size: 10.5, weight: 600 });
    s += txt(cell.rect.x + cell.rect.w / 2, cell.rect.y + cell.rect.h - 2, cell.sub, { size: 10.5, fill: BP_FEAT, halo: false });
  }
  s += `</g>`;
  return { svg: s };
}

const BP_ROLE_SHORT = { scoring_spur: 'score', bottom_lips: 'lips', axial_flutes: 'flutes', insert_row: 'row', bottom_face: 'face' };

function symmetricSection(halfPts, map) {
  const right = halfPts.map(([r, z]) => map(r, z));
  const left = [...halfPts].reverse().map(([r, z]) => map(-r, z));
  const d = 'M' + [...right, ...left].map(([x, y]) => `${bpNum(x)} ${bpNum(y)}`).join('L') + 'Z';
  return `<path d="${d}" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1.25" stroke-linejoin="round"/>`;
}

function renderProfileDrawing(def, desc, rect) {
  const fam = def.family, eng = desc.engineering, cut = desc.envelopes.cutting;
  const sub = { x: rect.x + 10, y: rect.y + 20, w: rect.w - 20, h: rect.h - 34 };
  let s = '';
  let subtitle = '';
  const fitR = (rMax, z0, z1, padR = 0) => fitBounds(-rMax - padR, z0, rMax + padR, z1, sub);
  if (cut.kind === 'revolved_profile' && ['compression_spiral', 'upcut_spiral', 'downcut_spiral', 'straight_cutter'].includes(fam)) {
    const R = eng.cutting_diameter_mm / 2, [z0, z1] = cut.z_range_mm;
    const { map } = fitR(R * 1.15, z0 - (z1 - z0) * 0.06, z1 + (z1 - z0) * 0.06);
    const [ax, ay] = map(-R, z1), [bx, by] = map(R, z0);
    s += `<rect x="${bpNum(ax)}" y="${bpNum(ay)}" width="${bpNum(bx - ax)}" height="${bpNum(by - ay)}" fill="${BP_ACCENT}" stroke="${BP_INK}" stroke-width="1.25"/>`;
    const [ccx] = map(0, 0);
    s += centerV(ccx, ay, by);
    if (fam === 'compression_spiral') {
      const lu = eng.upcut_length_mm;
      const [lx0, ly] = map(-R, lu), [lx1] = map(R, lu);
      s += `<line x1="${bpNum(lx0)}" y1="${bpNum(ly)}" x2="${bpNum(lx1)}" y2="${bpNum(ly)}" stroke="${BP_DIM}" stroke-width="1" stroke-dasharray="6,3"/>`;
      s += txt(lx1 + 4, ly + 4, `Lu ${bpDim(lu)}`, { anchor: 'start', size: 12, fill: BP_DIM });
      s += txt(ccx, map(0, lu / 2)[1], 'UPCUT', { size: 10.5, fill: BP_FEAT, halo: false });
      s += txt(ccx, map(0, (lu + z1) / 2)[1], 'DOWNCUT', { size: 10.5, fill: BP_FEAT, halo: false });
      subtitle = 'Z3 · opposing shear';
    } else if (fam === 'upcut_spiral' || fam === 'downcut_spiral') {
      const rh = eng.helix_handedness === 'right';
      subtitle = `${rh ? 'RH' : 'LH'} ${bpDim(eng.helix_angle_deg, 1)}° · chips ${fam === 'upcut_spiral' ? 'up' : 'down'}`;
      for (const f of [0.3, 0.5, 0.7]) {
        const z = z0 + (z1 - z0) * f, w = R * 0.9;
        const [sx0, sy0] = map(rh ? -w : w, z - (z1 - z0) * 0.06), [sx1, sy1] = map(rh ? w : -w, z + (z1 - z0) * 0.06);
        s += `<line x1="${bpNum(sx0)}" y1="${bpNum(sy0)}" x2="${bpNum(sx1)}" y2="${bpNum(sy1)}" stroke="${BP_FEAT}" stroke-width="1"/>`;
      }
    }
  } else if (cut.kind === 'revolved_profile' && ['ball_nose_cutter', 'v_groove_cutter', 'countersink_cutter', 'through_hole_drill', 'dovetail_cutter'].includes(fam)) {
    const half = sampleProfileHalf(cut);
    const rMax = Math.max(...half.map(([r]) => r));
    const zs = half.map(([, z]) => z);
    const { map } = fitR(rMax * 1.12, Math.min(...zs) - 1, Math.max(...zs) + 1);
    s += symmetricSection(half, map);
    const [ccx] = map(0, 0);
    const [, topY] = map(0, Math.max(...zs));
    const [, botY] = map(0, Math.min(...zs));
    s += centerV(ccx, topY, botY);
    if (fam === 'ball_nose_cutter') s += txt(ccx, botY - 8, `R${bpDim(eng.corner_radius_mm)}`, { size: 12, weight: 700, fill: BP_DIM });
    if (fam === 'v_groove_cutter' || fam === 'countersink_cutter' || fam === 'through_hole_drill') {
      s += txt(ccx, botY - 8, `${bpDim(eng.tip_angle_deg, 1)}°`, { size: 12, weight: 700, fill: BP_DIM });
      s += txt(ccx, botY + 16, eng.tip_diameter_mm === 0 ? 'sharp tip (Ø0)' : `tip Ø${bpDim(eng.tip_diameter_mm)}`, { size: 11, fill: BP_FEAT, halo: false });
    }
    if (fam === 'dovetail_cutter') {
      const zm = (Math.min(...zs) + Math.max(...zs)) / 2;
      s += txt(map(0, zm)[0], map(0, zm)[1] + 4, `${bpDim(eng.angle_to_axis_deg, 1)}° to axis`, { size: 12, fill: BP_DIM });
    }
  } else if (fam === 'chamfer_cutter' || fam === 'roundover_cutter') {
    const prof = sampleProfileHalf(cut);
    const rMax = Math.max(...prof.map(([r]) => r));
    const zMax = Math.max(...prof.map(([, z]) => z));
    const W = rMax + 10, H = zMax + 8;
    const { map } = fitBounds(-1, -4, W + 1, H, sub);
    const edge = prof.map(([r, z]) => map(W - rMax + r, z));
    const [x0, yBot] = map(0, -4), [, yTop] = map(0, H);
    const [ex] = map(W, 0);
    const [, yP1] = map(0, zMax), [, yP0] = map(0, 0);
    let d = `M${bpNum(x0)} ${bpNum(yBot)}L${bpNum(x0)} ${bpNum(yTop)}L${bpNum(ex)} ${bpNum(yTop)}L${bpNum(ex)} ${bpNum(yP1)}`;
    for (let i = edge.length - 1; i >= 0; i--) d += `L${bpNum(edge[i][0])} ${bpNum(edge[i][1])}`;
    d += `L${bpNum(ex)} ${bpNum(yP0)}L${bpNum(ex)} ${bpNum(yBot)}Z`;
    s += `<path d="${d}" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1.25" stroke-linejoin="round"/>`;
    if (fam === 'chamfer_cutter') s += txt(map(W - 3, zMax / 2)[0], map(0, zMax / 2)[1], `${bpDim(eng.tip_angle_deg, 0)}° incl · ${bpDim(eng.tip_angle_deg / 2, 0)}°/axis`, { size: 11.5, fill: BP_DIM });
    else s += txt(map(W - 3, zMax / 2)[0], map(0, zMax / 2)[1], `R${bpDim(eng.profile_radius_mm)}`, { size: 12, weight: 700, fill: BP_DIM });
    subtitle = 'WORKPIECE (SCHEMATIC)';
  } else if (fam === 't_slot_cutter') {
    const R = eng.cutting_diameter_mm / 2, nR = eng.neck_diameter_mm / 2, Hh = eng.cutting_head_height_mm;
    const nLen = eng.neck_length_mm ?? 8;
    const { map } = fitBounds(-R - 4, -2, R + 4, Hh + nLen, sub);
    const P = (r, z) => map(r, z);
    const o = [[-R - 4, -2], [-R - 4, Hh + nLen], [R + 4, Hh + nLen], [R + 4, -2]];
    const v = [[-R, 0], [-R, Hh], [-nR, Hh], [-nR, Hh + nLen], [nR, Hh + nLen], [nR, Hh], [R, Hh], [R, 0]];
    const pathOf = (pts) => 'M' + pts.map(([r, z]) => { const [x, y] = P(r, z); return `${bpNum(x)} ${bpNum(y)}`; }).join('L') + 'Z';
    s += `<path d="${pathOf(o)}" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1.25"/>`;
    s += `<path d="${pathOf(v)}" fill="#ffffff" stroke="${BP_INK}" stroke-width="1.25" stroke-linejoin="round"/>`;
    const [ccx] = map(0, 0);
    s += centerV(ccx, map(0, -2)[1], map(0, Hh + nLen)[1]);
    const [hx0, hy] = map(-R, Hh / 2), [hx1] = map(R, Hh / 2);
    s += hDim(hy, hx0, hx1, bpDim(eng.cutting_diameter_mm), []);
    const [sx0, sy] = map(-nR, Hh + nLen / 2), [sx1] = map(nR, Hh + nLen / 2);
    s += hDim(sy, sx0, sx1, `slot ≥Ø${bpDim(eng.neck_diameter_mm)}`, []);
    subtitle = 'MACHINED SLOT';
  } else if (fam === 'finger_pull_cutter') {
    const prof = sampleProfileHalf(cut);
    const rMax = Math.max(...prof.map(([r]) => r));
    const zMax = Math.max(...prof.map(([, z]) => z));
    const W = rMax + 12;
    const { map } = fitBounds(-1, -3, W + 1, zMax + 3, sub);
    const edge = prof.map(([r, z]) => map(W - r, z));
    const [x0, yBot] = map(0, -3), [, yTop] = map(0, zMax + 3);
    const [ex] = map(W, 0);
    const [, yP1] = map(0, zMax), [, yP0] = map(0, 0);
    let d = `M${bpNum(x0)} ${bpNum(yBot)}L${bpNum(x0)} ${bpNum(yTop)}L${bpNum(ex)} ${bpNum(yTop)}L${bpNum(ex)} ${bpNum(yP1)}`;
    for (let i = edge.length - 1; i >= 0; i--) d += `L${bpNum(edge[i][0])} ${bpNum(edge[i][1])}`;
    d += `L${bpNum(ex)} ${bpNum(yP0)}L${bpNum(ex)} ${bpNum(yBot)}Z`;
    s += `<path d="${d}" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1.25" stroke-linejoin="round"/>`;
    const arcs = cut.profile.filter((p) => p.kind === 'arc');
    s += txt(map(W - 2, 0)[0] - 4, map(0, zMax + 1)[1], `R1 ${bpDim(arcs[0].radius_mm)} · R2 ${bpDim(arcs[1].radius_mm)}`, { anchor: 'end', size: 11.5, fill: BP_DIM });
    subtitle = 'DOOR EDGE (SCHEMATIC)';
  } else if (cut.kind === 'radial_bands' && (fam === 'blind_hole_drill' || fam === 'hinge_boring_bit' || fam === 'cylinder_boring_bit')) {
    const lipZ = cut.bands.find((b) => b.role === 'bottom_lips').z_range_mm[0];
    const Ztop = lipZ + 2.5;
    const rMax = Math.max(...cut.bands.map((b) => b.outer_radius_mm));
    const geo = { x: sub.x, y: sub.y, w: sub.w * 0.62, h: sub.h };
    const { map } = fitBounds(-rMax * 1.08, -0.4, rMax * 1.08, Ztop, geo);
    const [ccx] = map(0, 0);
    s += centerV(ccx, map(0, -0.4)[1], map(0, Ztop)[1]);
    const lx = geo.x + geo.w + 6;
    const dlbl = []; // [wantY, anchorY, text]: stacked datum labels, de-collided below
    for (const b of cut.bands) {
      const [z0, z1] = b.z_range_mm;
      const o = b.outer_radius_mm, n = b.inner_radius_mm;
      const ze1 = Math.min(z1, Ztop);
      if (z1 > z0) {
        for (const sgn of [-1, 1]) {
          const [ax, ay] = map(sgn > 0 ? n : -o, ze1), [bx, by] = map(sgn > 0 ? o : -n, z0);
          s += `<rect x="${bpNum(Math.min(ax, bx))}" y="${bpNum(Math.min(ay, by))}" width="${bpNum(Math.abs(bx - ax))}" height="${bpNum(Math.abs(by - ay))}" fill="${BP_ACCENT}" stroke="${BP_INK}" stroke-width="1"/>`;
        }
        if (z1 > Ztop) {
          const [, by] = map(0, Ztop);
          dlbl.push([by + 12, by, `→ Z${bpDim(z1)}`]);
        }
      } else {
        const [ax, ay] = map(-o, z0), [bx] = map(o, z0);
        s += `<line x1="${bpNum(ax)}" y1="${bpNum(ay)}" x2="${bpNum(bx)}" y2="${bpNum(ay)}" stroke="${BP_INK}" stroke-width="2"/>`;
      }
      const [, ly] = map(0, Math.min((z0 + z1) / 2, Ztop - 0.2));
      const roleName = b.role === 'bottom_lips' ? 'LIP PLANE' : BP_ROLE_SHORT[b.role];
      dlbl.push([ly + 4, ly, z1 > z0 ? `${roleName} ${bpDim(z0)}–${bpDim(z1)}` : `${roleName} z${bpDim(z0)}`]);
    }
    for (const seg of cut.center_profile || []) {
      const [ax, ay] = map(-seg.r1_mm, seg.z1_mm), [bx, by] = map(0, seg.z0_mm), [cx, cy] = map(seg.r1_mm, seg.z1_mm);
      s += `<path d="M${bpNum(ax)} ${bpNum(ay)}L${bpNum(bx)} ${bpNum(by)}L${bpNum(cx)} ${bpNum(cy)}Z" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1.25"/>`;
    }
    const [, lipY] = map(0, lipZ);
    const [plx0] = map(-rMax, lipZ), [plx1] = map(rMax, lipZ);
    s += `<line x1="${bpNum(plx0)}" y1="${bpNum(lipY)}" x2="${bpNum(plx1)}" y2="${bpNum(lipY)}" stroke="${BP_DIM}" stroke-width="1" stroke-dasharray="14,4"/>`;
    const [, zy0] = map(0, 0);
    dlbl.push([zy0 + 4, zy0, 'point z0']);
    dlbl.sort((a, b) => a[0] - b[0]);
    let prevY = -1e9;
    for (const [want, ay, text] of dlbl) {
      const y = Math.max(want, prevY + 12);
      if (y > want + 0.5) s += `<line x1="${bpNum(lx - 5)}" y1="${bpNum(ay)}" x2="${bpNum(lx - 1)}" y2="${bpNum(y - 4)}" stroke="${BP_DIM}" stroke-width="0.75"/>`;
      s += txt(lx, y, text, { anchor: 'start', size: 11.5, fill: BP_DIM });
      prevY = y;
    }
    const pointY = map(0, 0)[1];
    const scoreY = map(0, lipZ - eng.scoring_spur_height_mm)[1];
    s += vDim(ccx - 30, lipY, pointY, `h1 ${bpDim(eng.spur_height_mm)}`, [[ccx - 4, lipY], [ccx - 4, pointY]], 'bottom');
    if (eng.scoring_spur_height_mm > 0) s += vDim(ccx + 30, lipY, scoreY, `h2 ${bpDim(eng.scoring_spur_height_mm)}`, [[ccx + 4, lipY], [ccx + 4, scoreY]], 'bottom');
    subtitle = 'TIP DETAIL · h1/h2 FROM LIP PLANE';
  } else if (cut.kind === 'radial_bands' && fam === 'surfacing_cutter') {
    const Hh = eng.cutting_head_height_mm, R = eng.cutting_diameter_mm / 2;
    const band = cut.bands[0];
    const { map } = fitBounds(-R * 1.12, -1.5, R * 1.12, Hh + 1, sub);
    const lift = Math.min(0.3, eng.insert_thickness_mm / 4);
    const [hx0, hy1] = map(-R, Hh), [hx1, hy0] = map(R, lift);
    s += `<rect x="${bpNum(hx0)}" y="${bpNum(hy1)}" width="${bpNum(hx1 - hx0)}" height="${bpNum(hy0 - hy1)}" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1.25"/>`;
    for (const sgn of [-1, 1]) {
      const [ix0, iy1] = map(sgn > 0 ? band.inner_radius_mm : -band.outer_radius_mm, eng.insert_thickness_mm);
      const [ix1, iy0] = map(sgn > 0 ? band.outer_radius_mm : -band.inner_radius_mm, 0);
      s += `<rect x="${bpNum(Math.min(ix0, ix1))}" y="${bpNum(Math.min(iy0, iy1))}" width="${bpNum(Math.abs(ix1 - ix0))}" height="${bpNum(Math.abs(iy1 - iy0))}" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1.25"/>`;
    }
    const [ccx] = map(0, 0);
    s += centerV(ccx, map(0, -1.5)[1], map(0, Hh + 1)[1]);
    const [fx0, fy] = map(-R, 0), [fx1] = map(R, 0);
    s += `<line x1="${bpNum(fx0)}" y1="${bpNum(fy)}" x2="${bpNum(fx1)}" y2="${bpNum(fy)}" stroke="${BP_INK}" stroke-width="2.5"/>`;
    s += txt(fx0 + 6, fy - 8, `z=0 datum · r ${bpDim(band.inner_radius_mm)}–${bpDim(band.outer_radius_mm)}`, { anchor: 'start', size: 11, fill: BP_DIM });
  } else if (cut.kind === 'radial_bands' && fam === 'pcd_diamond_cutter') {
    const R = eng.cutting_diameter_mm / 2;
    const zMax = Math.max(...cut.bands.map((b) => b.z_range_mm[1]));
    const geo = { x: sub.x, y: sub.y, w: sub.w * 0.52, h: sub.h };
    const { map } = fitBounds(-R * 1.1, 0, R * 1.1, zMax, geo);
    const [ccx] = map(0, 0);
    s += centerV(ccx, map(0, 0)[1], map(0, zMax)[1]);
    const lx = geo.x + geo.w + 6;
    for (const b of cut.bands) {
      const [z0, z1] = b.z_range_mm;
      const [ax, ay] = map(-b.outer_radius_mm, z1), [bx, by] = map(b.outer_radius_mm, z0);
      s += `<rect x="${bpNum(ax)}" y="${bpNum(ay)}" width="${bpNum(bx - ax)}" height="${bpNum(by - ay)}" fill="${BP_ACCENT}" stroke="${BP_INK}" stroke-width="1"/>`;
      const [, ly] = map(0, (z0 + z1) / 2);
      s += txt(lx, ly + 4, `${bpDim(z0)}–${bpDim(z1)}`, { anchor: 'start', size: 11.5, fill: BP_DIM });
    }
  } else if (cut.kind === 'annulus') {
    const plate = eng.plate_thickness_mm, kerf = eng.kerf_mm, boreR = eng.bore_diameter_mm / 2, R = eng.cutting_diameter_mm / 2;
    const prof = cut.profile;
    const plateR = bandOf(desc.envelopes.collision, 'plate')?.radius_mm ?? prof.outer_radius_mm;
    const K = 8;
    const arb = desc.mounting?.arbor ?? null;
    const zMin = arb ? -plate / 2 - arb.flange_thickness_mm : -kerf / 2;
    const { map } = fitBounds(-1, zMin * K - 1, R * 1 + 1, (kerf / 2) * K + 1, sub);
    const X = (r) => map(r, 0)[0], Y = (z) => map(0, z * K)[1];
    s += `<rect x="${bpNum(X(boreR))}" y="${bpNum(Y(plate / 2))}" width="${bpNum(X(plateR) - X(boreR))}" height="${bpNum(Y(-plate / 2) - Y(plate / 2))}" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1.25"/>`;
    s += `<rect x="${bpNum(X(prof.inner_radius_mm))}" y="${bpNum(Y(kerf / 2))}" width="${bpNum(X(R) - X(prof.inner_radius_mm))}" height="${bpNum(Y(-kerf / 2) - Y(kerf / 2))}" fill="none" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="5,3"/>`;
    s += centerV(X(0), Y((kerf / 2) * 1.2), Y(zMin * 1.02));
    s += txt(X(boreR), Y(-plate / 2) + 14, `Ø${bpDim(eng.bore_diameter_mm)} bore`, { size: 11, fill: BP_DIM });
    if (arb) {
      const jR = arb.journal_diameter_mm / 2, fR = arb.flange_diameter_mm / 2;
      const jz0 = -plate / 2, jz1 = -plate / 2 + arb.pilot_length_mm;
      const fz0 = -plate / 2 - arb.flange_thickness_mm, fz1 = -plate / 2;
      s += `<rect x="${bpNum(X(0))}" y="${bpNum(Y(jz1))}" width="${bpNum(X(jR) - X(0))}" height="${bpNum(Y(jz0) - Y(jz1))}" fill="url(#bp-hatch)" stroke="${BP_DIM}" stroke-width="1" stroke-dasharray="6,3"/>`;
      s += `<rect x="${bpNum(X(0))}" y="${bpNum(Y(fz1))}" width="${bpNum(X(fR) - X(0))}" height="${bpNum(Y(fz0) - Y(fz1))}" fill="url(#bp-hatch)" stroke="${BP_DIM}" stroke-width="1" stroke-dasharray="6,3"/>`;
      s += txt(X(fR) + 4, Y((fz0 + fz1) / 2) + 4, `ARBOR ${arb.aggregate_id} (Ø${bpDim(arb.journal_diameter_mm)} journal, Ø${bpDim(arb.flange_diameter_mm)}×${bpDim(arb.flange_thickness_mm)} flange)`, { anchor: 'start', size: 10.5, fill: BP_DIM });
    }
    subtitle = 'HALF SECTION (VERTICAL ×8)';
  } else {
    throw new Error(`blueprint: no profile panel for family ${fam} cutting kind ${cut.kind}`);
  }
  return { svg: s, subtitle };
}

function engRow(key, value) {
  const words = (s) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  if (key === 'corner_radius_mm') return ['Corner radius', `R${bpDim(value)}`];
  if (key === 'profile_radius_mm') return ['Profile radius', `R${bpDim(value)}`];
  if (key === 'transition_z_mm') return ['Transition Z', bpDim(value)];
  if (key === 'upcut_length_mm') return ['Upcut Lu', bpDim(value)];
  if (key.endsWith('_diameter_mm')) return [`${words(key.slice(0, -12))} Ø`, `Ø${bpDim(value)}`];
  if (key.endsWith('_radius_mm')) return [`${words(key.slice(0, -10))} R`, `R${bpDim(value)}`];
  if (key.endsWith('_length_mm') || key.endsWith('_height_mm')) return [words(key.replace(/_mm$/, '')), bpDim(value)];
  if (key.endsWith('_deg')) return [words(key.replace(/_deg$/, '')), `${bpDim(value, 1)}°`];
  if (key === 'flute_count') return ['Flutes', String(value)];
  if (key === 'tooth_count') return ['Teeth', String(value)];
  if (key === 'insert_count') return ['Inserts', String(value)];
  if (key === 'insert_rows') return ['Insert rows', String(value)];
  if (key === 'segments_per_row') return ['Segments/row', String(value)];
  if (key === 'rotation_viewed_from_shank_end') return ['Rotation', `${value} (from shank)`];
  if (key === 'helix_handedness') return ['Helix hand', `${value}-hand`];
  if (key === 'handedness') return ['Hand', value];
  if (key === 'chip_flow') return ['Chip flow', String(value).replace(/_/g, ' ')];
  if (key === 'transition_z_mm') return ['Transition Z', bpDim(value)];
  if (key === 'upcut_length_mm') return ['Upcut Lu', bpDim(value)];
  if (key === 'land_joint') return ['Land joint', 'intentional corner'];
  return [words(key.replace(/_mm$/, '')), typeof value === 'number' ? bpDim(value) : String(value)];
}

function wrapValue(v, max = 26) {
  if (v.length <= max) return [v];
  const words = v.split(/([ /])/);
  const lines = [''];
  for (const w of words) {
    if ((lines[lines.length - 1] + w).length > max && lines[lines.length - 1]) lines.push('');
    lines[lines.length - 1] += w;
  }
  return lines.map((l) => l.trim()).filter(Boolean);
}

function renderTable(rect, eng, dims) {
  let s = '';
  let y = rect.y + 16;
  const PITCH = 18;
  const putRow = (label, value) => {
    const wrapped = wrapValue(value);
    s += txt(rect.x + 2, y, label, { anchor: 'start', size: 13, fill: BP_FEAT, halo: false });
    wrapped.forEach((ln, i) => {
      s += txt(rect.x + rect.w - 4, y + i * 14, ln, { anchor: 'end', size: 13, weight: 600 });
    });
    y += Math.max(PITCH, wrapped.length * 14 + 4);
    s += `<line x1="${bpNum(rect.x)}" y1="${bpNum(y - 4)}" x2="${bpNum(rect.x + rect.w)}" y2="${bpNum(y - 4)}" stroke="#e2e8f0" stroke-width="0.5"/>`;
    dims.push({ label, value });
  };
  for (const [key, value] of Object.entries(eng)) {
    if (key === 'cutting_length_mm' && value === 0) {
      putRow('Active length', '0 · face at z=0');
      continue;
    }
    const [label, text] = engRow(key, value);
    putRow(label, text);
  }
  return s;
}

function capSentence(cap) {
  const parts = [`plunge ${String(cap.plunge).replace('_', ' ')}`, `ramp ${String(cap.ramp).replace('_', ' ')}`, `center ${String(cap.center_cutting).replace('_', ' ')}`];
  if (cap.entry) parts.push(`entry: ${String(cap.entry).replace(/_/g, ' ')}`);
  return `Limits: ${parts.join(' · ')}.`;
}

function mountSentence(mounting) {
  const m = mounting;
  let s = '';
  if (m.kind === 'arbor_bore') {
    s = `Ø${bpDim(m.bore_diameter_mm)} bore · requires saw aggregate`;
    if (m.arbor) s += ` · arbor ${m.arbor.aggregate_id} (Ø${bpDim(m.arbor.journal_diameter_mm)} journal, Ø${bpDim(m.arbor.flange_diameter_mm)}×${bpDim(m.arbor.flange_thickness_mm)} flange)`;
  } else if (m.kind === 'drill_shank') {
    s = `Ø${bpDim(m.shank_diameter_mm)} × ${bpDim(m.shank_length_mm)} drill shank`;
    if (m.drive_flat_depth_mm !== undefined) s += ` · ${bpDim(m.drive_flat_depth_mm)} flat from Z${bpDim(m.flat_z_start_mm)}`;
  } else {
    s = `Ø${bpDim(m.shank_diameter_mm)} × ${bpDim(m.shank_length_mm)} cylindrical shank`;
  }
  return `Mount: ${s} · machine compatibility not verified.`;
}

function renderHeader(def) {
  const name = familyDisplayName(def.family);
  let s = `<rect x="6" y="6" width="1188" height="948" fill="#ffffff" stroke="#0f172a" stroke-width="2"/>`;
  s += `<line x1="6" y1="92" x2="1194" y2="92" stroke="#0f172a" stroke-width="1"/>`;
  s += txt(24, 40, name, { anchor: 'start', size: 26, weight: 700, halo: false });
  s += txt(24, 66, def.id, { anchor: 'start', size: 13, fill: BP_FEAT, halo: false });
  s += txt(1176, 38, 'REV 03', { anchor: 'end', size: 15, weight: 700, halo: false });
  s += txt(1176, 62, 'mm · Generic reference — not a production tool', { anchor: 'end', size: 12, fill: BP_FEAT, halo: false });
  return s;
}

function renderFooter(desc) {
  const x = 24, y = 852, w = 1152;
  let s = `<rect x="${x}" y="${y}" width="${w}" height="92" fill="#ffffff" stroke="${BP_PANEL}" stroke-width="1"/>`;
  const items = [
    [`<line x1="0" y1="0" x2="30" y2="0" stroke="${BP_INK}" stroke-width="1.75"/>`, 'visible outline'],
    [`<line x1="0" y1="0" x2="30" y2="0" stroke="${BP_FEAT}" stroke-width="0.8"/>`, 'functional edge'],
    [`<line x1="0" y1="0" x2="30" y2="0" stroke="${BP_CENTER}" stroke-width="1" stroke-dasharray="16,5,4,5"/>`, 'axis'],
    [`<line x1="0" y1="0" x2="30" y2="0" stroke="${BP_SWEEP}" stroke-width="1" stroke-dasharray="6,4"/>`, 'cutting envelope'],
    [`<rect x="0" y="-6" width="30" height="12" fill="url(#bp-hatch)" stroke="${BP_INK}" stroke-width="1"/>`, 'sectioned material'],
  ];
  let lx = x + 16;
  for (const [sample, label] of items) {
    s += `<g transform="translate(${bpNum(lx)},${y + 20})">${sample}</g>`;
    s += txt(lx + 38, y + 24, label, { anchor: 'start', size: 11.5, fill: BP_FEAT, halo: false });
    lx += 38 + label.length * 7.2 + 26;
  }
  s += txt(x + 16, y + 48, capSentence(desc.capabilities), { anchor: 'start', size: 12, halo: false });
  s += txt(x + 16, y + 68, `${mountSentence(desc.mounting)} Views scaled independently.`, { anchor: 'start', size: 12, halo: false });
  return s;
}

export function renderBlueprint(definition, description, solids) {
  if (!solids || !solids.length) throw new Error('blueprint: empty view (no solids)');
  const stats = { edges: {}, dimensions: [] };
  const side = renderSide(definition, description, solids, stats);
  const end = renderEnd(definition, description, solids, stats);
  const iso = renderIso(definition, description, solids, stats);
  const P = { x: 610, y: 542, w: 566, h: 296 };
  const drawing = { x: P.x + 8, y: P.y + 26, w: 292, h: 252 };
  const tableRect = { x: P.x + 308, y: P.y + 26, w: P.w - 316, h: 252 };
  const prof = renderProfileDrawing(definition, description, drawing);
  const table = renderTable(tableRect, description.engineering, stats.dimensions);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 960" width="1200" height="960" role="img" font-family="ui-monospace,Menlo,Consolas,monospace" data-blueprint="rev=03 views=4 dims=${stats.dimensions.length}">`;
  s += `<title>${esc(`${familyDisplayName(definition.family)} (${definition.id}) technical sheet`)}</title>`;
  s += `<defs><marker id="bp-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="${BP_DIM}"/></marker>`;
  s += `<pattern id="bp-hatch" width="7" height="7" patternTransform="rotate(45)" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="rgba(148,163,184,0.10)"/><line x1="0" y1="0" x2="0" y2="7" stroke="${BP_HATCH}" stroke-width="1"/></pattern></defs>`;
  s += renderHeader(definition);
  s += side.svg + end.svg + iso.svg;
  s += `<g id="cutting-profile">` + panelFrame(P, 'AXIAL SCHEMATIC', prof.subtitle) + prof.svg + `</g>`;
  s += `<g id="tool-data">` + table + `</g>`;
  s += renderFooter(description);
  s += `</svg>`;
  if (/NaN|Infinity/.test(s)) throw new Error('blueprint: nonfinite output');
  return { svg: s, stats };
}
