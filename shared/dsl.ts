import type { Palette, Tri, Vec3 } from './types.ts';

type Pt = number[];
type Phase = { phaseAtZ: (z: number) => number; slopeAt: (z: number) => number };

export function fmt(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`non-finite coordinate ${n}`);
  const v = Math.abs(n) < 1e-12 ? 0 : n;
  return String(v); // shortest round-trip: seat planes stay bit-exact
}
export function hexRgb(hex: string): number[] {
  const m = hex.replace('#', '');
  return [0, 2, 4].map((i) => Number((parseInt(m.slice(i, i + 2), 16) / 255).toFixed(4)));
}

export function matOf(palette: Palette, id: string): string {
  const p = palette.materials[id];
  if (!p) throw new Error(`unknown palette material '${id}'`);
  const [r, g, b] = hexRgb(p.srgb);
  return `mat("${id}", color=(${r},${g},${b}), metallic=${p.metallic}, roughness=${p.roughness})`;
}

export function linearPhase(slope: number): Phase {
  return { phaseAtZ: (z) => slope * z, slopeAt: () => slope };
}

export function compressionPhase(
  upcut: number,
  sUp: number,
  sDown: number,
  blend: number = 0.6,
): Phase {
  const b = blend / 2,
    u = upcut;
  const phaseU = sUp * (u - b) + (sUp * b) / 2;
  const phaseUe = phaseU + (sDown * b) / 2;
  const phaseAtZ = (z: number): number => {
    if (z <= u - b) return sUp * z;
    if (z <= u) {
      const t0 = u - b;
      return sUp * t0 + (sUp / b) * (u * (z - t0) - (z * z - t0 * t0) / 2);
    }
    if (z <= u + b) return phaseU + (sDown / b) * ((z * z - u * u) / 2 - u * (z - u));
    return phaseUe + sDown * (z - (u + b));
  };
  const slopeAt = (z: number): number =>
    z < u - b ? sUp : z < u ? (sUp * (u - z)) / b : z < u + b ? (sDown * (z - u)) / b : sDown;
  return { phaseAtZ, slopeAt };
}

// Asymmetric flute cavity in local radial/tangential frame. dir=+1: leading wall
export function flutePolygon({
  kR,
  R,
  rakeDeg,
  mouthWidth,
  dir = 1,
}: {
  kR: number;
  R: number;
  rakeDeg: number;
  mouthWidth: number;
  dir?: number;
}): {
  points: Pt[];
  leadMouth: number;
  trailMouth: number;
  floorY: number;
  rFloor: number;
  outer: number;
} {
  const depth = R - kR;
  const floorY = Math.min(0.5, Math.max(0.15, 0.16 * depth));
  const rise = Math.min(0.05, 0.1 * depth);
  const rFloor = kR + rise;
  const outer = 1.25 * R;
  const leadMouth = floorY + (outer - rFloor) * Math.tan((rakeDeg * Math.PI) / 180);
  let trailMouth = -(mouthWidth - leadMouth);
  if (trailMouth > -floorY - 0.2) trailMouth = -floorY - 0.2;
  const pts = [
    [rFloor, -floorY],
    [outer, trailMouth],
    [outer, leadMouth],
    [rFloor, floorY],
    [kR, 0],
  ];
  return {
    points: pts.map(([x, y]) => [x, dir * y]),
    leadMouth: dir * leadMouth,
    trailMouth: dir * trailMouth,
    floorY,
    rFloor,
    outer,
  };
}

// Shallow polished relief step just behind the leading mouth, overlapping the
// open cavity slightly so the join is never coplanar.
export function reliefPolygon({
  R,
  leadMouth,
  dir = 1,
}: {
  R: number;
  leadMouth: number;
  dir?: number;
}): { points: Pt[] } {
  const y0 = leadMouth - dir * 0.3;
  const y1 = y0 + dir * 0.9;
  const pts = [
    [R - 0.18, y0],
    [1.1 * R, y0],
    [1.1 * R, y1],
    [R - 0.18, y1],
  ];
  return { points: pts };
}

export function rotatePts(pts: Pt[], angle: number): Pt[] {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return pts.map(([x, y]) => [x * c - y * s, x * s + y * c]);
}

export function loftStations({
  zStart,
  zEnd,
  slopeAt,
  breaks = [],
}: {
  zStart: number;
  zEnd: number;
  slopeAt: (z: number) => number;
  breaks?: number[];
}): number[] {
  const pts = new Set([zStart, zEnd, ...breaks.filter((z) => z > zStart && z < zEnd)]);
  const ordered = [...pts].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < ordered.length - 1; i++) {
    let z = ordered[i];
    const end = ordered[i + 1];
    out.push(z);
    while (z < end - 1e-9) {
      const slopeDeg = (Math.abs(slopeAt((z + end) / 2)) * 180) / Math.PI;
      const step = Math.min(1.0, slopeDeg > 1e-9 ? 6 / slopeDeg : 1.0, end - z);
      z = Math.min(end, z + Math.max(step, 0.05));
      if (z < end - 1e-9) out.push(z);
    }
  }
  out.push(ordered[ordered.length - 1]);
  return [...new Set(out.map((z) => Number(z.toFixed(4))))].sort((a, b) => a - b);
}

