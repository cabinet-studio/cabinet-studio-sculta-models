import { fail, isSafeId, makeLoadStockDefinition, num } from '../../shared/definition.ts';
import { fmt, matOf } from '../../shared/dsl.ts';
import type {
  HolderDef,
  HolderGenerated,
  HolderGeometry,
  HolderProfile,
  Palette,
  PullStudProfile,
} from '../../shared/types.ts';

export const CATALOG_ORDER = [
  'iso20-er16',
  'iso20-er20',
  'iso30-er16',
  'iso30-er20',
  'iso30-er25',
  'iso30-er32',
  'iso30-er40',
  'hsk63f-er32',
];

export const KNOWN_MATERIALS = [
  'brushed_tool_steel',
  'black_oxide_steel',
  'dark_flute_surface',
  'collet_steel',
];

const ER_MAX: { [key: string]: number } = { ER16: 10, ER20: 13, ER25: 16, ER32: 20, ER40: 26 };
const GEOMETRY_KEYS = [
  'gauge_length',
  'flange_diameter',
  'taper_gauge_diameter',
  'taper_length',
  'taper_tip_diameter',
  'nut_diameter',
  'nut_length',
  'nut_slots',
  'nose_diameter',
  'collet_series',
  'collet_diameter',
  'collet_length',
  'clamp_range_mm',
  'nut_thread',
  'pull_stud_thread',
  'wrench_flats',
  'installed_tool_diameter_mm',
  'tool_stickout_mm',
  'internal_bore_diameter_mm',
  'nut_type',
];
const FAMILIES: { [key: string]: string[] } = {
  iso_collet_chuck: ['ISO20', 'ISO30'],
  hsk_collet_chuck: ['HSK63F'],
};

