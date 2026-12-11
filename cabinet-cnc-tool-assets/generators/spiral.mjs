const TAU = Math.PI * 2;

export function fmt(n) {
  if (!Number.isFinite(n)) throw new Error(`non-finite coordinate ${n}`);
  const v = Math.abs(n) < 1e-12 ? 0 : n;
  return String(v); // shortest round-trip: seat planes stay bit-exact
}
export function hexRgb(hex) {
  const m = hex.replace('#', '');
  return [0, 2, 4].map((i) => Number((parseInt(m.slice(i, i + 2), 16) / 255).toFixed(4)));
}

export function matOf(palette, id) {
  const p = palette.materials[id];
  if (!p) throw new Error(`unknown palette material '${id}'`);
  const [r, g, b] = hexRgb(p.srgb);
  return `mat("${id}", color=(${r},${g},${b}), metallic=${p.metallic}, roughness=${p.roughness})`;
}

export function linearPhase(slope) {
  return { phaseAtZ: (z) => slope * z, slopeAt: () => slope };
}

export function compressionPhase(upcut, sUp, sDown, blend = 0.6) {
  const b = blend / 2, u = upcut;
  const phaseU = sUp * (u - b) + (sUp * b) / 2;
  const phaseUe = phaseU + (sDown * b) / 2;
  const phaseAtZ = (z) => {
    if (z <= u - b) return sUp * z;
    if (z <= u) { const t0 = u - b; return sUp * t0 + (sUp / b) * (u * (z - t0) - (z * z - t0 * t0) / 2); }
    if (z <= u + b) return phaseU + (sDown / b) * ((z * z - u * u) / 2 - u * (z - u));
    return phaseUe + sDown * (z - (u + b));
  };
  const slopeAt = (z) => (z < u - b ? sUp : z < u ? (sUp * (u - z)) / b : z < u + b ? (sDown * (z - u)) / b : sDown);
  return { phaseAtZ, slopeAt };
}

// Asymmetric flute cavity in local radial/tangential frame. dir=+1: leading wall
export function flutePolygon({ kR, R, rakeDeg, mouthWidth, dir = 1 }) {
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
  return { points: pts.map(([x, y]) => [x, dir * y]), leadMouth: dir * leadMouth, trailMouth: dir * trailMouth, floorY, rFloor, outer };
}

// Shallow polished relief step just behind the leading mouth, overlapping the
// open cavity slightly so the join is never coplanar.
export function reliefPolygon({ R, leadMouth, dir = 1 }) {
  const y0 = leadMouth - dir * 0.3;
  const y1 = y0 + dir * 0.9;
  const pts = [[R - 0.18, y0], [1.1 * R, y0], [1.1 * R, y1], [R - 0.18, y1]];
  return { points: pts };
}

export function rotatePts(pts, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return pts.map(([x, y]) => [x * c - y * s, x * s + y * c]);
}

export function loftStations({ zStart, zEnd, slopeAt, breaks = [] }) {
  const pts = new Set([zStart, zEnd, ...breaks.filter((z) => z > zStart && z < zEnd)]);
  const ordered = [...pts].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < ordered.length - 1; i++) {
    let z = ordered[i];
    const end = ordered[i + 1];
    out.push(z);
    while (z < end - 1e-9) {
      const slopeDeg = Math.abs(slopeAt((z + end) / 2)) * 180 / Math.PI;
      const step = Math.min(1.0, slopeDeg > 1e-9 ? 6 / slopeDeg : 1.0, end - z);
      z = Math.min(end, z + Math.max(step, 0.05));
      if (z < end - 1e-9) out.push(z);
    }
  }
  out.push(ordered[ordered.length - 1]);
  return [...new Set(out.map((z) => Number(z.toFixed(4))))].sort((a, b) => a - b);
}

