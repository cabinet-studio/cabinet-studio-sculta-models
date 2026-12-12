import { fmt, loftStations, matOf, scanVerts, shankLines } from '../../shared/dsl.ts';
import type {
  CuttingBand,
  GeneratedSection,
  GenerateOpts,
  Palette,
  ToolDef,
  ToolGenerated,
  WitnessFn,
} from '../../shared/types.ts';

// Saw plate derivation shared with definition validation (flange clearance).
export const SAW_PLATE_INSET_MM = 1; // plateR = R - inset
export const SAW_GULLET_DEPTH_MM = 5; // gulletR = plateR - depth

export function generatePcd(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  void opts;
  const { geometry: g, material: m } = def;
  const D = g.cutting_diameter,
    S = g.shank_diameter,
    L = g.overall_length,
    C = g.cutting_length;
  const R = D / 2;
  const n = g.insert_count,
    rows = g.insert_rows;
  const perRow = n / rows;
  const rowH = C / rows;
  const insH = 0.55 * rowH;
  const bodyR = R - 0.8;
  // insert footprint: radial 2.5 (tip at R), tangential 3.0
  const iLen = 2.5,
    iWid = 3.0;

  const lines = ['units("mm")'];
  lines.push(`_body = cyl(${fmt(bodyR)}, ${fmt(C)}, segs=96, z0=0) | ${matOf(palette, m.body)}`);
  shankLines(lines, S, C, L, matOf(palette, m.shank));
  const parts = ['tool_body'];
  const seating: [string, string][] = [];
  let pipe = '_body | add(_shank) | add(_shank_top)';
  let k = 0;
  for (let row = 0; row < rows; row++) {
    const zc = rowH * (row + 0.5);
    for (let i = 0; i < perRow; i++) {
      k++;
      const ang = (360 * i) / perRow + row * (360 / perRow / 6);
      const outerX = Math.sqrt(R * R - (iWid / 2) * (iWid / 2)); // corners exactly on D
      const cx = outerX - iLen / 2;
      const seatX = cx - iLen / 2;
      // pocket: seat on inner wall, clearance around other faces
      lines.push(
        `_pok_${k} = box(${fmt(R + 0.3 - seatX)}, ${fmt(iWid + 0.4)}, ${fmt(insH + 0.2)}, at=(${fmt((seatX + R + 0.3) / 2)},0,${fmt(zc)})) | rot(0,0,${fmt(ang)}) | ${matOf(palette, m.flute)}`,
      );
      // leading clearance ahead of the insert (+tangent side)
      lines.push(
        `_clr_${k} = box(${fmt(R + 0.3 - seatX)}, 2.6, ${fmt(insH + 0.2)}, at=(${fmt((seatX + R + 0.3) / 2)},${fmt(iWid / 2 + 1.1)},${fmt(zc)})) | rot(0,0,${fmt(ang)}) | ${matOf(palette, m.flute)}`,
      );
      pipe += ` | cut(_pok_${k}) | cut(_clr_${k})`;
      const name = `insert_${String(k).padStart(2, '0')}`;
      parts.push(name);
      seating.push(['tool_body', name]);
      lines.push(
        `_ins_${k} = box(${fmt(iLen)}, ${fmt(iWid)}, ${fmt(insH)}, at=(${fmt(cx)},0,${fmt(zc)})) | rot(0,0,${fmt(ang)}) | ${matOf(palette, m.insert)}`,
      );
      lines.push(
        `_hone_${k} = box(1.2, 0.8, ${fmt(insH + 0.4)}, at=(${fmt(outerX - 1.0)},${fmt(iWid / 2 + 0.1)},${fmt(zc)})) | rot(0,0,${fmt(ang)}) | ${matOf(palette, m.cutting_edge)}`,
      );
      lines.push(
        `${name} = _ins_${k} | cut(_hone_${k}) | smooth(angle=30) | unwrap(angle=45, margin=0.02)`,
      );
    }
  }
  lines.push(`tool_body = ${pipe} | smooth(angle=30) | unwrap(angle=45, margin=0.02)`);
  const sections: GeneratedSection[] = [];
  for (let row = 0; row < rows; row++) {
    sections.push({
      z: Number((rowH * (row + 0.5)).toFixed(2)),
      expectedFlutes: perRow,
      expectedSign: 0,
      expectedOuter: bodyR,
    });
  }
  for (const s of sections) lines.push(`section(tool_body, ${fmt(s.z)})`);

  const witness: WitnessFn = (solids) => {
    const fails = [];
    for (let i = 1; i <= n; i++) {
      const name = `insert_${String(i).padStart(2, '0')}`;
      const w = solids[name]?.tris || [];
      if (!w.length) {
        fails.push(`pcd: ${name} missing`);
        continue;
      }
      const vs = w.flat();
      const tip = Math.max(...vs.map((v) => Math.hypot(v[0], v[1])));
      if (Math.abs(tip - R) > 0.05) fails.push(`pcd: ${name} tip ${tip.toFixed(3)} != R ${R}`);
      // axial interval matches the row band from row constants
      const row = Math.floor((i - 1) / perRow),
        j = (i - 1) % perRow;
      const zc = rowH * (row + 0.5);
      const zs = vs.map((v) => v[2]);
      if (
        Math.abs(Math.min(...zs) - (zc - insH / 2)) > 0.06 ||
        Math.abs(Math.max(...zs) - (zc + insH / 2)) > 0.06
      ) {
        fails.push(
          `pcd: ${name} span != row interval [${(zc - insH / 2).toFixed(2)},${(zc + insH / 2).toFixed(2)}]`,
        );
      }
      // seat angle matches the staggered row layout (from symmetric tip corners)
      const expect = (((360 * j) / perRow + row * (360 / perRow / 6)) * Math.PI) / 180;
      const corners = vs.filter((v) => Math.hypot(v[0], v[1]) > R - 0.05);
      if (corners.length < 2) fails.push(`pcd: ${name} tip corners missing`);
      else {
        let sx = 0,
          sy = 0;
        for (const v of corners) {
          const d = Math.atan2(v[1], v[0]) - expect;
          sx += Math.cos(d);
          sy += Math.sin(d);
        }
        const dAng = Math.atan2(sy / corners.length, sx / corners.length);
        if (Math.abs(dAng) > (5 * Math.PI) / 180)
          fails.push(`pcd: ${name} seat angle off by ${((dAng * 180) / Math.PI).toFixed(1)}deg`);
      }
    }
    // stagger: inserts cluster into `rows` z-levels with `perRow` seats each
    const zc = [];
    for (let i = 1; i <= n; i++) {
      const w = solids[`insert_${String(i).padStart(2, '0')}`]?.tris || [];
      const vs = w.flat();
      zc.push(vs.reduce((a, v) => a + v[2] / vs.length, 0));
    }
    zc.sort((a, b) => a - b);
    for (let r = 0; r < rows; r++) {
      const group = zc.slice(r * perRow, (r + 1) * perRow);
      if (Math.max(...group) - Math.min(...group) > 0.05) fails.push('pcd: row seats not level');
      if (r > 0 && group[0] - zc[r * perRow - 1] < rowH * 0.5)
        fails.push('pcd: rows not staggered in z');
    }
    return fails;
  };
  const bands: CuttingBand[] = [];
  for (let row = 0; row < rows; row++) {
    const zc = rowH * (row + 0.5);
    bands.push({
      z_range_mm: [zc - insH / 2, zc + insH / 2],
      inner_radius_mm: 0,
      outer_radius_mm: R,
      role: 'insert_row',
    });
  }
  return {
    source: lines.join('\n') + '\n',
    parts,
    sections,
    cuttingProfile: {
      kind: 'radial_bands',
      bands,
      z_range_mm: [bands[0].z_range_mm[0], bands[bands.length - 1].z_range_mm[1]],
    },
    seating,
    phaseAtZ: null,
    witness,
    rows: { perRow, rowH, insH },
    surface: {
      family: def.family,
      cuttingRadius: R,
      shankRadius: S / 2,
      coreRadius: bodyR,
      fluteCount: perRow,
      rotation: g.rotation,
      fluteOffsetRad: 0,
      mouthCenterOffset: 0,
    },
  };
}

