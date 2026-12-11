import {
  fmt, matOf, flutePolygon, reliefPolygon, loftStations,
  fluteCutterSource, linearPhase, FLOFF_DEFAULT_DEG,
} from './spiral.mjs';

const TAU = Math.PI * 2;

function localMouthCenter(kR, r, rakeDeg, mouthWidth, dir) {
  const depth = r - kR;
  const floorY = Math.min(0.5, Math.max(0.15, 0.16 * depth));
  const rFloor = kR + Math.min(0.05, 0.1 * depth);
  const lead = floorY + (r - rFloor) * Math.tan((rakeDeg * Math.PI) / 180);
  const outer = 1.25 * r;
  const leadOuter = floorY + (outer - rFloor) * Math.tan((rakeDeg * Math.PI) / 180);
  let trailOuter = -(mouthWidth - leadOuter);
  if (trailOuter > -floorY - 0.2) trailOuter = -floorY - 0.2;
  const slope = (Math.abs(trailOuter) - floorY) / (outer - rFloor);
  const trail = floorY + (r - rFloor) * slope;
  return dir * ((Math.atan2(lead, r) - Math.atan2(trail, r)) / 2);
}

function generateCone(def, palette, opts = {}) {
  const { geometry: g, material: m } = def;
  const D = g.cutting_diameter, S = g.shank_diameter, L = g.overall_length, C = g.cutting_length;
  const F = g.flute_count, R = D / 2;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const offsetDeg = opts.fluteOffsetDeg ?? FLOFF_DEFAULT_DEG;
  const offsetRad = (offsetDeg * Math.PI) / 180;
  // Micro-helix (1.5deg total, within the 2deg straight tolerance): scaled
  // straight walls would meet the cone tangentially along their length and
  // fail the Boolean; a slight shear keeps every wall transverse.
  const { phaseAtZ, slopeAt } = linearPhase((dir * ((1.5 * Math.PI) / 180)) / C);
  const tipLen = g.tip_length;
  const tipR = g.tip_diameter / 2;
  const land = C - tipLen;

  const radiusAt = (z) => {
    if (z <= 0) return Math.max(tipR, 0.05);
    if (z < tipLen) return tipR + (R - tipR) * (z / tipLen);
    return R;
  };
  const kRFull = 0.6 * R;
  const mouthFull = 0.34 * ((TAU * R) / F);
  const baseFlute = flutePolygon({ kR: kRFull, R, rakeDeg: g.rake_angle, mouthWidth: mouthFull, dir });
  const baseBand = reliefPolygon({ R, leadMouth: baseFlute.leadMouth, dir });
  // Scale-invariant proportions: build once at full size, scale by r(z)/R.
  // (Fixed floor clamps would distort tiny tip stations.)
  const polyAt = (z) => {
    const s = radiusAt(z) / R;
    return baseFlute.points.map(([x, y]) => [x * s, y * s]);
  };
  const bandAt = (z) => {
    const s = radiusAt(z) / R;
    return baseBand.points.map(([x, y]) => [x * s, y * s]);
  };
  const mouthC = localMouthCenter(kRFull, R, g.rake_angle, mouthFull, dir);
  const taperLen = Math.min(1, 0.08 * C);
  const taper = { z0: C - taperLen, z1: C + 0.3 };
  const shiftMax = Math.max(0.4, S / 2 + 0.4 - 0.6 * R);
  const zStart = tipR > 0 ? -0.3 : 0.12;
  const stations = loftStations({ zStart, zEnd: taper.z1, slopeAt, breaks: [0, tipLen, taper.z0] });
  const lines = ['units("mm")'];
  const tipProfile = tipR > 0
    ? `[(0,0),(${fmt(tipR)},0),(${fmt(R)},${fmt(tipLen)}),(${fmt(R)},${fmt(C)})]`
    : `[(0,0),(${fmt(R)},${fmt(tipLen)}),(${fmt(R)},${fmt(C)})]`;
  lines.push(`_cone = revolve(${tipProfile}, segs=64) | ${matOf(palette, m.body)}`);
  lines.push(`_shank = cyl(${fmt(S / 2)}, ${fmt(L - C - 0.11)}, segs=64, z0=${fmt(C - 0.02)}) | ${matOf(palette, m.shank)}`);
  lines.push(`_shank_top = cone(${fmt(S / 2)}, ${fmt(S / 2 - 0.15)}, 0.15, z0=${fmt(L - 0.15)}) | ${matOf(palette, m.shank)}`);
  lines.push('_blank = _cone | add(_shank) | add(_shank_top)');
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
  if (tipR > 0) {
    // end grind wedges on the truncated flat
    const kR0 = 0.6 * tipR;
    const lead0 = 0.16 * (tipR - kR0) + (tipR - (kR0 + Math.min(0.05, 0.1 * (tipR - kR0)))) * Math.tan((g.rake_angle * Math.PI) / 180);
    const wx = tipR - kR0 + 0.8, wy = 1.2;
    lines.push(`_grind_0 = box(${fmt(wx)}, ${fmt(wy)}, 0.5, at=(${fmt(kR0 + 0.15 + wx / 2)},${fmt(dir * lead0 + dir * 0.25)},0.15)) | rot(0,0,${fmt(offsetDeg)}) | ${matOf(palette, m.cutting_edge)}`);
    for (let i = 1; i < F; i++) lines.push(`_grind_${i} = _grind_0 | rot(0,0,${fmt((360 * i) / F)})`);
    for (let i = 0; i < F; i++) pipe += ` | cut(_grind_${i})`;
  }
  pipe += ' | smooth(angle=30) | unwrap(angle=45, margin=0.02)';
  lines.push(`tool_body = ${pipe}`);

  const mid = tipLen * 0.5;
  const sections = [
    { z: Number(mid.toFixed(2)), expectedFlutes: F, expectedSign: 0, expectedOuter: Number(radiusAt(mid).toFixed(3)), expectedFloor: Number((0.6 * radiusAt(mid)).toFixed(3)), expectedAngle: phaseAtZ(mid) + offsetRad + mouthC },
  ];
  if (land > 0.5) {
    const zl = Number((tipLen + land * 0.5).toFixed(2));
    sections.push({ z: zl, expectedFlutes: F, expectedSign: 0, expectedOuter: R, expectedFloor: Number((0.6 * R).toFixed(3)), expectedAngle: phaseAtZ(zl) + offsetRad + mouthC });
  }
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);

  const witness = (solids, { sliceStation }) => {
    const fails = [];
    const t = solids.tool_body.tris;
    const z1 = tipLen * 0.3, z2 = tipLen * 0.7;
    const r1 = sliceStation(t, z1).outerRadius, r2 = sliceStation(t, z2).outerRadius;
    const half = Math.atan2(r2 - r1, z2 - z1);
    const included = (2 * half * 180) / Math.PI;
    if (Math.abs(included - g.tip_angle) > 4) fails.push(`cone included angle ${included.toFixed(1)} != ${g.tip_angle}`);
    if (tipR > 0) {
      const flat = t.some((tri) => tri.some((v) => v[2] < 0.05 && Math.hypot(v[0], v[1]) < tipR));
      if (!flat) fails.push('truncated tip has no flat end remnant');
    } else if (!t.some((tri) => tri.some((v) => v[2] < 0.15 && Math.hypot(v[0], v[1]) < 0.2))) {
      fails.push('sharp tip has no apex');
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
        { kind: 'line', z0_mm: 0, z1_mm: tipLen, r0_mm: tipR, r1_mm: R },
        { kind: 'line', z0_mm: tipLen, z1_mm: C, r0_mm: R, r1_mm: R },
      ],
      z_range_mm: [0, C],
    },
    seating: [],
    phaseAtZ,
    witness,
    surface: { family: def.family, cuttingRadius: R, shankRadius: S / 2, coreRadius: 0.6 * R, fluteCount: F, rotation: g.rotation, fluteOffsetRad: offsetRad, mouthCenterOffset: mouthC },
  };
}

