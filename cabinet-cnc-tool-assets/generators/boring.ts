import {
  emitFlutePair,
  FLOFF_DEFAULT_DEG,
  flutePolygon,
  fmt,
  linearPhase,
  loftCall,
  loftStations,
  matOf,
  mouthCenterAt,
  reliefPolygon,
  rotatePts,
  scanVerts,
  shankLines,
} from '../../shared/dsl.ts';
import type {
  GenerateOpts,
  Palette,
  ToolDef,
  ToolGenerated,
  Vec3,
  WitnessFn,
} from '../../shared/types.ts';

const TAU = Math.PI * 2;

function grindWedge(
  lines: string[],
  {
    wx,
    wy,
    z0,
    z1,
    cx,
    cy,
    baseAngleDeg,
    F,
    mat,
  }: {
    wx: number;
    wy: number;
    z0: number;
    z1: number;
    cx: number;
    cy: number;
    baseAngleDeg: number;
    F: number;
    mat: string;
  },
): void {
  const h = z1 - z0;
  lines.push(
    `_grind_0 = box(${fmt(wx)}, ${fmt(wy)}, ${fmt(h)}, at=(${fmt(cx)},${fmt(cy)},${fmt((z0 + z1) / 2)})) | rot(0,0,${fmt(baseAngleDeg)}) | ${mat}`,
  );
  for (let i = 1; i < F; i++) lines.push(`_grind_${i} = _grind_0 | rot(0,0,${fmt((360 * i) / F)})`);
}

// Single planar mounting flat on +X, running off the shank end.
function flatCutter(
  lines: string[],
  S: number,
  C: number,
  L: number,
  depth: number,
  mat: string,
): number {
  const zStart = C + 0.65 * (L - C);
  const flatX = S / 2 - depth;
  lines.push(
    `_flat = box(${fmt(S / 2 + 1 - flatX)}, ${fmt(S + 2)}, ${fmt(L + 0.1 - zStart)}, at=(${fmt((flatX + S / 2 + 1) / 2)},0,${fmt((zStart + L + 0.1) / 2)})) | ${mat}`,
  );
  return zStart;
}