export function generateSurfacing(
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
  const iw = g.insert_width,
    ith = g.insert_thickness,
    sd = g.screw_diameter;
  const rIn = D / 4,
    rOut = R; // pocket radial span
  const rMid = (rIn + rOut) / 2;
  const lift = Math.min(0.3, ith / 4); // support clears the cutting plane

  const lines = ['units("mm")'];
  lines.push(
    `_head = cyl(${fmt(R)}, ${fmt(Hhead - lift)}, segs=96, z0=${fmt(lift)}) | ${matOf(palette, m.body)}`,
  );
  shankLines(lines, S, Hhead, L, matOf(palette, m.shank));
  const parts = ['tool_body'];
  const seating: [string, string][] = [];
  let pipe = '_head | add(_shank) | add(_shank_top)';
  for (let i = 0; i < 3; i++) {
    const a = i * 120;
    // pocket opens at the low face; floor at z=ith seats the insert
    lines.push(
      `_pok_${i} = box(${fmt(rOut - rIn + 0.7)}, ${fmt(iw + 0.2)}, ${fmt(ith)}, at=(${fmt((rIn + rOut + 0.6) / 2 - 0.05)},0,${fmt(ith / 2)})) | rot(0,0,${a}) | ${matOf(palette, m.flute)}`,
    );
    // screw hole + counterbore from the head top
    lines.push(
      `_hole_${i} = cyl(${fmt(sd / 2 + 0.05)}, ${fmt(Hhead - ith + 0.1)}, segs=32, z0=${fmt(ith - 0.05)}) | move(${fmt(rMid)},0,0) | rot(0,0,${a}) | ${matOf(palette, m.flute)}`,
    );
    lines.push(
      `_cbore_${i} = cyl(${fmt(sd / 2 + 1.1)}, 1.6, segs=32, z0=${fmt(Hhead - 1.5)}) | move(${fmt(rMid)},0,0) | rot(0,0,${a}) | ${matOf(palette, m.flute)}`,
    );
    pipe += ` | cut(_pok_${i}) | cut(_hole_${i}) | cut(_cbore_${i})`;
    const wing = `_wing_${i}`;
    const oFace = Math.sqrt(R * R - (iw / 2) * (iw / 2)); // corners exactly on D
    lines.push(
      `${wing} = box(${fmt(oFace - rIn)}, ${fmt(iw)}, ${fmt(ith)}, at=(${fmt((rIn + oFace) / 2)},0,${fmt(ith / 2)})) | rot(0,0,${a}) | ${matOf(palette, m.insert)}`,
    );
    lines.push(
      `_rel_${i} = box(2.0, ${fmt(iw + 0.6)}, 1.0, at=(${fmt(oFace - 2.7)},${fmt(dir * (iw / 2 + 0.1))},0.4)) | rot(0,0,${a}) | ${matOf(palette, m.cutting_edge)}`,
    );
    const iname = `insert_0${i + 1}`;
    parts.push(iname);
    seating.push(['tool_body', iname]);
    lines.push(
      `${iname} = ${wing} | cut(_rel_${i}) | smooth(angle=30) | unwrap(angle=45, margin=0.02)`,
    );
    // screw: shaft end seats on insert top, head seats in counterbore
    const sname = `screw_0${i + 1}`;
    parts.push(sname);
    seating.push([iname, sname], ['tool_body', sname]);
    lines.push(
      `_shaft_${i} = cyl(${fmt(sd / 2)}, ${fmt(Hhead - 1.5 - ith + 0.1)}, segs=32, z0=${fmt(ith)}) | move(${fmt(rMid)},0,0) | rot(0,0,${a}) | ${matOf(palette, m.screw)}`,
    );
    lines.push(
      `_shead_${i} = cyl(${fmt(sd / 2 + 1)}, 1.2, segs=32, z0=${fmt(Hhead - 1.5)}) | move(${fmt(rMid)},0,0) | rot(0,0,${a}) | ${matOf(palette, m.screw)}`,
    );
    lines.push(
      `_drive_${i} = box(2.2, 0.9, 0.9, at=(${fmt(rMid)},0,${fmt(Hhead - 0.7)})) | rot(0,0,${a}) | ${matOf(palette, m.screw)}`,
    );
    lines.push(
      `${sname} = _shaft_${i} | add(_shead_${i}) | cut(_drive_${i}) | smooth(angle=30) | unwrap(angle=45, margin=0.02)`,
    );
  }
  lines.push(`tool_body = ${pipe} | smooth(angle=30) | unwrap(angle=45, margin=0.02)`);
  const sections = [{ z: 1.0, expectedFlutes: 3, expectedSign: 0, expectedOuter: R }];
  lines.push('section(tool_body, 1.0)');

  const witness: WitnessFn = (solids, { auditSolid }) => {
    const fails = [];
    const t = solids.tool_body.tris;
    const bodyMin = Math.min(...t.flat().map((v) => v[2]));
    if (Math.abs(bodyMin - lift) > 0.05)
      fails.push(`surfacing: body clears z=0 by ${bodyMin.toFixed(2)}, expected lift ${lift}`);
    for (let i = 1; i <= 3; i++) {
      const w = solids[`insert_0${i}`]?.tris || [];
      if (!w.length) {
        fails.push(`surfacing: insert_0${i} missing`);
        continue;
      }
      if (Math.abs(Math.min(...w.flat().map((v) => v[2])) - 0) > 0.01)
        fails.push(`surfacing: insert_0${i} not flush with cutting plane`);
      const corner = Math.max(
        ...w
          .flat()
          .filter((v) => v[2] < 0.05)
          .map((v) => Math.hypot(v[0], v[1])),
      );
      if (Math.abs(corner - R) > 0.05)
        fails.push(`surfacing: insert_0${i} corner ${corner.toFixed(3)} != R ${R}`);
      const s = solids[`screw_0${i}`]?.tris || [];
      if (!s.length) {
        fails.push(`surfacing: screw_0${i} missing`);
        continue;
      }
      if (Math.min(...s.flat().map((v) => v[2])) < 0.5)
        fails.push(`surfacing: screw_0${i} intrudes on cutting plane`);
    }
    // each screw axis is a through-tunnel (pocket + hole + counterbore)
    if (auditSolid(t).eulerGenus !== 3) fails.push('surfacing: body genus != 3 screw tunnels');
    return fails;
  };
  return {
    source: lines.join('\n') + '\n',
    parts,
    sections,
    cuttingProfile: {
      kind: 'radial_bands',
      bands: [
        { z_range_mm: [0, 0], inner_radius_mm: rIn, outer_radius_mm: R, role: 'bottom_face' },
      ],
      z_range_mm: [0, 0],
    },
    seating,
    phaseAtZ: null,
    witness,
    genus: { tool_body: 3 },
    surface: {
      family: def.family,
      cuttingRadius: R,
      shankRadius: S / 2,
      coreRadius: R * 0.5,
      fluteCount: 3,
      rotation: g.rotation,
      fluteOffsetRad: 0,
      mouthCenterOffset: 0,
    },
  };
}