export function loftCall(name, rings) {
  const body = rings.map(([z, pts]) => `(${fmt(z)},[${pts.map(([x, y]) => `(${fmt(x)},${fmt(y)})`).join(',')}])`).join(',');
  return `${name} = loft([${body}],segs=24,align=false)`;
}

export const FLOFF_DEFAULT_DEG = 7.5;

export function fluteCutterSource({ name, stations, poly, polyAt, taper, shiftMax, phaseAtZ, offsetRad, mat }) {
  const rings = stations.map((z) => {
    let pts = polyAt ? polyAt(z) : poly;
    if (z >= taper.z0) {
      const u = Math.min(1, (z - taper.z0) / (taper.z1 - taper.z0));
      const sh = u * shiftMax;
      pts = pts.map(([x, y]) => [x + sh, y]);
    }
    return [z, rotatePts(pts, phaseAtZ(z) + offsetRad)];
  });
  return `${loftCall(name, rings)} | ${mat}`;
}

export function phaseForFamily(family, g, R) {
  const dir = g.rotation === 'cw' ? 1 : -1;
  if (family === 'compression_spiral') {
    const sUp = (dir * Math.tan((g.upcut_helix_angle * Math.PI) / 180)) / R;
    const sDown = (-dir * Math.tan((g.downcut_helix_angle * Math.PI) / 180)) / R;
    return { ...compressionPhase(g.upcut_length, sUp, sDown), kind: 'compression' };
  }
  if (family === 'straight_cutter') return { ...linearPhase(0), kind: 'straight' };
  const up = family === 'upcut_spiral';
  const s = ((up ? dir : -dir) * Math.tan((g.helix_angle * Math.PI) / 180)) / R;
  return { ...linearPhase(s), kind: up ? 'upcut' : 'downcut' };
}

