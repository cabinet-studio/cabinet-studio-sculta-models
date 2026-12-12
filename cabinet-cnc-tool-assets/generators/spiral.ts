import {
  compressionPhase,
  emitFlutePair,
  FLOFF_DEFAULT_DEG,
  flutePolygon,
  fmt,
  linearPhase,
  loftStations,
  matOf,
  mouthCenterAt,
  reliefPolygon,
  shankLines,
} from '../../shared/dsl.ts';
import type {
  CuttingProfile,
  GenerateOpts,
  Palette,
  ToolDef,
  ToolGenerated,
  ToolGeometry,
  WitnessFn,
} from '../../shared/types.ts';
const TAU = Math.PI * 2;

export function phaseForFamily(
  family: string,
  g: ToolGeometry,
  R: number,
): { phaseAtZ: (z: number) => number; slopeAt: (z: number) => number; kind: string } {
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

export function generateSpiral(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  const offsetDeg = opts.fluteOffsetDeg ?? FLOFF_DEFAULT_DEG;
  const offsetRad = (offsetDeg * Math.PI) / 180;
  const { family, geometry: g, material: m } = def;
  if (family === 'ball_nose_cutter') return generateBallNose(def, palette, opts);
  const D = g.cutting_diameter,
    S = g.shank_diameter,
    L = g.overall_length,
    C = g.cutting_length;
  const F = g.flute_count,
    kR = (g.core_diameter as number) / 2,
    R = D / 2;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const { phaseAtZ, slopeAt, kind } = phaseForFamily(family, g, R);

  const mouthWidth = 0.34 * ((TAU * R) / F);
  const flute = flutePolygon({ kR, R, rakeDeg: g.rake_angle, mouthWidth, dir });
  const band = reliefPolygon({ R, leadMouth: flute.leadMouth, dir });
  const taperLen = Math.min(1, 0.08 * C);
  const taper = { z0: C - taperLen, z1: C + 0.3 };
  const shiftMax = S / 2 + 0.4 - kR;
  const breaks =
    kind === 'compression'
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
  lines.push(
    `_shank = cyl(${fmt(S / 2)}, ${fmt(L - C + 0.02 - chamfer + (chamfer ? 0.02 : 0))}, segs=64, z0=${fmt(C - 0.02)}) | ${matOf(palette, m.shank)}`,
  );
  if (chamfer)
    lines.push(
      `_shank_top = cone(${fmt(S / 2)}, ${fmt(S / 2 - chamfer)}, ${fmt(chamfer)}, z0=${fmt(L - chamfer)}) | ${matOf(palette, m.shank)}`,
    );
  lines.push(
    chamfer
      ? '_blank = _cut_blank | add(_shank) | add(_shank_top)'
      : '_blank = _cut_blank | add(_shank)',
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
  // Polished end-grind wedges intersecting each leading lip at the tip.
  const grindH = Math.min(0.4, 0.07 * C);
  const leadAtR =
    flute.floorY +
    (R - (kR + Math.min(0.05, 0.1 * (R - kR)))) * Math.tan((g.rake_angle * Math.PI) / 180);
  const mouthCenterOffset = mouthCenterAt(kR, R, g.rake_angle, mouthWidth, dir);
  const wx = R - kR + 1.2,
    wy = 1.6;
  const cx = kR + 0.2 + wx / 2,
    cy = dir * leadAtR + dir * (wy / 2 - 0.35);
  lines.push(
    `_grind_0 = box(${fmt(wx)}, ${fmt(wy)}, ${fmt(grindH + 0.1)}, at=(${fmt(cx)},${fmt(cy)},${fmt((grindH - 0.1) / 2)})) | rot(0,0,${fmt(offsetDeg)}) | ${matOf(palette, m.cutting_edge)}`,
  );
  for (let i = 1; i < F; i++) lines.push(`_grind_${i} = _grind_0 | rot(0,0,${fmt((360 * i) / F)})`);

  let pipe = '_blank';
  for (let i = 0; i < F; i++) pipe += ` | cut(_flute_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_band_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_grind_${i})`;
  pipe += ' | smooth(angle=30) | unwrap(angle=45, margin=0.02)';
  lines.push(`tool_body = ${pipe}`);

  const r2 = (v: number): number => Number(v.toFixed(2));
  const sections =
    kind === 'compression'
      ? [
          { z: r2(g.upcut_length * 0.25), expectedFlutes: F, expectedSign: dir },
          { z: r2(g.upcut_length * 0.75), expectedFlutes: F, expectedSign: dir },
          { z: r2(g.upcut_length - 0.4), expectedFlutes: F, expectedSign: dir },
          { z: r2(g.upcut_length), expectedFlutes: F, expectedSign: 0 },
          { z: r2(g.upcut_length + 0.4), expectedFlutes: F, expectedSign: -dir },
          {
            z: r2(g.upcut_length + (C - g.upcut_length) * 0.15),
            expectedFlutes: F,
            expectedSign: -dir,
          },
          {
            z: r2(g.upcut_length + (C - g.upcut_length) * 0.55),
            expectedFlutes: F,
            expectedSign: -dir,
          },
          {
            z: r2(g.upcut_length + (C - g.upcut_length) * 0.9),
            expectedFlutes: F,
            expectedSign: -dir,
          },
        ]
      : [0.25, 0.5, 0.75].map((f) => ({
          z: Number((C * f).toFixed(2)),
          expectedFlutes: F,
          expectedSign: kind === 'straight' ? 0 : Math.sign(slopeAt(C / 2)),
        }));
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);

  const cuttingProfile: CuttingProfile = {
    kind: 'revolved_profile',
    profile: [{ kind: 'line', z0_mm: 0, z1_mm: C, r0_mm: R, r1_mm: R }],
    z_range_mm: [0, C],
  };
  const witness: WitnessFn = (solids, { sliceStation }) => {
    const fails = [];
    const t = solids.tool_body.tris;
    const tip = sliceStation(t, Math.min(0.1, 0.02 * C));
    if (tip.flutes !== F)
      fails.push(`spiral tip: ${tip.flutes} lip openings != ${F} (end grind must reach each lip)`);
    if (!(tip.innerRadius >= kR - 0.15))
      fails.push(
        `spiral tip: inner ${tip.innerRadius.toFixed(2)} < core ${kR} (central web cut through)`,
      );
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
    surface: {
      family,
      cuttingRadius: R,
      shankRadius: S / 2,
      coreRadius: kR,
      fluteCount: F,
      rotation: g.rotation,
      fluteOffsetRad: offsetRad,
      mouthCenterOffset,
    },
  };
}

export function generateBallNose(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  const offsetDeg = opts.fluteOffsetDeg ?? FLOFF_DEFAULT_DEG;
  const offsetRad = (offsetDeg * Math.PI) / 180;
  const { geometry: g, material: m } = def;
  const D = g.cutting_diameter,
    S = g.shank_diameter,
    L = g.overall_length,
    C = g.cutting_length;
  const F = g.flute_count,
    kR = (g.core_diameter as number) / 2,
    R = D / 2;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const slope = (dir * Math.tan((g.helix_angle * Math.PI) / 180)) / R;
  const { phaseAtZ, slopeAt } = linearPhase(slope);

  const rBall = (z: number): number =>
    z <= 0 ? 0 : z < R ? Math.sqrt(Math.max(0, 2 * R * z - z * z)) : R;
  const mouthWidth = 0.34 * ((TAU * R) / F);
  const baseFlute = flutePolygon({ kR, R, rakeDeg: g.rake_angle, mouthWidth, dir });
  const baseBand = reliefPolygon({ R, leadMouth: baseFlute.leadMouth, dir });
  const polyAt = (z: number): number[][] => {
    const s = rBall(z) / R;
    return baseFlute.points.map(([x, y]) => [x * s, y * s]);
  };
  const bandAt = (z: number): number[][] => {
    const s = rBall(z) / R;
    return baseBand.points.map(([x, y]) => [x * s, y * s]);
  };
  const mouthC = mouthCenterAt(kR, R, g.rake_angle, mouthWidth, dir);

  const taperLen = Math.min(1, 0.08 * C);
  const taper = { z0: C - taperLen, z1: C + 0.3 };
  const shiftMax = Math.max(0.4, S / 2 + 0.4 - kR);
  const stations = loftStations({ zStart: 0.1, zEnd: taper.z1, slopeAt, breaks: [R, taper.z0] });

  const lines = ['units("mm")'];
  // sphere() carries an exact SPHERICAL_SURFACE tag into STEP; a revolved arc profile only lifts to conical bands.
  lines.push(
    `_nose = sphere(${fmt(R)}, segs=64, at=(0,0,${fmt(R)})) | add(cyl(${fmt(R)}, ${fmt(C - R)}, segs=64, z0=${fmt(R)})) | ${matOf(palette, m.body)}`,
  );
  shankLines(lines, S, C, L, matOf(palette, m.shank));
  lines.push('_blank = _nose | add(_shank) | add(_shank_top)');
  emitFlutePair(lines, {
    F,
    stations,
    polyAt,
    bandPolyAt: bandAt,
    taper,
    shiftMax,
    phaseAtZ,
    offsetRad,
    fluteMat: matOf(palette, m.flute),
    edgeMat: matOf(palette, m.cutting_edge),
  });
  let pipe = '_blank';
  for (let i = 0; i < F; i++) pipe += ` | cut(_flute_${i})`;
  for (let i = 0; i < F; i++) pipe += ` | cut(_band_${i})`;
  pipe += ' | smooth(angle=30) | unwrap(angle=45, margin=0.02)';
  lines.push(`tool_body = ${pipe}`);

  const noseZ = Number((R * 0.5).toFixed(2));
  const sections = [
    {
      z: noseZ,
      expectedFlutes: F,
      expectedSign: Math.sign(slope),
      expectedOuter: Number(rBall(noseZ).toFixed(3)),
      expectedFloor: Number((kR * (rBall(noseZ) / R)).toFixed(3)),
      expectedAngle: phaseAtZ(noseZ) + offsetRad + mouthC,
    },
    {
      z: Number((C * 0.6).toFixed(2)),
      expectedFlutes: F,
      expectedSign: Math.sign(slope),
      expectedAngle: phaseAtZ(C * 0.6) + offsetRad + mouthC,
    },
    {
      z: Number((C * 0.85).toFixed(2)),
      expectedFlutes: F,
      expectedSign: Math.sign(slope),
      expectedAngle: phaseAtZ(C * 0.85) + offsetRad + mouthC,
    },
  ];
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);

  const witness: WitnessFn = (solids, { sliceStation }) => {
    const fails = [];
    const t = solids.tool_body.tris;
    for (const z of [0.1, 0.2, 0.25, 0.5, 0.75].map((f) => R * f)) {
      const s = sliceStation(t, z);
      if (s.flutes !== F) fails.push(`ball nose z=${z}: flutes ${s.flutes} != ${F} on hemisphere`);
      if (Math.abs(s.outerRadius - rBall(z)) > 0.06)
        fails.push(
          `ball nose z=${z}: outer ${s.outerRadius.toFixed(3)} != R-fit ${rBall(z).toFixed(3)}`,
        );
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
        {
          kind: 'arc',
          z0_mm: 0,
          z1_mm: R,
          center_z_mm: R,
          center_r_mm: 0,
          radius_mm: R,
          branch: 'outer',
        },
        { kind: 'line', z0_mm: R, z1_mm: C, r0_mm: R, r1_mm: R },
      ],
      z_range_mm: [0, C],
    },
    seating: [],
    phaseAtZ,
    witness,
    surface: {
      family: def.family,
      cuttingRadius: R,
      shankRadius: S / 2,
      coreRadius: kR,
      fluteCount: F,
      rotation: g.rotation,
      fluteOffsetRad: offsetRad,
      mouthCenterOffset: mouthC,
    },
  };
}