export function generateIndexed(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  if (def.family === 'pcd_diamond_cutter') return generatePcd(def, palette, opts);
  if (def.family === 'surfacing_cutter') return generateSurfacing(def, palette, opts);
  if (def.family === 'grooving_saw_blade') return generateSaw(def, palette, opts);
  throw new Error(`indexed family not implemented yet: ${def.family}`);
}

export function generateSaw(
  def: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  void opts;
  const { geometry: g, material: m } = def;
  const D = g.cutting_diameter,
    R = D / 2;
  const boreR = g.bore_diameter / 2,
    plate = g.plate_thickness,
    kerf = g.kerf;
  const N = g.insert_count;
  const pitch = (2 * Math.PI) / N;
  const plateR = R - SAW_PLATE_INSET_MM;
  const gulletR = plateR - SAW_GULLET_DEPTH_MM;
  const dir = g.rotation === 'cw' ? 1 : -1;
  const rake = (g.rake_angle * Math.PI) / 180,
    relief = (g.relief_angle * Math.PI) / 180;

  // Plate outline per tooth pitch (local frame, CCW for cw): gullet bottom,
  // raked leading rise, tip shoulder flat, relieved trailing fall. CCW builds
  // the same profile with signed offsets, then reverses traversal to stay CCW.
  const outline = [];
  for (let i = 0; i < N; i++) {
    const a = dir * i * pitch;
    const pts = [
      [gulletR, a + dir * 0.06 * pitch],
      [gulletR, a + dir * 0.3 * pitch],
      [plateR - 1.2, a + dir * 0.4 * pitch - dir * rake * 0.35],
      [plateR, a + dir * 0.46 * pitch],
      [plateR, a + dir * 0.8 * pitch],
      [plateR - 0.8, a + dir * 0.86 * pitch + dir * relief * 0.3],
      [gulletR + 0.6, a + dir * 0.94 * pitch],
    ];
    for (const [r, ang] of pts) outline.push([r * Math.cos(ang), r * Math.sin(ang)]);
  }
  if (dir < 0) outline.reverse();
  const bore = [];
  for (let i = 0; i < 48; i++) {
    const a = (2 * Math.PI * i) / 48;
    bore.push([boreR * Math.cos(a), boreR * Math.sin(a)]);
  }
  const fmtPt = ([x, y]: number[]): string => `(${fmt(x)},${fmt(y)})`;
  const lines = ['units("mm")'];

  // Tips sit in milled notch seats (both sides box+rot at shared angles, so
  // seat planes are fp-consistent like the PCD pockets).
  const seatX = plateR - 1.0;
  const tipFaceX = R - 0.03; // corners land on D within tolerance
  const tipW = 2 * plateR * Math.sin(0.11 * pitch) - 0.04;
  const parts = ['tool_body'];
  const seating: [string, string][] = [];
  let pipe = '';
  for (let i = 0; i < N; i++) {
    const a = dir * (i + 0.63) * pitch; // shoulder centre
    lines.push(
      `_notch_${i} = box(${fmt(plateR + 0.3 - seatX)}, ${fmt(tipW + 0.24)}, ${fmt(plate + 0.2)}, at=(${fmt((seatX + plateR + 0.3) / 2)},0,0)) | rot(0,0,${fmt((a * 180) / Math.PI)}) | ${matOf(palette, m.body)}`,
    );
    pipe += ` | cut(_notch_${i})`;
  }
  lines.push(
    `tool_body = extrude2d([${outline.map(fmtPt).join(',')}], ${fmt(-plate / 2)}, ${fmt(plate / 2)}, holes=[[${bore.map(fmtPt).join(',')}]]) | ${matOf(palette, m.body)}${pipe} | smooth(angle=30) | unwrap(angle=45, margin=0.02)`,
  );
  for (let i = 0; i < N; i++) {
    const a = dir * (i + 0.63) * pitch;
    const name = `insert_${String(i + 1).padStart(2, '0')}`;
    parts.push(name);
    seating.push(['tool_body', name]);
    lines.push(
      `${name} = box(${fmt(tipFaceX - seatX)}, ${fmt(tipW)}, ${fmt(kerf)}, at=(${fmt((seatX + tipFaceX) / 2)},0,0)) | rot(0,0,${fmt((a * 180) / Math.PI)}) | ${matOf(palette, m.insert)} | smooth(angle=30) | unwrap(angle=45, margin=0.02)`,
    );
  }
  lines.push('section(tool_body, 0)');

  const witness: WitnessFn = (solids) => {
    const fails = [];
    const t = solids.tool_body.tris;
    const radii = t.flat().map((v) => Math.hypot(v[0], v[1]));
    if (Math.abs(Math.min(...radii) - boreR) > 0.1)
      fails.push(`saw bore min-r ${Math.min(...radii).toFixed(2)} != ${boreR}`);
    if (Math.abs(Math.max(...radii) - plateR) > 0.15)
      fails.push(`saw plate max-r ${Math.max(...radii).toFixed(2)} != ${plateR}`);
    for (let i = 1; i <= N; i++) {
      const w = solids[`insert_${String(i).padStart(2, '0')}`]?.tris || [];
      if (!w.length) {
        fails.push(`saw: insert_${i} missing`);
        continue;
      }
      const vs = w.flat();
      const maxR = Math.max(...vs.map((v) => Math.hypot(v[0], v[1])));
      const maxZ = Math.max(...vs.map((v) => Math.abs(v[2])));
      if (Math.abs(maxR - R) > 0.05) fails.push(`saw tip ${i} max-r ${maxR.toFixed(2)} != ${R}`);
      if (Math.abs(maxZ - kerf / 2) > 0.03)
        fails.push(`saw tip ${i} half-kerf ${maxZ.toFixed(2)} != ${kerf / 2}`);
    }
    // handed tooth lean: the rake kink sits on the rotation-correct side
    {
      const kink = 0.4 - (rake * 0.35) / pitch;
      const want = dir > 0 ? kink : 1 - kink;
      let found = 0;
      for (const v of t.flat()) {
        if (
          Math.abs(v[2]) > plate / 2 + 0.05 ||
          Math.abs(Math.hypot(v[0], v[1]) - (plateR - 1.2)) > 0.1
        )
          continue;
        const f = (((Math.atan2(v[1], v[0]) / pitch) % 1) + 1) % 1;
        let d = Math.abs(f - want);
        if (d > 0.5) d = 1 - d;
        if (d < 0.03) found++;
      }
      if (found < 2) fails.push('saw: rake kink not at handed position');
    }
    return fails;
  };
  return {
    source: lines.join('\n') + '\n',
    parts,
    sections: [
      {
        z: 0,
        expectedFlutes: 2 * N,
        expectedSign: 0,
        expectedOuter: plateR,
        expectedFloor: gulletR,
      },
    ],
    cuttingProfile: {
      kind: 'annulus',
      profile: { inner_radius_mm: seatX, outer_radius_mm: R },
      z_range_mm: [-kerf / 2, kerf / 2],
    },
    seating,
    phaseAtZ: null,
    witness,
    genus: { tool_body: 1 },
    seats: { seatX, tipFaceX, plateR, gulletR, boreR },
    surface: {
      family: def.family,
      cuttingRadius: R,
      shankRadius: 0,
      coreRadius: boreR,
      fluteCount: N,
      rotation: g.rotation,
      fluteOffsetRad: 0,
      mouthCenterOffset: 0,
    },
  };
}