export function generateBlindDrill(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  const { geometry: g, material: m } = def;
  const D = g.cutting_diameter,
    S = g.shank_diameter,
    L = g.overall_length,
    C = g.cutting_length;
  const F = g.flute_count,
    kR = (g.core_diameter as number) / 2,
    R = D / 2;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const offsetDeg = opts.fluteOffsetDeg ?? FLOFF_DEFAULT_DEG;
  const offsetRad = (offsetDeg * Math.PI) / 180;
  const slope = (dir * Math.tan((g.helix_angle * Math.PI) / 180)) / R;
  const { phaseAtZ, slopeAt } = linearPhase(slope);

  const mouthWidth = 0.34 * ((TAU * R) / F);
  const flute = flutePolygon({ kR, R, rakeDeg: g.rake_angle, mouthWidth, dir });
  const band = reliefPolygon({ R, leadMouth: flute.leadMouth, dir });
  const taperLen = Math.min(1, 0.08 * C);
  const taper = { z0: C - taperLen, z1: C + 0.3 };
  const shiftMax = S / 2 + 0.4 - kR;
  const flatZ = g.spur_height,
    scoreZ = flatZ - g.scoring_spur_height;
  const tipR = g.tip_diameter / 2;
  const stations = loftStations({
    zStart: flatZ - 0.3,
    zEnd: taper.z1,
    slopeAt,
    breaks: [flatZ, taper.z0],
  });

  const lines = ['units("mm")'];
  lines.push(
    `_body = cyl(${fmt(R)}, ${fmt(C - flatZ + 0.05)}, segs=64, z0=${fmt(flatZ - 0.05)}) | ${matOf(palette, m.body)}`,
  );
  lines.push(`_tip = cone(0, ${fmt(tipR)}, ${fmt(flatZ)}, z0=0) | ${matOf(palette, m.body)}`);
  // Tapered scoring teeth on the solid (leading) side of each lip: a loft
  // from the scoring corner up to full footprint, shoulder overlapping the
  // blank, corners clipped to the cutting envelope.
  const lipBaseDeg = ((phaseAtZ(flatZ) + offsetRad) * 180) / Math.PI;
  const leadAtR = flute.floorY + (R - flute.rFloor) * Math.tan((g.rake_angle * Math.PI) / 180);
  const yFace = dir * (leadAtR - 0.02);
  const yBack = yFace + dir * 0.5;
  const x1t = R - 0.02,
    x0t = x1t - 0.7;
  const yLo = Math.min(yFace, yBack),
    yHi = Math.max(yFace, yBack);
  const botYLo = Math.min(yFace, yFace + dir * 0.2),
    botYHi = Math.max(yFace, yFace + dir * 0.2);
  lines.push(
    loftCall('_tooth_lo', [
      [
        scoreZ,
        [
          [x1t - 0.25, botYLo],
          [x1t, botYLo],
          [x1t, botYHi],
          [x1t - 0.25, botYHi],
        ],
      ],
      [
        flatZ,
        [
          [x0t, yLo],
          [x1t, yLo],
          [x1t, yHi],
          [x0t, yHi],
        ],
      ],
    ]) + ` | ${matOf(palette, m.body)}`,
  );
  lines.push(
    `_tooth_hi = box(0.7, 0.5, 0.3, at=(${fmt((x0t + x1t) / 2)},${fmt((yLo + yHi) / 2)},${fmt(flatZ + 0.1)})) | ${matOf(palette, m.body)}`,
  );
  lines.push(
    `_rim = cyl(${fmt(R)}, 1.1, segs=64, z0=${fmt(scoreZ - 0.1)}) | ${matOf(palette, m.body)}`,
  );
  lines.push(
    `_tooth_0 = _tooth_lo | add(_tooth_hi) | intersect(_rim) | rot(0,0,${fmt(lipBaseDeg)})`,
  );
  lines.push('_tooth_1 = _tooth_0 | rot(0,0,180)');
  shankLines(lines, S, C, L, matOf(palette, m.shank));
  lines.push(
    '_blank = _body | add(_tip) | add(_tooth_0) | add(_tooth_1) | add(_shank) | add(_shank_top)',
  );
  emitFlutePair(lines, {
    F,
    stations,
    poly: flute.points,
    bandPoly: band.points,
    taper,
    shiftMax,
    phaseAtZ,
    offsetRad,
    fluteMat: matOf(palette, m.flute),
    edgeMat: matOf(palette, m.cutting_edge),
  });
  // trailing chip clearance behind each tooth, trimming 0.1 into its face
  grindWedge(lines, {
    wx: R - kR + 1.0,
    wy: 1.0,
    z0: flatZ - 0.1,
    z1: flatZ + 0.3,
    cx: kR + 0.2 + (R - kR + 1.0) / 2,
    cy: yFace + dir * 0.1 - dir * 0.5,
    baseAngleDeg: lipBaseDeg,
    F,
    mat: matOf(palette, m.cutting_edge),
  });
  let driveFlat: { depth: number; zStart: number } | null = null;
  if (g.drive_flat_depth !== undefined) {
    driveFlat = {
      depth: g.drive_flat_depth,
      zStart: flatCutter(lines, S, C, L, g.drive_flat_depth, matOf(palette, m.shank)),
    };
  }
  let pipe = '_blank';
  for (let i = 0; i < F; i++) pipe += ` | cut(_flute_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_band_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_grind_${i})`;
  if (driveFlat) pipe += ' | cut(_flat)';
  lines.push(`tool_body = ${pipe} | smooth(angle=30) | unwrap(angle=45, margin=0.02)`);
  const sections = [0.3, 0.55, 0.8].map((f) => ({
    z: Number((C * f).toFixed(2)),
    expectedFlutes: F,
    expectedSign: Math.sign(slope),
  }));
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);

  const witness: WitnessFn = (solids, { sliceStation }) => {
    const fails = [];
    const t = solids.tool_body.tris;
    if (!scanVerts(t, (v) => Math.hypot(v[0], v[1]) <= 0.05 && v[2] <= 0.05).length) {
      fails.push('blind drill: no brad point at r<=0.05,z<=0.05');
    }
    const corners = scanVerts(t, (v) => {
      const r = Math.hypot(v[0], v[1]);
      return r >= R - 0.15 && r <= R + 0.1 && v[2] >= scoreZ - 0.05 && v[2] <= scoreZ + 0.15;
    });
    if (corners.length < 2) fails.push('blind drill: scoring corners missing at scoreZ');
    else {
      const angs = corners.map((v) => Math.atan2(v[1], v[0]));
      let sep = 0;
      for (let i = 0; i < angs.length; i++)
        for (let j = i + 1; j < angs.length; j++) {
          let d = Math.abs(angs[i] - angs[j]) % TAU;
          if (d > Math.PI) d = TAU - d;
          sep = Math.max(sep, d);
        }
      if (sep < 2.6) fails.push('blind drill: scoring corners not opposed');
    }
    const pt = sliceStation(t, 0.2);
    if (!(pt.outerRadius > 0.02 && pt.outerRadius < 0.2))
      fails.push(
        `blind drill: centre point section r ${pt.outerRadius.toFixed(3)} not a taper at z=0.2`,
      );
    const lip = sliceStation(t, flatZ + 0.1);
    if (lip.flutes !== F) fails.push(`blind drill: lip section flutes ${lip.flutes} != ${F}`);
    if (Math.abs(lip.outerRadius - R) > 0.05) fails.push('blind drill: lip section outer != R');
    return fails;
  };
  return {
    source: lines.join('\n') + '\n',
    parts: ['tool_body'],
    sections,
    cuttingProfile: {
      kind: 'radial_bands',
      bands: [
        {
          z_range_mm: [scoreZ, flatZ],
          inner_radius_mm: x0t,
          outer_radius_mm: R,
          role: 'scoring_spur',
        },
        {
          z_range_mm: [flatZ, flatZ],
          inner_radius_mm: tipR,
          outer_radius_mm: R,
          role: 'bottom_lips',
        },
        { z_range_mm: [flatZ, C], inner_radius_mm: 0, outer_radius_mm: R, role: 'axial_flutes' },
      ],
      center_profile: [{ kind: 'line', z0_mm: 0, z1_mm: flatZ, r0_mm: 0, r1_mm: tipR }],
      z_range_mm: [0, C],
    },
    phaseAtZ,
    witness,
    driveFlat,
    surface: {
      family: def.family,
      cuttingRadius: R,
      shankRadius: S / 2,
      coreRadius: kR,
      fluteCount: F,
      rotation: g.rotation,
      fluteOffsetRad: offsetRad,
      mouthCenterOffset: mouthCenterAt(kR, R, g.rake_angle, mouthWidth, dir),
    },
  };
}