export function generateSpiral(def, palette, opts = {}) {
  const offsetDeg = opts.fluteOffsetDeg ?? FLOFF_DEFAULT_DEG;
  const offsetRad = (offsetDeg * Math.PI) / 180;
  const { family, geometry: g, material: m } = def;
  if (family === 'ball_nose_cutter') return generateBallNose(def, palette, opts);
  const D = g.cutting_diameter, S = g.shank_diameter, L = g.overall_length, C = g.cutting_length;
  const F = g.flute_count, kR = g.core_diameter / 2, R = D / 2;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const { phaseAtZ, slopeAt, kind } = phaseForFamily(family, g, R);

  const mouthWidth = 0.34 * ((TAU * R) / F);
  const flute = flutePolygon({ kR, R, rakeDeg: g.rake_angle, mouthWidth, dir });
  const band = reliefPolygon({ R, leadMouth: flute.leadMouth, dir });
  const taperLen = Math.min(1, 0.08 * C);
  const taper = { z0: C - taperLen, z1: C + 0.3 };
  const shiftMax = S / 2 + 0.4 - kR;
  const breaks = kind === 'compression'
    ? [0, g.upcut_length - 0.3, g.upcut_length, g.upcut_length + 0.3, taper.z0]
    : [0, taper.z0];
  const stations = loftStations({ zStart: -0.6, zEnd: taper.z1, slopeAt, breaks });
  if (kind === 'compression') {
    const below = stations.filter((z) => z > 0 && z < g.upcut_length - 0.3).length;
    const above = stations.filter((z) => z > g.upcut_length + 0.3 && z < C).length;
    if (below < 2 || above < 2) throw new Error('need >=2 interior sections per handed region');
  }

  const lines = ['units("mm")'];
  lines.push(`_cut_blank = cyl(${fmt(R)}, ${fmt(C)}, segs=64, z0=0) | ${matOf(palette, m.body)}`);
  const chamfer = L - C > 1 ? 0.15 : 0;
  lines.push(`_shank = cyl(${fmt(S / 2)}, ${fmt(L - C + 0.02 - chamfer + (chamfer ? 0.02 : 0))}, segs=64, z0=${fmt(C - 0.02)}) | ${matOf(palette, m.shank)}`);
  if (chamfer) lines.push(`_shank_top = cone(${fmt(S / 2)}, ${fmt(S / 2 - chamfer)}, ${fmt(chamfer)}, z0=${fmt(L - chamfer)}) | ${matOf(palette, m.shank)}`);
  lines.push(chamfer ? '_blank = _cut_blank | add(_shank) | add(_shank_top)' : '_blank = _cut_blank | add(_shank)');
  lines.push(fluteCutterSource({ name: '_flute_0', stations, poly: flute.points, taper, shiftMax, phaseAtZ, offsetRad, mat: matOf(palette, m.flute) }));
  lines.push(fluteCutterSource({ name: '_band_0', stations, poly: band.points, taper, shiftMax, phaseAtZ, offsetRad, mat: matOf(palette, m.cutting_edge) }));
  for (let i = 1; i < F; i++) {
    const deg = fmt((360 * i) / F);
    lines.push(`_flute_${i} = _flute_0 | rot(0,0,${deg})`);
    lines.push(`_band_${i} = _band_0 | rot(0,0,${deg})`);
  }
  // Polished end-grind wedges intersecting each leading lip at the tip.
  const grindH = Math.min(0.4, 0.07 * C);
  const leadAtR = flute.floorY + (R - (kR + Math.min(0.05, 0.1 * (R - kR)))) * Math.tan((g.rake_angle * Math.PI) / 180);
  const trailSlope = (Math.abs(flute.trailMouth) - flute.floorY) / (flute.outer - flute.rFloor);
  const trailAtR = flute.floorY + (R - flute.rFloor) * trailSlope;
  const mouthCenterOffset = dir * ((Math.atan2(leadAtR, R) - Math.atan2(trailAtR, R)) / 2);
  const wx = R - kR + 1.2, wy = 1.6;
  const cx = kR + 0.2 + wx / 2, cy = dir * leadAtR + dir * (wy / 2 - 0.35);
  lines.push(`_grind_0 = box(${fmt(wx)}, ${fmt(wy)}, ${fmt(grindH + 0.1)}, at=(${fmt(cx)},${fmt(cy)},${fmt((grindH - 0.1) / 2)})) | rot(0,0,${fmt(offsetDeg)}) | ${matOf(palette, m.cutting_edge)}`);
  for (let i = 1; i < F; i++) lines.push(`_grind_${i} = _grind_0 | rot(0,0,${fmt((360 * i) / F)})`);

  let pipe = '_blank';
  for (let i = 0; i < F; i++) pipe += ` | cut(_flute_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_band_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_grind_${i})`;
  pipe += ' | smooth(angle=30) | unwrap(angle=45, margin=0.02)';
  lines.push(`tool_body = ${pipe}`);

  const r2 = (v) => Number(v.toFixed(2));
  const sections = kind === 'compression'
    ? [
        { z: r2(g.upcut_length * 0.25), expectedFlutes: F, expectedSign: dir },
        { z: r2(g.upcut_length * 0.75), expectedFlutes: F, expectedSign: dir },
        { z: r2(g.upcut_length - 0.4), expectedFlutes: F, expectedSign: dir },
        { z: r2(g.upcut_length), expectedFlutes: F, expectedSign: 0 },
        { z: r2(g.upcut_length + 0.4), expectedFlutes: F, expectedSign: -dir },
        { z: r2(g.upcut_length + (C - g.upcut_length) * 0.15), expectedFlutes: F, expectedSign: -dir },
        { z: r2(g.upcut_length + (C - g.upcut_length) * 0.55), expectedFlutes: F, expectedSign: -dir },
        { z: r2(g.upcut_length + (C - g.upcut_length) * 0.9), expectedFlutes: F, expectedSign: -dir },
      ]
    : [0.25, 0.5, 0.75].map((f) => ({ z: Number((C * f).toFixed(2)), expectedFlutes: F, expectedSign: kind === 'straight' ? 0 : Math.sign(slopeAt(C / 2)) }));
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);

  const cuttingProfile = {
    kind: 'revolved_profile',
    profile: [
      { kind: 'line', z0_mm: 0, z1_mm: C, r0_mm: R, r1_mm: R },
    ],
    z_range_mm: [0, C],
  };
  const witness = (solids, { sliceStation }) => {
    const fails = [];
    const t = solids.tool_body.tris;
    const tip = sliceStation(t, Math.min(0.1, 0.02 * C));
    if (tip.flutes !== F) fails.push(`spiral tip: ${tip.flutes} lip openings != ${F} (end grind must reach each lip)`);
    if (!(tip.innerRadius >= kR - 0.15)) fails.push(`spiral tip: inner ${tip.innerRadius.toFixed(2)} < core ${kR} (central web cut through)`);
    return fails;
  };
  return {
    source: lines.join('\n') + '\n',
    parts: ['tool_body'],
    sections,
    cuttingProfile,
    seating: [],
    phaseAtZ,
    witness,
    surface: { family, cuttingRadius: R, shankRadius: S / 2, coreRadius: kR, fluteCount: F, rotation: g.rotation, fluteOffsetRad: offsetRad, mouthCenterOffset },
  };
}