export function normalizeDefinition(raw: unknown): HolderDef {
  if (!raw || typeof raw !== 'object') fail('definition must be an object');
  const {
    id,
    family,
    interface: iface,
    units,
    axis,
    origin,
    verified_manufacturer_spec: verified,
    geometry: g,
    material,
    sources,
  } = raw as HolderDef;
  if (!isSafeId(id)) fail(`invalid id '${id}'`);
  if (!FAMILIES[family]?.includes(iface)) fail(`unknown family/interface '${family}/${iface}'`);
  if (units !== 'mm' || axis !== '+Z') fail('units must be "mm" and axis "+Z"');
  if (origin !== 'gauge_plane') fail('origin must be "gauge_plane"');
  if (verified !== false) fail('verified_manufacturer_spec must be false');
  if (!g || typeof g !== 'object') fail('geometry must be an object');
  const allowed = new Set([
    ...GEOMETRY_KEYS,
    'pull_stud_profile',
    ...(family === 'hsk_collet_chuck'
      ? ['hollow_bore_diameter', 'gripper_groove_diameter_mm', 'gripper_groove_width_mm']
      : []),
  ]);
  for (const k of Object.keys(g))
    if (!allowed.has(k)) fail(`unexpected geometry parameter '${k}' for ${family}`);
  for (const k of GEOMETRY_KEYS) if (g[k] === undefined) fail(`missing geometry.${k}`);
  if (family === 'hsk_collet_chuck')
    for (const k of [
      'hollow_bore_diameter',
      'gripper_groove_diameter_mm',
      'gripper_groove_width_mm',
    ])
      if (g[k] === undefined) fail(`missing geometry.${k}`);

  const GL = num(g, 'gauge_length'),
    nutD = num(g, 'nut_diameter'),
    nutLen = num(g, 'nut_length');
  const noseD = num(g, 'nose_diameter');
  num(g, 'flange_diameter');
  const taperLen = num(g, 'taper_length'),
    gaugeD = num(g, 'taper_gauge_diameter'),
    tipD = num(g, 'taper_tip_diameter');
  num(g, 'collet_diameter');
  num(g, 'collet_length');
  num(g, 'nut_slots');
  if (GL <= nutLen + 10) fail('gauge_length must exceed nut_length by >10mm (body section)');
  if (GL - nutLen < 22) fail('nut must start at/after z=22 (body flange/collar section)');
  if (noseD > nutD - 2) fail('nose_diameter must be at least 2mm below nut_diameter');
  if (g.nut_slots < 3 || g.nut_slots > 8 || !Number.isInteger(g.nut_slots))
    fail('nut_slots must be an integer 3..8');
  const rate = family === 'hsk_collet_chuck' ? 1 / 10 : 7 / 24;
  if (Math.abs(tipD - (gaugeD - taperLen * rate)) > 0.6)
    fail(
      `taper_tip_diameter inconsistent with ${rate === 1 / 10 ? '1:10' : '7:24'} taper over taper_length`,
    );
  if (!ER_MAX[g.collet_series]) fail(`unknown collet_series '${g.collet_series}'`);
  if (
    !Array.isArray(g.clamp_range_mm) ||
    g.clamp_range_mm.length !== 2 ||
    !(g.clamp_range_mm[0] > 0) ||
    !(g.clamp_range_mm[1] > g.clamp_range_mm[0])
  )
    fail('clamp_range_mm must be [min,max] positive');
  if (g.clamp_range_mm[1] > ER_MAX[g.collet_series])
    fail(`clamp_range_mm exceeds ${g.collet_series} capacity ${ER_MAX[g.collet_series]}`);
  if (typeof g.nut_thread !== 'string' || !/^M\d/.test(g.nut_thread))
    fail('nut_thread must be a metric thread string');
  if (
    g.pull_stud_thread !== null &&
    (typeof g.pull_stud_thread !== 'string' || !/^M\d/.test(g.pull_stud_thread))
  )
    fail('pull_stud_thread must be null or a metric thread string');
  if (family === 'hsk_collet_chuck' && g.pull_stud_thread !== null)
    fail('HSK holders have no pull stud');
  if (g.wrench_flats !== null && !(typeof g.wrench_flats === 'number' && g.wrench_flats > 0))
    fail('wrench_flats must be null or a positive number');
  const toolD = num(g, 'installed_tool_diameter_mm');
  num(g, 'tool_stickout_mm');
  num(g, 'internal_bore_diameter_mm');
  if (!(toolD >= g.clamp_range_mm[0]) || toolD > ER_MAX[g.collet_series])
    fail('installed_tool_diameter_mm outside family clamp range');
  if (!['slotted', 'hex', 'mini'].includes(g.nut_type)) fail(`unknown nut_type '${g.nut_type}'`);
  if (g.nut_type !== 'slotted') fail('only slotted nuts are modelled');
  if (g.pull_stud_thread) {
    const p = g.pull_stud_profile as { [key: string]: unknown } | undefined;
    if (!p || typeof p !== 'object')
      fail('geometry.pull_stud_profile required with pull_stud_thread');
    for (const k of [
      'head_diameter',
      'neck_diameter',
      'shoulder_diameter',
      'installed_projection_mm',
    ]) {
      if (typeof p[k] !== 'number' || !Number.isFinite(p[k]) || !(p[k] > 0))
        fail(`pull_stud_profile.${k} must be a positive number`);
    }
  }
  if (family === 'hsk_collet_chuck') {
    num(g, 'gripper_groove_diameter_mm');
    num(g, 'gripper_groove_width_mm');
    if (!(g.gripper_groove_diameter_mm > 0) || !(g.gripper_groove_width_mm > 0))
      fail('gripper groove dimensions must be positive');
  }
  if (!material || typeof material !== 'object') fail('material must be an object');
  for (const [role, m] of Object.entries(material)) {
    if (!['body', 'nut', 'stud', 'collet', 'tool'].includes(role))
      fail(`unknown material role '${role}'`);
    if (!KNOWN_MATERIALS.includes(m)) fail(`unknown material '${m}'`);
  }
  if (!material.body || !material.nut || !material.collet || !material.tool)
    fail('material.body, material.nut, material.collet and material.tool required');
  if (!Array.isArray(sources) || !sources.length) fail('sources must be a non-empty array');
  for (const s of sources)
    if (!s || typeof s.title !== 'string' || !/^https:\/\//.test(s.url || ''))
      fail('each source needs title + https url');
  return raw as HolderDef;
}

export const loadStockDefinition = makeLoadStockDefinition(normalizeDefinition, {
  checkSafeId: false,
  mismatch: (id, rawId) => `definition file id '${rawId}' != filename '${id}'`,
});

// ---- profile templates (stations measured from manufacturer STEP profiles; see definition sources) ----
// ISO30 body: MariTool ISO30ER32-60 STEP (taper D31.75@gauge z0, flange D50, groove/collar/nose stations).
function iso30Outer(g: HolderGeometry): [number, number][] {
  const fR = g.flange_diameter / 2,
    nR = g.nose_diameter / 2,
    GL = g.gauge_length;
  return [
    [g.taper_tip_diameter / 2, -g.taper_length],
    [g.taper_gauge_diameter / 2, 0],
    [g.taper_gauge_diameter / 2, 2.9],
    [fR - 0.5, 3.2],
    [fR, 3.7],
    [fR, 7.8],
    [fR - 0.5, 8.3],
    [fR - 2.9, 9.3],
    [fR - 2.9, 12.9],
    [fR, 14],
    [fR, 18.5],
    [fR - 0.5, 19.05],
    [nR, 19.6],
    [nR, GL],
  ];
}
// ISO20 body: DamenCNC 3066 axial proportions — gauge plane at taper big-end/flange-section
// top face, taper 35mm below, flange section z0..16.4, lower section to nose face (GL 49.8).
function iso20Outer(g: HolderGeometry): [number, number][] {
  const GL = g.gauge_length,
    nR = g.nose_diameter / 2,
    fR = g.flange_diameter / 2;
  const tipR = g.taper_tip_diameter / 2,
    gaugeR = g.taper_gauge_diameter / 2;
  return [
    [tipR, -g.taper_length],
    [gaugeR, 0],
    [gaugeR, 1.2],
    [fR - 0.4, 2.2],
    [fR, 2.8],
    [fR, 5.8],
    [fR - 3, 6.8],
    [fR - 3, 11.4],
    [fR, 12.4],
    [fR, 14.8],
    [fR - 0.4, 15.8],
    [nR + 3, 16.4],
    [nR + 3, 21],
    [nR, 22],
    [nR, GL],
  ];
}
function hskOuter(g: HolderGeometry): [number, number][] {
  // Bright-Tools HSK-F (DIN 69893): d2 Ø38.009 taper at face over l1=25, gripper groove Ø53 (d3) x 5 (l2).
  const fR = g.flange_diameter / 2,
    nR = g.nose_diameter / 2,
    GL = g.gauge_length;
  const grR = g.gripper_groove_diameter_mm / 2;
  return [
    [g.taper_tip_diameter / 2, -g.taper_length],
    [g.taper_gauge_diameter / 2, 0],
    [fR, 0],
    [fR, 4],
    [grR, 4.5],
    [grR, 9.5],
    [fR, 10],
    [fR, 13],
    [grR, 14],
    [grR, 20],
    [nR, 21],
    [nR, GL],
  ];
}

export function bodyOuter(def: HolderDef): [number, number][] {
  if (def.interface === 'ISO30') return iso30Outer(def.geometry);
  if (def.interface === 'ISO20') return iso20Outer(def.geometry);
  return hskOuter(def.geometry);
}

export function radiusAt(stations: [number, number][], z: number): number {
  if (z <= stations[0][1]) return stations[0][0];
  for (let i = 1; i < stations.length; i++) {
    const [r0, z0] = stations[i - 1],
      [r1, z1] = stations[i];
    if (z <= z1) return z1 === z0 ? Math.max(r0, r1) : r0 + (r1 - r0) * ((z - z0) / (z1 - z0));
  }
  return stations.at(-1)![0];
}

export function studStations(def: HolderDef): [number, number][] | null {
  const g = def.geometry;
  if (!g.pull_stud_thread) return null;
  const tipZ = taperTipZ(def);
  const p = g.pull_stud_profile as PullStudProfile;
  const sR = p.neck_diameter / 2,
    hR = p.head_diameter / 2,
    shR = p.shoulder_diameter / 2,
    proj = p.installed_projection_mm;
  return [
    [0, tipZ + 6.5],
    [sR, tipZ + 6.5],
    [sR, tipZ - 3],
    [shR - 0.8, tipZ - 5],
    [hR, tipZ - 7.5],
    [hR, tipZ - 10],
    [sR + 0.3, tipZ - proj + 2],
    [sR - 1, tipZ - proj + 0.5],
    [0, tipZ - proj],
  ];
}

// Z of the taper tip face: taper_length below the gauge plane for every interface
// (ISO20 datum is the taper big-end plane per DamenCNC 3066 — no inside-cone gauge).
export function taperTipZ(def: HolderDef): number {
  return -def.geometry.taper_length;
}

export function profileModel(def: HolderDef): HolderProfile {
  const g = def.geometry,
    GL = g.gauge_length,
    nutR = g.nut_diameter / 2,
    noseR = g.nose_diameter / 2,
    colletR = g.collet_diameter / 2;
  const nutStart = GL - g.nut_length;
  const chamferLen = Math.min(4.5, g.nut_length * 0.18);
  // Collet template: front face recessed 1.5mm below nut face; cylindrical nose, then 8° taper (ISO 15488 seat).
  const colletFrontZ = GL - 1.5;
  const noseLen = Math.round(g.collet_length * 0.25);
  const taperLenC = g.collet_length - noseLen;
  const backR = colletR - taperLenC * Math.tan((8 * Math.PI) / 180);
  const colletBackZ = colletFrontZ - g.collet_length;
  const taperStartZ = colletFrontZ - noseLen;
  const grooveDepth = g.collet_diameter >= 26 ? 1.0 : 0.8;
  const grooveZ = colletFrontZ - 4;
  const slotCount = ({ ER16: 4, ER20: 4, ER25: 6, ER32: 6, ER40: 6 } as { [key: string]: number })[
    g.collet_series
  ];
  const slotW = Math.max(1.2, Math.round(g.collet_diameter * 0.045 * 10) / 10);
  const slotZ0 = colletFrontZ - noseLen - Math.round(taperLenC * 0.55);
  const colletOuter: [number, number][] = [
    [0, colletBackZ],
    [backR, colletBackZ],
    [colletR, taperStartZ],
    [colletR, colletFrontZ],
    [0, colletFrontZ],
  ];
  // Nut bore: face opening, extraction-ring land at the collet groove, thread bore behind.
  const faceOpeningR = colletR + 0.6;
  const faceOuterR = Math.min(nutR - 1, faceOpeningR + 3);
  const threadMajor = parseInt(g.nut_thread.match(/^M(\d+)/)![1], 10);
  const threadBoreR = (threadMajor - 1) / 2 + 0.35;
  const ringLandR = colletR - 0.2 - Math.sqrt(Math.max(0.01, (grooveDepth + 0.3) ** 2 - 1)) + 0.3;
  const frontBoreR = colletR + 0.4;
  const nutOuter: [number, number][] = [
    [0, nutStart],
    [nutR, nutStart],
    [nutR, GL - chamferLen],
    [faceOuterR, GL],
    [0, GL],
  ];
  const nutInner = {
    faceOpeningR,
    frontBoreR,
    threadBoreR,
    ringLandR,
    slotW: Math.min(6.5, nutR * 0.26),
  };
  // Body terminates at zBodyTop, coincident with the nut extraction-land bottom face:
  // no body material exists under the nut chamfer (protrusion fix).
  const zBodyTop = colletFrontZ - 5;
  const fullOuter = bodyOuter(def);
  const outer: [number, number][] = [
    ...fullOuter.filter(([, z]) => z < zBodyTop),
    [noseR, zBodyTop],
  ];
  const tipZ = taperTipZ(def);
  const internalBoreR = g.internal_bore_diameter_mm / 2;
  // Through bore must start where taper wall remains (ER40 Ø22 bore vs Ø17.8 tip would sever the tip disc).
  const boreStartZ =
    def.interface === 'HSK63F'
      ? 14
      : Math.max(tipZ + 6.5, tipZ + (internalBoreR + 1.5 - g.taper_tip_diameter / 2) / (7 / 48));
  const toolR = g.installed_tool_diameter_mm / 2;
  const toolInnerZ = colletBackZ + 3;
  const toolOuterZ = GL + g.tool_stickout_mm;
  const critical = [...new Set([0, GL, ...outer.map(([, z]) => z), ...nutOuter.map(([, z]) => z)])]
    .filter((z) => z >= 0 && z <= GL)
    .sort((a, b) => a - b);
  const envelope: { start_mm: number; end_mm: number; radius_mm: number }[] = [];
  for (let i = 1; i < critical.length; i++) {
    const start = critical[i - 1],
      end = critical[i];
    if (end - start < 1e-9) continue;
    const mid = (start + end) / 2;
    const r =
      Math.ceil(
        Math.max(
          radiusAt(outer, start),
          radiusAt(outer, mid),
          radiusAt(outer, end),
          radiusAt(nutOuter, start),
          radiusAt(nutOuter, mid),
          radiusAt(nutOuter, end),
        ) * 10,
      ) / 10;
    const last = envelope.at(-1);
    if (last && Math.abs(last.radius_mm - r) < 0.05) last.end_mm = Math.round(end * 100) / 100;
    else
      envelope.push({
        start_mm: Math.round(start * 100) / 100,
        end_mm: Math.round(end * 100) / 100,
        radius_mm: r,
      });
  }
  return {
    outer,
    nutOuter,
    nutInner,
    nutStart,
    envelope,
    stud: studStations(def),
    zBodyTop,
    boreStartZ,
    collet: {
      outer: colletOuter,
      frontZ: colletFrontZ,
      backZ: colletBackZ,
      noseLen,
      taperLen: taperLenC,
      taperStartZ,
      groove: { z: grooveZ, width: 3, depth: grooveDepth },
      slots: { count: slotCount, width: slotW, z0: slotZ0 },
    },
    tool: {
      radius: toolR,
      innerZ: toolInnerZ,
      outerZ: toolOuterZ,
      insertionMm: colletFrontZ - toolInnerZ,
      minEngagementMm: Math.round(((g.collet_length * 2) / 3) * 10) / 10,
    },
    interfaceDims:
      def.interface === 'HSK63F'
        ? { d1: 63, d2: 38.009, d3: 53, l1: 25, l2: 5, f1: 26, f2: 42, f3: 18 }
        : null,
    declaredContacts: [
      ['holder_body', 'collet'],
      ['holder_body', 'clamping_nut'],
      ['clamping_nut', 'collet'],
      ['collet', 'tool_shank'],
      ...(g.pull_stud_thread ? [['holder_body', 'pull_stud'] as [string, string]] : []),
    ],
  };
}

const pts = (list: [number, number][]) =>
  `[${list.map(([r, z]) => `(${fmt(r)},${fmt(z)})`).join(',')}]`;

export function generate(def: HolderDef, palette: Palette): HolderGenerated {
  const g = def.geometry,
    m = def.material;
  const GL = g.gauge_length,
    nutR = g.nut_diameter / 2,
    noseR = g.nose_diameter / 2,
    colletR = g.collet_diameter / 2;
  const pm = profileModel(def);
  const { outer, nutOuter, nutInner, nutStart, zBodyTop } = pm;
  const tipZ = taperTipZ(def);
  const toolR = pm.tool.radius;
  const lines = ['units("mm")'];
  const finish = (_pipe?: string) => ` | smooth(angle=30) | unwrap(angle=45, margin=0.02)`;
  // holder_body: solid revolve to axis at zBodyTop, then seat/bore cutters (no body above zBodyTop).
  lines.push(
    `_body = revolve(${pts([[0, outer[0][1]], ...outer, [0, zBodyTop]])}, segs=96) | ${matOf(palette, m.body)}`,
  );
  lines.push(
    `_seatcb = cyl(${fmt(colletR + 0.3)}, ${fmt(zBodyTop - pm.collet.taperStartZ + 2)}, segs=64, z0=${fmt(pm.collet.taperStartZ - 1)})`,
  );
  lines.push(
    `_seatcone = cone(${fmt(pm.collet.outer[1][0] + 0.15)}, ${fmt(colletR + 0.15)}, ${fmt(pm.collet.taperLen)}, z0=${fmt(pm.collet.backZ)})`,
  );
  lines.push(
    `_thru = cyl(${fmt(g.internal_bore_diameter_mm / 2)}, ${fmt(pm.collet.backZ - (pm.boreStartZ - 0.5) + 1)}, segs=48, z0=${fmt(pm.boreStartZ - 0.5)})`,
  );
  let bodyPipe = '_body | cut(_seatcb) | cut(_seatcone) | cut(_thru)';
  if (def.interface === 'HSK63F') {
    lines.push(`_hol1 = cyl(15, 19, segs=64, z0=${fmt(tipZ - 1)})`);
    lines.push(`_hol2 = cone(15, 18, 5, z0=${fmt(tipZ + 18)})`);
    lines.push(`_hol3 = cyl(18, 16, segs=64, z0=${fmt(tipZ + 23)})`);
    bodyPipe += ' | cut(_hol1) | cut(_hol2) | cut(_hol3)';
  } else {
    lines.push(
      `_cbore = cyl(${fmt((g.pull_stud_profile as PullStudProfile).shoulder_diameter / 2)}, 8, segs=48, z0=${fmt(tipZ - 1.5)})`,
    );
    bodyPipe += ' | cut(_cbore)';
  }
  if (g.wrench_flats) {
    const half = g.wrench_flats / 2;
    lines.push(`_flat_r = box(24, 40, 4.6, at=(${fmt(half + 12)},0,9.1))`);
    bodyPipe += ' | cut(_flat_r) | cut(_flat_r | rot(0,0,180))';
  }
  lines.push(`holder_body = ${bodyPipe}${finish()}`);
  // clamping_nut: front bore / extraction land / thread bore (conventional thread in blueprint only).
  lines.push(`_nut = revolve(${pts(nutOuter)}, segs=96) | ${matOf(palette, m.nut)}`);
  const gz = pm.collet.groove.z;
  lines.push(
    `_nfront = cyl(${fmt(nutInner.frontBoreR)}, ${fmt(GL - (gz + 0.5) + 1)}, segs=64, z0=${fmt(gz + 0.5)})`,
  );
  lines.push(
    `_nthread = cyl(${fmt(nutInner.threadBoreR)}, ${fmt(gz - 0.5 - (nutStart - 1))}, segs=64, z0=${fmt(nutStart - 1)})`,
  );
  lines.push(`_nland = cyl(${fmt(nutInner.ringLandR)}, 2, segs=64, z0=${fmt(gz - 1)})`);
  let nutPipe = '_nut | cut(_nfront) | cut(_nthread) | cut(_nland)';
  const slotLen = Math.min(9, Math.max(6, g.nut_length * 0.35));
  lines.push(
    `_nslot = box(7, ${fmt(nutInner.slotW)}, ${fmt(slotLen)}, at=(${fmt(nutR - 1.5)},0,${fmt(GL - slotLen / 2 + 0.5)}))`,
  );
  for (let i = 0; i < g.nut_slots; i++) {
    const a = (360 * i) / g.nut_slots;
    nutPipe += i === 0 ? ' | cut(_nslot)' : ` | cut(_nslot | rot(0,0,${fmt(a)}))`;
  }
  lines.push(`clamping_nut = ${nutPipe}${finish()}`);
  // collet: solid revolve, bore + extraction groove (torus cutter) + longitudinal slots.
  lines.push(`_collet = revolve(${pts(pm.collet.outer)}, segs=96) | ${matOf(palette, m.collet)}`);
  lines.push(
    `_cbore2 = cyl(${fmt(toolR + 0.03)}, ${fmt(g.collet_length + 2)}, segs=64, z0=${fmt(pm.collet.backZ - 1)})`,
  );
  lines.push(
    `_groove = torus(${fmt(colletR - 0.2)}, ${fmt(pm.collet.groove.depth + 0.3)}, at=(0,0,${fmt(gz)}))`,
  );
  const slotTopZ = pm.collet.frontZ + 0.5,
    slotLenC = slotTopZ - pm.collet.slots.z0;
  lines.push(
    `_cslot = box(${fmt(colletR - toolR + 2)}, ${fmt(pm.collet.slots.width)}, ${fmt(slotLenC)}, at=(${fmt((colletR + toolR) / 2)},0,${fmt((slotTopZ + pm.collet.slots.z0) / 2)}))`,
  );
  let colPipe = '_collet | cut(_cbore2) | cut(_groove)';
  for (let i = 0; i < pm.collet.slots.count; i++) {
    const a = (360 * i) / pm.collet.slots.count;
    colPipe += i === 0 ? ' | cut(_cslot)' : ` | cut(_cslot | rot(0,0,${fmt(a)}))`;
  }
  lines.push(`collet = ${colPipe}${finish()}`);
  // tool_shank: representative plain shank stub (cutting geometry lives in tool-assets).
  lines.push(
    `_tool = revolve(${pts([
      [0, pm.tool.innerZ],
      [toolR, pm.tool.innerZ],
      [toolR, pm.tool.outerZ - 1.2],
      [toolR - 1.2, pm.tool.outerZ],
      [0, pm.tool.outerZ],
    ])}, segs=64) | ${matOf(palette, m.tool)}`,
  );
  lines.push(`tool_shank = _tool${finish()}`);
  if (pm.stud) {
    lines.push(`_stud = revolve(${pts(pm.stud)}, segs=64) | ${matOf(palette, m.stud)}`);
    lines.push(`pull_stud = _stud${finish()}`);
  }
  const taperMidZ = Math.round(((pm.collet.backZ + pm.collet.taperStartZ) / 2) * 100) / 100;
  const flangeZ = def.interface === 'ISO20' ? 13.5 : def.interface === 'HSK63F' ? 2 : 5.5;
  const sections = [
    {
      part: 'holder_body',
      z: Math.round((tipZ / 2) * 100) / 100,
      expectedOuterR: radiusAt(outer, tipZ / 2),
    },
    { part: 'holder_body', z: flangeZ, expectedOuterR: radiusAt(outer, flangeZ) },
    { part: 'collet', z: taperMidZ, expectedOuterR: radiusAt(pm.collet.outer, taperMidZ) },
    { part: 'clamping_nut', z: Math.round((nutStart + 2) * 100) / 100, expectedOuterR: nutR },
  ];
  for (const s of sections) lines.push(`section(${s.part}, ${fmt(s.z)})`);
  return {
    source: lines.join('\n') + '\n',
    parts: [
      'holder_body',
      'clamping_nut',
      'collet',
      'tool_shank',
      ...(pm.stud ? ['pull_stud'] : []),
    ],
    sections,
    profile: { ...pm, noseR, nutR },
    surface: {
      family: def.family,
      shankRadius: noseR,
      cuttingRadius: nutR,
      fluteCount: g.nut_slots,
      fluteOffsetRad: 0,
    },
    phaseAtZ: null,
  };
}