export function generateThroughDrill(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  const { geometry: g, material: m } = def;
  const D = g.cutting_diameter,
    S = g.shank_diameter,
    L = g.overall_length,
    C = g.cutting_length;
  const F = g.flute_count,
    kR = (g.core_diameter as number) / 2,
    R = D / 2;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const offsetDeg = opts.fluteOffsetDeg ?? FLOFF_DEFAULT_DEG;
  const offsetRad = (offsetDeg * Math.PI) / 180;
  const slope = (dir * Math.tan((g.helix_angle * Math.PI) / 180)) / R;
  const { phaseAtZ, slopeAt } = linearPhase(slope);
  const tipLen = g.tip_length as number;

  const mouthWidth = 0.34 * ((TAU * R) / F);
  const flute = flutePolygon({ kR, R, rakeDeg: g.rake_angle, mouthWidth, dir });
  const band = reliefPolygon({ R, leadMouth: flute.leadMouth, dir });
  const taperLen = Math.min(1, 0.08 * C);
  const taper = { z0: C - taperLen, z1: C + 0.3 };
  const shiftMax = S / 2 + 0.4 - kR;
  const rCone = (z: number): number =>
    g.tip_diameter / 2 + (R - g.tip_diameter / 2) * Math.min(1, z / tipLen);
  // scale cutter rings with the cone below the tip length
  const scaledCutter = (name: string, poly: number[][], mat: string): string => {
    const rings: [number, number[][]][] = loftStations({
      zStart: 0.12,
      zEnd: taper.z1,
      slopeAt,
      breaks: [tipLen, taper.z0],
    }).map((z: number) => {
      let pts = poly;
      if (z < tipLen) {
        const s = Math.max(rCone(z) / R, 0.03);
        pts = poly.map(([x, y]) => [x * s, y * s]);
      }
      if (z >= taper.z0) {
        const u = Math.min(1, (z - taper.z0) / (taper.z1 - taper.z0));
        pts = pts.map(([x, y]) => [x + u * shiftMax, y]);
      }
      return [z, rotatePts(pts, phaseAtZ(z) + offsetRad)];
    });
    const body = rings
      .map(([z, pts]) => `(${fmt(z)},[${pts.map(([x, y]) => `(${fmt(x)},${fmt(y)})`).join(',')}])`)
      .join(',');
    return `${name} = loft([${body}],segs=24,align=false) | ${mat}`;
  };

  const lines = ['units("mm")'];
  const tipProfile =
    g.tip_diameter > 0
      ? `[(0,0),(${fmt(g.tip_diameter / 2)},0),(${fmt(R)},${fmt(tipLen)}),(${fmt(R)},${fmt(C)})]`
      : `[(0,0),(${fmt(R)},${fmt(tipLen)}),(${fmt(R)},${fmt(C)})]`;
  lines.push(`_tip = revolve(${tipProfile}, segs=64) | ${matOf(palette, m.body)}`);
  shankLines(lines, S, C, L, matOf(palette, m.shank));
  lines.push('_blank = _tip | add(_shank) | add(_shank_top)');
  lines.push(scaledCutter('_flute_0', flute.points, matOf(palette, m.flute)));
  lines.push(scaledCutter('_band_0', band.points, matOf(palette, m.cutting_edge)));
  for (let i = 1; i < F; i++) {
    const deg = fmt((360 * i) / F);
    lines.push(`_flute_${i} = _flute_0 | rot(0,0,${deg})`);
    lines.push(`_band_${i} = _band_0 | rot(0,0,${deg})`);
  }
  let driveFlat: { depth: number; zStart: number } | null = null;
  if (g.drive_flat_depth !== undefined) {
    driveFlat = {
      depth: g.drive_flat_depth,
      zStart: flatCutter(lines, S, C, L, g.drive_flat_depth, matOf(palette, m.shank)),
    };
  }
  let pipe = '_blank';
  for (let i = 0; i < F; i++) pipe += ` | cut(_flute_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_band_${i})`;
  if (driveFlat) pipe += ' | cut(_flat)';
  lines.push(`tool_body = ${pipe} | smooth(angle=30) | unwrap(angle=45, margin=0.02)`);
  const sections = [0.15, 0.5, 0.85].map((f) => ({
    z: Number((tipLen + (C - tipLen) * f).toFixed(2)),
    expectedFlutes: F,
    expectedSign: Math.sign(slope),
  }));
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);

  const witness: WitnessFn = (solids, { sliceStation }) => {
    const fails = [];
    const t = solids.tool_body.tris;
    if (!scanVerts(t, (v) => Math.hypot(v[0], v[1]) < 0.2 && v[2] < 0.15).length) {
      fails.push('through drill: no apex at tip');
    }
    const mid = sliceStation(t, tipLen * 0.5);
    const expectR = R * 0.5 + g.tip_diameter / 4;
    if (Math.abs(mid.outerRadius - expectR) > 0.15)
      fails.push(
        `through drill: cone radius at mid-tip ${mid.outerRadius.toFixed(2)} != ~${expectR.toFixed(2)}`,
      );
    for (const f of [0.7, 0.9]) {
      const cone = sliceStation(t, tipLen * f);
      if (cone.flutes !== F)
        fails.push(
          `through drill: expected ${F} flutes entering tip cone at ${f}, got ${cone.flutes}`,
        );
    }
    const web = sliceStation(t, tipLen * 0.5);
    if (!(web.innerRadius > 0.2))
      fails.push('through drill: point web missing at mid-tip (overcut apex)');
    return fails;
  };
  return {
    source: lines.join('\n') + '\n',
    parts: ['tool_body'],
    sections,
    cuttingProfile: {
      kind: 'revolved_profile',
      profile: [
        { kind: 'line', z0_mm: 0, z1_mm: tipLen, r0_mm: g.tip_diameter / 2, r1_mm: R },
        { kind: 'line', z0_mm: tipLen, z1_mm: C, r0_mm: R, r1_mm: R },
      ],
      z_range_mm: [0, C],
    },
    seating: [],
    phaseAtZ,
    witness,
    driveFlat,
    surface: {
      family: def.family,
      cuttingRadius: R,
      shankRadius: S / 2,
      coreRadius: kR,
      fluteCount: F,
      rotation: g.rotation,
      fluteOffsetRad: offsetRad,
      mouthCenterOffset: mouthCenterAt(kR, R, g.rake_angle, mouthWidth, dir),
    },
  };
}