export function generateProfile(def, palette, opts = {}) {
  if (['countersink_cutter', 'v_groove_cutter', 'chamfer_cutter'].includes(def.family)) {
    return generateCone(def, palette, opts);
  }
  if (P2[def.family]) return generateProfiled(def, palette, opts, P2[def.family](def.geometry));
  throw new Error(`profile family not implemented yet: ${def.family}`);
}

// ---- P2 revolved-profile tools: revolve the analytic envelope, cut
// profile-following pockets (scaled reference polygon + 1.5deg micro-helix
// so no wall runs tangent to a slanted surface).
function generateProfiled(def, palette, opts, cfg) {
  const { geometry: g, material: m } = def;
  const S = g.shank_diameter, L = g.overall_length, C = g.cutting_length;
  const F = g.flute_count;
  const Rmax = cfg.rmax;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const offsetDeg = opts.fluteOffsetDeg ?? FLOFF_DEFAULT_DEG;
  const offsetRad = (offsetDeg * Math.PI) / 180;
  const zStart = -0.3;
  const fluteTop = cfg.fluteTop;
  const { phaseAtZ, slopeAt } = linearPhase((dir * ((1.5 * Math.PI) / 180)) / (fluteTop - zStart));
  const rAt = (z) => (z <= 0 ? cfg.r(0) : cfg.r(Math.min(z, fluteTop)));

  const kRFull = 0.6 * Rmax;
  const mouthFull = 0.34 * ((TAU * Rmax) / F);
  const baseFlute = flutePolygon({ kR: kRFull, R: Rmax, rakeDeg: g.rake_angle, mouthWidth: mouthFull, dir });
  const baseBand = reliefPolygon({ R: Rmax, leadMouth: baseFlute.leadMouth, dir });
  const polyAt = (z) => {
    if (cfg.fullSection) return baseFlute.points;
    const s = rAt(z) / Rmax;
    return baseFlute.points.map(([x, y]) => [x * s, y * s]);
  };
  const bandAt = (z) => {
    const s = rAt(z) / Rmax;
    return baseBand.points.map(([x, y]) => [x * s, y * s]);
  };
  const mouthC = localMouthCenter(kRFull, Rmax, g.rake_angle, mouthFull, dir);

  const taperLen = Math.min(1, 0.08 * (fluteTop - zStart));
  const taper = cfg.taper ?? { z0: fluteTop - taperLen, z1: fluteTop + 0.3 };
  const shiftMax = cfg.shiftMax ?? Math.max(0.4, cfg.rAbove + 0.3 - 0.6 * cfg.r(fluteTop));
  const stations = loftStations({ zStart, zEnd: taper.z1, slopeAt, breaks: [0, ...cfg.breaks, taper.z0] });

  const lines = ['units("mm")'];
  lines.push(`_prof = ${cfg.blankExpr ?? `revolve([${cfg.revolve}], segs=96)`} | ${matOf(palette, m.body)}`);
  lines.push(`_shank = cyl(${fmt(S / 2)}, ${fmt(L - C - 0.11)}, segs=64, z0=${fmt(C - 0.02)}) | ${matOf(palette, m.shank)}`);
  lines.push(`_shank_top = cone(${fmt(S / 2)}, ${fmt(S / 2 - 0.15)}, 0.15, z0=${fmt(L - 0.15)}) | ${matOf(palette, m.shank)}`);
  lines.push('_blank = _prof | add(_shank) | add(_shank_top)');
  lines.push(fluteCutterSource({ name: '_flute_0', stations, polyAt, taper, shiftMax, phaseAtZ, offsetRad, mat: matOf(palette, m.flute) }));
  // Bands end blind just below the flute runout (thin steps must not cross
  // top faces/corners where they sliver; flutes carry the runout instead).
  // Curved profiles may omit them: the shallow strip grazes flute walls.
  const useBands = cfg.bands !== false;
  const bandStations = stations.filter((z) => z <= fluteTop - 0.2);
  if (useBands) lines.push(fluteCutterSource({ name: '_band_0', stations: bandStations, polyAt: bandAt, taper, shiftMax, phaseAtZ, offsetRad, mat: matOf(palette, m.cutting_edge) }));
  for (let i = 1; i < F; i++) {
    const deg = fmt((360 * i) / F);
    lines.push(`_flute_${i} = _flute_0 | rot(0,0,${deg})`);
    if (useBands) lines.push(`_band_${i} = _band_0 | rot(0,0,${deg})`);
  }
  let pipe = '_blank';
  for (let i = 0; i < F; i++) pipe += ` | cut(_flute_${i})`;
  if (useBands) for (let i = 0; i < F; i++) pipe += ` | cut(_band_${i})`;
  const tipR = cfg.tipR;
  if (tipR > 0) {
    const kR0 = 0.6 * tipR;
    const lead0 = 0.16 * (tipR - kR0) + (tipR - (kR0 + Math.min(0.05, 0.1 * (tipR - kR0)))) * Math.tan((g.rake_angle * Math.PI) / 180);
    const wx = tipR - kR0 + 0.8, wy = 1.2;
    lines.push(`_grind_0 = box(${fmt(wx)}, ${fmt(wy)}, 0.5, at=(${fmt(kR0 + 0.15 + wx / 2)},${fmt(dir * lead0 + dir * 0.25)},0.15)) | rot(0,0,${fmt(offsetDeg)}) | ${matOf(palette, m.cutting_edge)}`);
    for (let i = 1; i < F; i++) lines.push(`_grind_${i} = _grind_0 | rot(0,0,${fmt((360 * i) / F)})`);
    for (let i = 0; i < F; i++) pipe += ` | cut(_grind_${i})`;
  }
  pipe += ' | smooth(angle=30) | unwrap(angle=45, margin=0.02)';
  lines.push(`tool_body = ${pipe}`);

  const sections = cfg.sections.map((s) => ({ ...s, expectedAngle: phaseAtZ(s.z) + offsetRad + mouthC }));
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);
  return {
    source: lines.join('\n') + '\n',
    parts: ['tool_body'],
    sections,
    cuttingProfile: cfg.cuttingProfile,
    seating: [],
    phaseAtZ,
    witness: cfg.witness,
    surface: { family: def.family, cuttingRadius: Rmax, shankRadius: S / 2, coreRadius: 0.6 * Rmax, fluteCount: F, rotation: g.rotation, fluteOffsetRad: offsetRad, mouthCenterOffset: mouthC },
  };
}