export function generateBallNose(def, palette, opts = {}) {
  const offsetDeg = opts.fluteOffsetDeg ?? FLOFF_DEFAULT_DEG;
  const offsetRad = (offsetDeg * Math.PI) / 180;
  const { geometry: g, material: m } = def;
  const D = g.cutting_diameter, S = g.shank_diameter, L = g.overall_length, C = g.cutting_length;
  const F = g.flute_count, kR = g.core_diameter / 2, R = D / 2;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const slope = ((dir * Math.tan((g.helix_angle * Math.PI) / 180)) / R);
  const { phaseAtZ, slopeAt } = linearPhase(slope);

  const rBall = (z) => (z <= 0 ? 0 : z < R ? Math.sqrt(Math.max(0, 2 * R * z - z * z)) : R);
  const mouthWidth = 0.34 * ((TAU * R) / F);
  const baseFlute = flutePolygon({ kR, R, rakeDeg: g.rake_angle, mouthWidth, dir });
  const baseBand = reliefPolygon({ R, leadMouth: baseFlute.leadMouth, dir });
  const polyAt = (z) => {
    const s = rBall(z) / R;
    return baseFlute.points.map(([x, y]) => [x * s, y * s]);
  };
  const bandAt = (z) => {
    const s = rBall(z) / R;
    return baseBand.points.map(([x, y]) => [x * s, y * s]);
  };
  const floorY = Math.min(0.5, Math.max(0.15, 0.16 * (R - kR)));
  const rFloor = kR + Math.min(0.05, 0.1 * (R - kR));
  const leadR = floorY + (R - rFloor) * Math.tan((g.rake_angle * Math.PI) / 180);
  const trailR = floorY + (R - rFloor) * ((Math.abs(baseFlute.trailMouth) - floorY) / (baseFlute.outer - rFloor));
  const mouthC = dir * ((Math.atan2(leadR, R) - Math.atan2(trailR, R)) / 2);

  const taperLen = Math.min(1, 0.08 * C);
  const taper = { z0: C - taperLen, z1: C + 0.3 };
  const shiftMax = Math.max(0.4, S / 2 + 0.4 - kR);
  const stations = loftStations({ zStart: 0.1, zEnd: taper.z1, slopeAt, breaks: [R, taper.z0] });

  const lines = ['units("mm")'];
  // sphere() carries an exact SPHERICAL_SURFACE tag into STEP; a revolved arc profile only lifts to conical bands.
  lines.push(`_nose = sphere(${fmt(R)}, segs=64, at=(0,0,${fmt(R)})) | add(cyl(${fmt(R)}, ${fmt(C - R)}, segs=64, z0=${fmt(R)})) | ${matOf(palette, m.body)}`);
  lines.push(`_shank = cyl(${fmt(S / 2)}, ${fmt(L - C - 0.11)}, segs=64, z0=${fmt(C - 0.02)}) | ${matOf(palette, m.shank)}`);
  lines.push(`_shank_top = cone(${fmt(S / 2)}, ${fmt(S / 2 - 0.15)}, 0.15, z0=${fmt(L - 0.15)}) | ${matOf(palette, m.shank)}`);
  lines.push('_blank = _nose | add(_shank) | add(_shank_top)');
  lines.push(fluteCutterSource({ name: '_flute_0', stations, polyAt, taper, shiftMax, phaseAtZ, offsetRad, mat: matOf(palette, m.flute) }));
  lines.push(fluteCutterSource({ name: '_band_0', stations, polyAt: bandAt, taper, shiftMax, phaseAtZ, offsetRad, mat: matOf(palette, m.cutting_edge) }));
  for (let i = 1; i < F; i++) {
    const deg = fmt((360 * i) / F);
    lines.push(`_flute_${i} = _flute_0 | rot(0,0,${deg})`);
    lines.push(`_band_${i} = _band_0 | rot(0,0,${deg})`);
  }
  let pipe = '_blank';
  for (let i = 0; i < F; i++) pipe += ` | cut(_flute_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_band_${i})`;
  pipe += ' | smooth(angle=30) | unwrap(angle=45, margin=0.02)';
  lines.push(`tool_body = ${pipe}`);

  const noseZ = Number((R * 0.5).toFixed(2));
  const sections = [
    { z: noseZ, expectedFlutes: F, expectedSign: Math.sign(slope), expectedOuter: Number(rBall(noseZ).toFixed(3)), expectedFloor: Number((kR * (rBall(noseZ) / R)).toFixed(3)), expectedAngle: phaseAtZ(noseZ) + offsetRad + mouthC },
    { z: Number((C * 0.6).toFixed(2)), expectedFlutes: F, expectedSign: Math.sign(slope), expectedAngle: phaseAtZ(C * 0.6) + offsetRad + mouthC },
    { z: Number((C * 0.85).toFixed(2)), expectedFlutes: F, expectedSign: Math.sign(slope), expectedAngle: phaseAtZ(C * 0.85) + offsetRad + mouthC },
  ];
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);

  const witness = (solids, { sliceStation }) => {
    const fails = [];
    const t = solids.tool_body.tris;
    for (const z of [0.1, 0.2, 0.25, 0.5, 0.75].map((f) => R * f)) {
      const s = sliceStation(t, z);
      if (s.flutes !== F) fails.push(`ball nose z=${z}: flutes ${s.flutes} != ${F} on hemisphere`);
      if (Math.abs(s.outerRadius - rBall(z)) > 0.06) fails.push(`ball nose z=${z}: outer ${s.outerRadius.toFixed(3)} != R-fit ${rBall(z).toFixed(3)}`);
    }
    return fails;
  };
  return {
    source: lines.join('\n') + '\n',
    parts: ['tool_body'],
    sections,
    cuttingProfile: {
      kind: 'revolved_profile',
      profile: [
        { kind: 'arc', z0_mm: 0, z1_mm: R, center_z_mm: R, center_r_mm: 0, radius_mm: R, branch: 'outer' },
        { kind: 'line', z0_mm: R, z1_mm: C, r0_mm: R, r1_mm: R },
      ],
      z_range_mm: [0, C],
    },
    seating: [],
    phaseAtZ,
    witness,
    surface: { family: def.family, cuttingRadius: R, shankRadius: S / 2, coreRadius: kR, fluteCount: F, rotation: g.rotation, fluteOffsetRad: offsetRad, mouthCenterOffset: mouthC },
  };
}