export function generateHingeBit(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  void opts;
  const { geometry: g, material: m } = def;
  const D = g.cutting_diameter,
    S = g.shank_diameter,
    L = g.overall_length;
  const R = D / 2;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const Hhead = g.cutting_head_height;
  const flatZ = g.spur_height;
  const scoreZ = flatZ - g.scoring_spur_height;
  const seatZ = flatZ + 0.2;
  const pilotTopR = g.tip_diameter / 2 + 1;
  const wingW = (def.family === 'hinge_boring_bit' ? 0.2 : 0.16) * D;
  const wingX0 = 2.0;
  const outerX = Math.sqrt(R * R - (wingW / 2) * (wingW / 2)); // corners exactly on D
  const keep = Math.min(1, 0.08 * R); // unrelieved scoring corner span
  const pocketW = wingW + 0.4;
  const clearW = wingW + 5;

  const lines = ['units("mm")'];
  lines.push(
    `_head = cyl(${fmt(R)}, ${fmt(Hhead - flatZ)}, segs=96, z0=${fmt(flatZ)}) | ${matOf(palette, m.body)}`,
  );
  lines.push(
    `_spur = cone(0, ${fmt(pilotTopR)}, ${fmt(flatZ + 0.05)}, z0=0) | ${matOf(palette, m.body)}`,
  );
  shankLines(lines, S, Hhead, L, matOf(palette, m.shank));
  // pockets (tight, flat seat floor) + merged trailing clearance, per side
  for (const a of [0, 180]) {
    lines.push(
      `_pok_${a} = box(${fmt(R - 1.0 + 0.6)}, ${fmt(pocketW)}, ${fmt(seatZ - 1.0)}, at=(${fmt((1.0 + R + 0.6) / 2)},0,${fmt((1.0 + seatZ) / 2)})) | rot(0,0,${a}) | ${matOf(palette, m.flute)}`,
    );
    lines.push(
      `_clr_${a} = box(${fmt(R - 3.0 + 0.6)}, ${fmt(clearW)}, ${fmt(seatZ - 0.01 - 1.0)}, at=(${fmt((3.0 + R + 0.6) / 2)},${fmt(-dir * (pocketW / 2 - 0.05 + clearW / 2))},${fmt((1.0 + seatZ - 0.01) / 2)})) | rot(0,0,${a}) | ${matOf(palette, m.flute)}`,
    );
  }
  let pipe = '_head | add(_spur) | add(_shank) | add(_shank_top)';
  for (const a of [0, 180]) pipe += ` | cut(_pok_${a}) | cut(_clr_${a})`;
  pipe += ' | smooth(angle=30) | unwrap(angle=45, margin=0.02)';
  lines.push(`tool_body = ${pipe}`);
  // tungsten wings seated on the pocket floors: corners on D, underside
  // relieved except the outer scoring corner, trailing chip notch
  const wingH = seatZ - scoreZ;
  for (let i = 0; i < 2; i++) {
    const a = i * 180;
    lines.push(
      `_wing_${i} = box(${fmt(outerX - wingX0)}, ${fmt(wingW)}, ${fmt(wingH)}, at=(${fmt((wingX0 + outerX) / 2)},0,${fmt((scoreZ + seatZ) / 2)})) | rot(0,0,${a}) | ${matOf(palette, m.insert)}`,
    );
    lines.push(
      `_notch_${i} = box(2.5, ${fmt(wingW + 0.6)}, 1.2, at=(${fmt(R - 3.2)},${fmt(dir * (wingW / 2 + 0.2))},${fmt(scoreZ + 0.4)})) | rot(0,0,${a}) | ${matOf(palette, m.cutting_edge)}`,
    );
    lines.push(
      `_relief_${i} = box(${fmt(outerX - keep - wingX0 + 0.1)}, ${fmt(wingW + 0.7)}, ${fmt(flatZ - scoreZ + 0.1)}, at=(${fmt((wingX0 - 0.1 + outerX - keep) / 2)},0,${fmt((scoreZ - 0.1 + flatZ) / 2)})) | rot(0,0,${a}) | ${matOf(palette, m.cutting_edge)}`,
    );
    lines.push(
      `insert_0${i + 1} = _wing_${i} | cut(_notch_${i}) | cut(_relief_${i}) | smooth(angle=30) | unwrap(angle=45, margin=0.02)`,
    );
  }
  lines.push(`section(tool_body, ${fmt(flatZ + 0.1)})`);

  const witness: WitnessFn = (solids) => {
    const fails = [];
    const t = solids.tool_body.tris;
    if (!scanVerts(t, (v) => Math.hypot(v[0], v[1]) <= 0.05 && v[2] <= 0.05).length) {
      fails.push('hinge: no centre pilot point at z=0');
    }
    ['insert_01', 'insert_02'].forEach((name, i) => {
      const w = solids[name]?.tris || [];
      if (!w.length) {
        fails.push(`hinge: ${name} missing`);
        return;
      }
      if (!scanVerts(w, (v) => Math.hypot(v[0], v[1]) > R - 0.6 && v[2] < scoreZ + 0.06).length) {
        fails.push(`hinge: ${name} has no scoring corner at r~${R} z~${scoreZ}`);
      }
      const maxR = Math.max(...w.flat().map((v) => Math.hypot(v[0], v[1])));
      if (Math.abs(maxR - R) > 0.05)
        fails.push(`hinge: ${name} max radius ${maxR.toFixed(3)} != D/2 ${R}`);
      // underside relieved inboard (away from the trailing notch side)
      const lx = (v: Vec3): number => (i === 0 ? v[0] : -v[0]);
      const ly = (v: Vec3): number => (i === 0 ? v[1] : -v[1]);
      const botIn = scanVerts(w, (v) => v[2] < scoreZ + 0.06 && ly(v) * dir < -0.5);
      if (!botIn.length || Math.min(...botIn.map(lx)) < outerX - keep - 0.1) {
        fails.push(`hinge: ${name} underside not relieved to the scoring corner`);
      }
    });
    return fails;
  };
  return {
    source: lines.join('\n') + '\n',
    parts: ['tool_body', 'insert_01', 'insert_02'],
    sections: [{ z: flatZ + 0.1, expectedFlutes: 2, expectedSign: 0 }],
    cuttingProfile: {
      kind: 'radial_bands',
      bands: [
        {
          z_range_mm: [scoreZ, flatZ],
          inner_radius_mm: wingX0,
          outer_radius_mm: R,
          role: 'scoring_spur',
        },
        {
          z_range_mm: [flatZ, flatZ],
          inner_radius_mm: pilotTopR,
          outer_radius_mm: R,
          role: 'bottom_lips',
        },
      ],
      center_profile: [{ kind: 'line', z0_mm: 0, z1_mm: flatZ, r0_mm: 0, r1_mm: pilotTopR }],
      z_range_mm: [0, Hhead],
    },
    seating: [
      ['tool_body', 'insert_01'],
      ['tool_body', 'insert_02'],
    ],
    phaseAtZ: null,
    witness,
    surface: {
      family: def.family,
      cuttingRadius: R,
      shankRadius: S / 2,
      coreRadius: R * 0.6,
      fluteCount: 2,
      rotation: g.rotation,
      fluteOffsetRad: 0,
      mouthCenterOffset: 0,
    },
  };
}

export function generateBoring(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  if (def.family === 'blind_hole_drill') return generateBlindDrill(def, palette, opts);
  if (def.family === 'through_hole_drill') return generateThroughDrill(def, palette, opts);
  if (def.family === 'hinge_boring_bit' || def.family === 'cylinder_boring_bit')
    return generateHingeBit(def, palette, opts);
  throw new Error(`boring family not implemented: ${def.family}`);
}