const P2 = {
  roundover_cutter(g) {
    const Rp = g.profile_radius;
    const rmax = g.tip_diameter / 2 + Rp;
    const r = (z) => (z <= 0 ? g.tip_diameter / 2 : z < Rp ? rmax - Math.sqrt(Rp * Rp - z * z) : rmax);
    return {
      rmax, fluteTop: g.cutting_length, r, tipR: g.tip_diameter / 2, rAbove: g.shank_diameter / 2,
      breaks: [Rp],
      // Torus tube (major=rmax, minor=Rp) cut from the blank cylinder leaves the exact toroidal scoop; tags carry into STEP.
      blankExpr: `cyl(${fmt(rmax)}, ${fmt(g.cutting_length)}, segs=96, z0=0) | cut(torus(${fmt(rmax)}, ${fmt(Rp)}, segs=96, segments=48))`,
      sections: (() => {
        const za = Rp * 0.5, zb = Rp + (g.cutting_length - Rp) * 0.5;
        const r3 = (v) => Number(v.toFixed(3));
        return [
          { z: za, expectedFlutes: g.flute_count, expectedSign: 0, expectedOuter: r3(r(za)), expectedFloor: r3(0.6 * r(za)) },
          { z: zb, expectedFlutes: g.flute_count, expectedSign: 0, expectedOuter: r3(r(zb)), expectedFloor: r3(0.6 * r(zb)) },
        ];
      })(),
      cuttingProfile: {
        kind: 'revolved_profile',
        profile: [
          { kind: 'arc', z0_mm: 0, z1_mm: Rp, center_z_mm: 0, center_r_mm: rmax, radius_mm: Rp, branch: 'inner' },
          { kind: 'line', z0_mm: Rp, z1_mm: g.cutting_length, r0_mm: rmax, r1_mm: rmax },
        ],
        z_range_mm: [0, g.cutting_length],
      },
      witness: (solids, { sliceStation }) => {
        const fails = [];
        const t = solids.tool_body.tris;
        for (const z of [0.25, 0.5, 0.75].map((f) => Rp * f)) {
          const s = sliceStation(t, z);
          const expect = rmax - Math.sqrt(Rp * Rp - z * z);
          if (s.flutes !== g.flute_count) fails.push(`roundover z=${z}: flutes ${s.flutes} != ${g.flute_count}`);
          if (Math.abs(s.outerRadius - expect) > 0.06) fails.push(`roundover z=${z}: outer ${s.outerRadius.toFixed(3)} != R-fit ${expect.toFixed(3)}`);
        }
        // tangent to the minor wall at entry, radial tangent at the arc end
        // (which meets the axial land in an intentional corner)
        if (Math.abs(sliceStation(t, 0.2).outerRadius - g.tip_diameter / 2) > 0.05) fails.push('roundover: arc not tangent at minor entry');
        if (rmax - sliceStation(t, Rp - 0.2).outerRadius < 0.3) fails.push('roundover: arc end not climbing radially');
        return fails;
      },
    };
  },
  dovetail_cutter(g) {
    const R = g.cutting_diameter / 2, nR = g.neck_diameter / 2, Fh = g.flare_height;
    const r = (z) => (z <= 0 ? R : z < Fh ? R - ((R - nR) * z) / Fh : nR);
    return {
      rmax: R, fluteTop: Fh, r, tipR: R, rAbove: nR,
      breaks: [Fh], revolve: `(0,0),(${fmt(R)},0),(${fmt(nR)},${fmt(Fh)}),(${fmt(nR)},${fmt(g.cutting_length)})`,
      sections: (() => {
        const r3 = (v) => Number(v.toFixed(3));
        return [0.5, 0.875].map((f) => {
          const z = Fh * f;
          return { z, expectedFlutes: g.flute_count, expectedSign: 0, expectedOuter: r3(r(z)), expectedFloor: r3(0.6 * r(z)) };
        });
      })(),
      cuttingProfile: {
        kind: 'revolved_profile',
        profile: [
          { kind: 'line', z0_mm: 0, z1_mm: Fh, r0_mm: R, r1_mm: nR },
          { kind: 'line', z0_mm: Fh, z1_mm: g.cutting_length, r0_mm: nR, r1_mm: nR },
        ],
        z_range_mm: [0, g.cutting_length],
      },
      witness: (solids, { sliceStation }) => {
        const fails = [];
        const t = solids.tool_body.tris;
        const lo = sliceStation(t, Fh * 0.125).outerRadius, hi = sliceStation(t, Fh * 0.875).outerRadius;
        if (Math.abs((lo - hi) - (r(Fh * 0.125) - r(Fh * 0.875))) > 0.15) fails.push(`dovetail flare ${lo.toFixed(2)}->${hi.toFixed(2)} off slope`);
        const neck = sliceStation(t, Fh + (g.cutting_length - Fh) * 0.5);
        if (neck.flutes !== 0 || Math.abs(neck.outerRadius - nR) > 0.05) fails.push('dovetail neck section wrong');
        return fails;
      },
    };
  },
  t_slot_cutter(g) {
    const R = g.cutting_diameter / 2, nR = g.neck_diameter / 2, Hh = g.cutting_head_height;
    const r = (z) => (z < Hh ? R : nR);
    return {
      // One outward-opening flute per tooth through both disc faces; no
      // neck scaling, no runout slide inside the disc, no band/grind extras.
      rmax: R, fluteTop: Hh + 0.1, r, tipR: 0, rAbove: nR, bands: false, fullSection: true,
      taper: { z0: Hh + 0.1, z1: Hh + 0.5 }, shiftMax: (R - 0.6 * R) + 1,
      breaks: [Hh], revolve: `(0,0),(${fmt(R)},0),(${fmt(R)},${fmt(Hh)}),(${fmt(nR)},${fmt(Hh)}),(${fmt(nR)},${fmt(g.cutting_length)})`,
      sections: [
        { z: Hh * 0.5, expectedFlutes: g.flute_count, expectedSign: 0, expectedOuter: R, expectedFloor: 0.6 * R },
        { z: Hh * 0.8, expectedFlutes: g.flute_count, expectedSign: 0, expectedOuter: R, expectedFloor: 0.6 * R },
      ],
      cuttingProfile: {
        kind: 'revolved_profile',
        profile: [
          { kind: 'line', z0_mm: 0, z1_mm: Hh, r0_mm: R, r1_mm: R },
        ],
        z_range_mm: [0, Hh],
      },
      witness: (solids, { sliceStation }) => {
        const fails = [];
        const t = solids.tool_body.tris;
        const neck = sliceStation(t, Hh + (g.cutting_length - Hh) * 0.5);
        if (neck.flutes !== 0 || Math.abs(neck.outerRadius - nR) > 0.05) fails.push('t-slot neck section wrong');
        if (Math.abs(sliceStation(t, Hh * 0.5).outerRadius - R) > 0.05) fails.push('t-slot disc section wrong');
        return fails;
      },
    };
  },
  finger_pull_cutter(g) {
    const Rp = g.profile_radius, tipR = g.tip_diameter / 2, nR = g.neck_diameter / 2;
    const rmax = tipR + Rp;
    const shZ = g.cutting_length - g.neck_length;
    // Lower bulb: quarter circle, tangent to the flat bottom and axial at max.
    const CB = [tipR, Rp];
    // Upper lobe: two equal tangent fillets + straight between, axial at both
    // ends. Solved: dz*sin(a) + (2*R2-dr)*cos(a) = 2*R2 on [0,pi/2].
    const dr = rmax - nR, dz = shZ - Rp;
    const R2 = 0.25 * Math.min(dr, dz);
    let lo = 0, hi = Math.PI / 2;
    const f = (a) => dz * Math.sin(a) + (2 * R2 - dr) * Math.cos(a) - 2 * R2;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (f(mid) < 0) lo = mid; else hi = mid; }
    const a = (lo + hi) / 2;
    const C1 = [rmax - R2, Rp], C2 = [nR + R2, shZ];
    const E1 = [C1[0] + R2 * Math.cos(a), C1[1] + R2 * Math.sin(a)];
    const E2 = [C2[0] - R2 * Math.cos(a), C2[1] - R2 * Math.sin(a)];
    const r = (z) => {
      if (z <= 0) return tipR;
      if (z < Rp) return CB[0] + Math.sqrt(Math.max(0, Rp * Rp - (Rp - z) * (Rp - z)));
      if (z < E1[1]) { const th = Math.asin(Math.min(1, (z - C1[1]) / R2)); return C1[0] + R2 * Math.cos(th); }
      if (z < E2[1]) return E1[0] + (E2[0] - E1[0]) * ((z - E1[1]) / (E2[1] - E1[1]));
      if (z < shZ) { const u = Math.asin(Math.max(-1, Math.min(1, (z - C2[1]) / R2))); return C2[0] - R2 * Math.cos(u); }
      return nR;
    };
    const step = (7.5 * Math.PI) / 180;
    const pts = ['(0,0)', `(${fmt(tipR)},0)`];
    const nBulb = Math.ceil((Math.PI / 2) / step);
    for (let i = 1; i <= nBulb; i++) {
      const th = -Math.PI / 2 + ((Math.PI / 2) * i) / nBulb;
      pts.push(`(${fmt(CB[0] + Rp * Math.cos(th))},${fmt(CB[1] + Rp * Math.sin(th))})`);
    }
    const nA = Math.ceil(a / step);
    for (let i = 1; i <= nA; i++) {
      const th = (a * i) / nA;
      pts.push(`(${fmt(C1[0] + R2 * Math.cos(th))},${fmt(C1[1] + R2 * Math.sin(th))})`);
    }
    pts.push(`(${fmt(E2[0])},${fmt(E2[1])})`);
    for (let i = 1; i <= nA; i++) {
      const th = Math.PI + a - (a * i) / nA;
      pts.push(`(${fmt(C2[0] + R2 * Math.cos(th))},${fmt(C2[1] + R2 * Math.sin(th))})`);
    }
    pts.push(`(${fmt(nR)},${fmt(g.cutting_length)})`);
    const r3 = (v) => Number(v.toFixed(3));
    const zMid = (E1[1] + E2[1]) / 2;
    return {
      rmax, fluteTop: shZ, r, tipR, rAbove: nR, bands: false,
      breaks: [Rp, E1[1], E2[1]], revolve: pts.join(','),
      sections: [
        { z: r3(Rp / 2), expectedFlutes: g.flute_count, expectedSign: 0, expectedOuter: r3(r(Rp / 2)), expectedFloor: r3(0.6 * r(Rp / 2)) },
        { z: r3(Rp), expectedFlutes: g.flute_count, expectedSign: 0, expectedOuter: r3(rmax), expectedFloor: r3(0.6 * rmax) },
        { z: r3(zMid), expectedFlutes: g.flute_count, expectedSign: 0, expectedOuter: r3(r(zMid)), expectedFloor: r3(0.6 * r(zMid)) },
      ],
      cuttingProfile: {
        kind: 'revolved_profile',
        profile: [
          { kind: 'arc', z0_mm: 0, z1_mm: Rp, center_z_mm: Rp, center_r_mm: tipR, radius_mm: Rp, branch: 'outer' },
          { kind: 'arc', z0_mm: Rp, z1_mm: r3(E1[1]), center_z_mm: Rp, center_r_mm: r3(C1[0]), radius_mm: r3(R2), branch: 'outer' },
          { kind: 'line', z0_mm: r3(E1[1]), z1_mm: r3(E2[1]), r0_mm: r3(E1[0]), r1_mm: r3(E2[0]) },
          { kind: 'arc', z0_mm: r3(E2[1]), z1_mm: shZ, center_z_mm: shZ, center_r_mm: r3(C2[0]), radius_mm: r3(R2), branch: 'inner' },
        ],
        z_range_mm: [0, shZ],
      },
      witness: (solids, { sliceStation }) => {
        const fails = [];
        const t = solids.tool_body.tris;
        for (const z of [Rp / 2, Rp - 0.3, Rp, Rp + 0.3, E1[1] - 0.2, E1[1] + 0.2, zMid, E2[1] - 0.2, E2[1] + 0.2]) {
          const s = sliceStation(t, r3(z));
          if (s.flutes !== g.flute_count) fails.push(`finger-pull z=${r3(z)}: flutes ${s.flutes} != ${g.flute_count}`);
          if (Math.abs(s.outerRadius - r3(r(z))) > 0.08) fails.push(`finger-pull z=${r3(z)}: outer ${s.outerRadius.toFixed(2)} != ${r3(r(z))}`);
        }
        if (!(Rp < shZ / 2)) fails.push('finger-pull: bulb max not below mid-head');
        const neck = sliceStation(t, shZ + (g.cutting_length - shZ) * 0.5);
        if (neck.flutes !== 0 || Math.abs(neck.outerRadius - nR) > 0.05) fails.push('finger-pull neck section wrong');
        return fails;
      },
    };
  },
};