export function loftCall(name: string, rings: [number, Pt[]][]): string {
  const body = rings
    .map(([z, pts]) => `(${fmt(z)},[${pts.map(([x, y]) => `(${fmt(x)},${fmt(y)})`).join(',')}])`)
    .join(',');
  return `${name} = loft([${body}],segs=24,align=false)`;
}

export const FLOFF_DEFAULT_DEG = 7.5;

export function fluteCutterSource({
  name,
  stations,
  poly,
  polyAt,
  taper,
  shiftMax,
  phaseAtZ,
  offsetRad,
  mat,
}: {
  name: string;
  stations: number[];
  poly?: Pt[];
  polyAt?: (z: number) => Pt[];
  taper: { z0: number; z1: number };
  shiftMax: number;
  phaseAtZ: (z: number) => number;
  offsetRad: number;
  mat: string;
}): string {
  const rings: [number, Pt[]][] = stations.map((z: number) => {
    let pts: Pt[] = polyAt ? polyAt(z) : (poly ?? []);
    if (z >= taper.z0) {
      const u = Math.min(1, (z - taper.z0) / (taper.z1 - taper.z0));
      const sh = u * shiftMax;
      pts = pts.map(([x, y]) => [x + sh, y]);
    }
    return [z, rotatePts(pts, phaseAtZ(z) + offsetRad)];
  });
  return `${loftCall(name, rings)} | ${mat}`;
}

// Mouth centre angle at radius atR for the standard flute polygon (single
// source for spiral/boring/profile section-angle predictions).
export function mouthCenterAt(
  kR: number,
  R: number,
  rakeDeg: number,
  mouthWidth: number,
  dir: number,
  atR: number = R,
): number {
  const flute = flutePolygon({ kR, R, rakeDeg, mouthWidth, dir });
  const leadAt = flute.floorY + (atR - flute.rFloor) * Math.tan((rakeDeg * Math.PI) / 180);
  const trailSlope = (Math.abs(flute.trailMouth) - flute.floorY) / (flute.outer - flute.rFloor);
  const trailAt = flute.floorY + (atR - flute.rFloor) * trailSlope;
  return dir * ((Math.atan2(leadAt, atR) - Math.atan2(trailAt, atR)) / 2);
}

export function scanVerts(tris: Tri[], pred: (v: Vec3) => boolean): Vec3[] {
  const out: Vec3[] = [];
  for (const tri of tris) for (const v of tri) if (pred(v)) out.push(v);
  return out;
}

export function shankLines(lines: string[], S: number, C: number, L: number, mat: string): void {
  lines.push(
    `_shank = cyl(${fmt(S / 2)}, ${fmt(L - C - 0.11)}, segs=64, z0=${fmt(C - 0.02)}) | ${mat}`,
  );
  lines.push(
    `_shank_top = cone(${fmt(S / 2)}, ${fmt(S / 2 - 0.15)}, 0.15, z0=${fmt(L - 0.15)}) | ${mat}`,
  );
}

// Flute + relief-band cutters with rotated copies (edgeMat null = flutes only).
export function emitFlutePair(
  lines: string[],
  {
    F,
    stations,
    bandStations = stations,
    poly,
    polyAt,
    bandPoly,
    bandPolyAt,
    taper,
    shiftMax,
    phaseAtZ,
    offsetRad,
    fluteMat,
    edgeMat,
  }: {
    F: number;
    stations: number[];
    bandStations?: number[];
    poly?: Pt[];
    polyAt?: (z: number) => Pt[];
    bandPoly?: Pt[];
    bandPolyAt?: (z: number) => Pt[];
    taper: { z0: number; z1: number };
    shiftMax: number;
    phaseAtZ: (z: number) => number;
    offsetRad: number;
    fluteMat: string;
    edgeMat: string | null;
  },
): void {
  lines.push(
    fluteCutterSource({
      name: '_flute_0',
      stations,
      poly,
      polyAt,
      taper,
      shiftMax,
      phaseAtZ,
      offsetRad,
      mat: fluteMat,
    }),
  );
  if (edgeMat)
    lines.push(
      fluteCutterSource({
        name: '_band_0',
        stations: bandStations,
        poly: bandPoly,
        polyAt: bandPolyAt,
        taper,
        shiftMax,
        phaseAtZ,
        offsetRad,
        mat: edgeMat,
      }),
    );
  for (let i = 1; i < F; i++) {
    const deg = fmt((360 * i) / F);
    lines.push(`_flute_${i} = _flute_0 | rot(0,0,${deg})`);
    if (edgeMat) lines.push(`_band_${i} = _band_0 | rot(0,0,${deg})`);
  }
}
