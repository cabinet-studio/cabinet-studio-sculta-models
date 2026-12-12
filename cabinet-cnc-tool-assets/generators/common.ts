import { fail, isSafeId, makeLoadStockDefinition, num } from '../../shared/definition.ts';
import type { GenerateOpts, Palette, ToolDef, ToolGenerated } from '../../shared/types.ts';
import { generateBoring } from './boring.ts';
import { generateIndexed, SAW_GULLET_DEPTH_MM, SAW_PLATE_INSET_MM } from './indexed.ts';
import { generateProfile } from './profile.ts';
import { generateSpiral } from './spiral.ts';

export const CATALOG_ORDER = [
  'compression-spiral-9.5-z3',
  'upcut-spiral',
  'downcut-spiral',
  'straight-cutter',
  'blind-hole-drill',
  'through-hole-drill',
  'hinge-boring-bit',
  'pcd-diamond-cutter',
  'cylinder-boring-bit',
  'countersink-cutter',
  'v-groove-cutter',
  'chamfer-cutter',
  'surfacing-cutter',
  'ball-nose-cutter',
  'roundover-cutter',
  'dovetail-cutter',
  't-slot-cutter',
  'finger-pull-cutter',
  'grooving-saw-blade',
];

export const KNOWN_ROLES = ['body', 'shank', 'cutting_edge', 'flute', 'insert', 'screw'];
export const KNOWN_MATERIALS = [
  'aged_amber_carbide',
  'brushed_tool_steel',
  'polished_cutting_edge',
  'dark_flute_surface',
  'pcd_cutting_insert',
  'tungsten_carbide',
];

const BASE = ['cutting_diameter', 'shank_diameter', 'overall_length', 'cutting_length'];
const RAKE = ['rake_angle', 'relief_angle', 'rotation'];

// Required geometry keys per family (alternates handled separately).
const FAMILY_KEYS: { [key: string]: string[] } = {
  compression_spiral: [
    ...BASE,
    'flute_count',
    'upcut_length',
    'upcut_helix_angle',
    'downcut_helix_angle',
    ...RAKE,
  ],
  upcut_spiral: [...BASE, 'flute_count', 'helix_angle', 'helix_handedness', ...RAKE],
  downcut_spiral: [...BASE, 'flute_count', 'helix_angle', 'helix_handedness', ...RAKE],
  straight_cutter: [...BASE, 'flute_count', ...RAKE],
  blind_hole_drill: [
    ...BASE,
    'flute_count',
    'helix_angle',
    'spur_height',
    'scoring_spur_height',
    'tip_diameter',
    ...RAKE,
  ],
  through_hole_drill: [...BASE, 'flute_count', 'helix_angle', 'tip_diameter', ...RAKE],
  hinge_boring_bit: [
    ...BASE,
    'cutting_head_height',
    'insert_count',
    'spur_height',
    'scoring_spur_height',
    'tip_diameter',
    ...RAKE,
  ],
  pcd_diamond_cutter: [...BASE, 'insert_count', 'insert_rows', ...RAKE],
  cylinder_boring_bit: [
    ...BASE,
    'cutting_head_height',
    'insert_count',
    'spur_height',
    'scoring_spur_height',
    'tip_diameter',
    ...RAKE,
  ],
  countersink_cutter: [...BASE, 'flute_count', 'tip_diameter', ...RAKE],
  v_groove_cutter: [...BASE, 'flute_count', 'tip_diameter', ...RAKE],
  chamfer_cutter: [...BASE, 'flute_count', 'tip_diameter', ...RAKE],
  surfacing_cutter: [
    ...BASE,
    'cutting_head_height',
    'insert_count',
    'insert_width',
    'insert_thickness',
    'screw_diameter',
    ...RAKE,
  ],
  ball_nose_cutter: [...BASE, 'flute_count', 'helix_angle', 'corner_radius', ...RAKE],
  roundover_cutter: [...BASE, 'flute_count', 'profile_radius', 'tip_diameter', ...RAKE],
  dovetail_cutter: [
    ...BASE,
    'flute_count',
    'neck_diameter',
    'neck_length',
    'flare_height',
    ...RAKE,
  ],
  t_slot_cutter: [
    ...BASE,
    'flute_count',
    'neck_diameter',
    'neck_length',
    'cutting_head_height',
    ...RAKE,
  ],
  finger_pull_cutter: [
    ...BASE,
    'flute_count',
    'profile_radius',
    'neck_diameter',
    'neck_length',
    'tip_diameter',
    ...RAKE,
  ],
  grooving_saw_blade: [
    'cutting_diameter',
    'bore_diameter',
    'plate_thickness',
    'kerf',
    'insert_count',
    ...RAKE,
  ],
};

const CORE_FAMILIES = new Set([
  'compression_spiral',
  'upcut_spiral',
  'downcut_spiral',
  'straight_cutter',
  'blind_hole_drill',
  'through_hole_drill',
  'ball_nose_cutter',
]);
const TAPER_FAMILIES = new Set([
  'through_hole_drill',
  'countersink_cutter',
  'v_groove_cutter',
  'chamfer_cutter',
]);
const WIDE_HEAD = new Set([
  'hinge_boring_bit',
  'cylinder_boring_bit',
  'surfacing_cutter',
  't_slot_cutter',
]);

export function defaultMaterials(family: string): { [key: string]: string } {
  // Saw plates carry no fluted channels or ground lips: steel plate + carbide teeth only.
  if (family === 'grooving_saw_blade')
    return { body: 'brushed_tool_steel', insert: 'tungsten_carbide' };
  const d: { [key: string]: string } = {
    body: 'aged_amber_carbide',
    cutting_edge: 'polished_cutting_edge',
    flute: 'dark_flute_surface',
  };
  if (family === 't_slot_cutter') delete d.cutting_edge; // through flutes only, no relief band or end grind
  d.shank = 'brushed_tool_steel';
  if (['straight_cutter', 'v_groove_cutter', 'chamfer_cutter'].includes(family))
    d.body = 'tungsten_carbide';
  if (family === 'pcd_diamond_cutter') d.insert = 'pcd_cutting_insert';
  else if (['hinge_boring_bit', 'cylinder_boring_bit', 'surfacing_cutter'].includes(family))
    d.insert = 'tungsten_carbide';
  if (family === 'surfacing_cutter') d.screw = 'brushed_tool_steel';
  return d;
}

export function normalizeDefinition(raw: unknown): ToolDef {
  if (!raw || typeof raw !== 'object') fail('definition must be an object');
  const {
    id,
    family,
    units,
    geometry,
    material,
    origin,
    axis,
    verified_manufacturer_spec,
    mounting,
  } = raw as ToolDef;
  if (!isSafeId(id)) fail(`invalid id '${id}'`);
  if (!FAMILY_KEYS[family]) fail(`unknown family '${family}'`);
  if (units !== 'mm') fail('units must be "mm"');
  if (axis !== '+Z') fail('axis must be "+Z"');
  if (verified_manufacturer_spec !== false) fail('verified_manufacturer_spec must be false');
  const saw = family === 'grooving_saw_blade';
  if (saw && origin !== 'mounting_bore_center') fail('saw origin must be mounting_bore_center');
  if (!saw && origin !== 'tool_tip') fail('origin must be tool_tip');
  if (!geometry || typeof geometry !== 'object') fail('geometry must be an object');

  const g = { ...geometry };
  const allowed = new Set(FAMILY_KEYS[family]);
  if (CORE_FAMILIES.has(family)) {
    allowed.add('core_diameter');
    allowed.add('flute_depth');
  }
  if (TAPER_FAMILIES.has(family)) {
    allowed.add('tip_angle');
    allowed.add('tip_length');
  }
  if (WIDE_HEAD.has(family)) allowed.add('cutting_head_diameter');
  if (['blind_hole_drill', 'through_hole_drill'].includes(family)) allowed.add('drive_flat_depth');
  for (const k of Object.keys(g))
    if (!allowed.has(k)) fail(`unexpected geometry parameter '${k}' for ${family}`);
  for (const k of FAMILY_KEYS[family]) {
    if (k === 'tip_diameter' && TAPER_FAMILIES.has(family)) {
      if (g[k] === undefined) fail(`missing geometry.tip_diameter`);
      continue;
    }
    if (g[k] === undefined) fail(`missing geometry.${k}`);
  }

  if (!['cw', 'ccw'].includes(g.rotation)) fail('geometry.rotation must be "cw" or "ccw"');
  const rake = num(g, 'rake_angle');
  const relief = num(g, 'relief_angle');
  if (rake < 0 || rake > 45 || relief < 0 || relief > 45)
    fail('rake/relief angles must be in [0,45]');

  const D = saw ? num(g, 'cutting_diameter') : num(g, 'cutting_diameter');
  if (D <= 0) fail('cutting_diameter must be > 0');

  if (!saw) {
    const S = num(g, 'shank_diameter');
    const L = num(g, 'overall_length');
    const C = num(g, 'cutting_length');
    if (S <= 0 || L <= 0 || C <= 0) fail('shank/overall/cutting lengths must be > 0');
    if (C >= L) fail('cutting_length must be < overall_length');
  }

  if (g.flute_count !== undefined) {
    if (!Number.isInteger(g.flute_count) || g.flute_count < 2 || g.flute_count > 4)
      fail('flute_count must be an integer in 2..4');
  }
  for (const k of ['helix_angle', 'upcut_helix_angle', 'downcut_helix_angle']) {
    if (g[k] !== undefined) {
      const v = num(g, k);
      if (!(v > 0 && 60 >= v)) fail(`${k} must be in (0,60]`);
    }
  }
  if (g.helix_handedness !== undefined && !['right', 'left'].includes(g.helix_handedness)) {
    fail('helix_handedness must be right or left');
  }
  // Handedness/rotation consistency: upcut chip flow needs (cw,right)|(ccw,left); downcut the reverse.
  if (family === 'upcut_spiral' && (g.rotation === 'cw') !== (g.helix_handedness === 'right')) {
    fail('upcut_spiral handedness/rotation mismatch: use (cw,right) or (ccw,left)');
  }
  if (family === 'downcut_spiral' && (g.rotation === 'cw') !== (g.helix_handedness === 'left')) {
    fail('downcut_spiral handedness/rotation mismatch: use (cw,left) or (ccw,right)');
  }

  if (CORE_FAMILIES.has(family)) {
    const hasK = g.core_diameter !== undefined,
      hasF = g.flute_depth !== undefined;
    if (!hasK && !hasF) fail('missing core_diameter (or flute_depth)');
    const k = hasK ? num(g, 'core_diameter') : D - 2 * num(g, 'flute_depth');
    if (!(k > 0 && k < D)) fail('require 0 < core_diameter < cutting_diameter');
    if (
      hasK &&
      hasF &&
      Math.abs((g.core_diameter as number) - (D - 2 * (g.flute_depth as number))) > 1e-6
    )
      fail('core_diameter/flute_depth mismatch');
    g.core_diameter = k;
    g.flute_depth = (D - k) / 2;
  }

  if (family === 'compression_spiral') {
    const C = g.cutting_length,
      u = num(g, 'upcut_length');
    if (!(u > 0.3 && u < C / 2 && C - u > 0.3))
      fail('require 0 < upcut_length < cutting_length/2 with blend room');
  }

  if (TAPER_FAMILIES.has(family)) {
    const tipD = num(g, 'tip_diameter');
    if (tipD < 0 || tipD >= D) fail('require 0 <= tip_diameter < cutting_diameter');
    const hasA = g.tip_angle !== undefined,
      hasL = g.tip_length !== undefined;
    if (!hasA && !hasL) fail('missing tip_angle (or tip_length)');
    const len = hasL
      ? num(g, 'tip_length')
      : (D - tipD) / (2 * Math.tan((num(g, 'tip_angle') * Math.PI) / 180 / 2));
    if (!(len > 0 && len <= g.cutting_length)) fail('require 0 < tip_length <= cutting_length');
    if (hasA && hasL) {
      const expect = (D - tipD) / (2 * Math.tan(((g.tip_angle as number) * Math.PI) / 180 / 2));
      if (Math.abs(expect - (g.tip_length as number)) > 0.01) fail('tip_angle/tip_length mismatch');
    }
    g.tip_length = len;
    if (!hasA) g.tip_angle = (2 * Math.atan((D - tipD) / (2 * len)) * 180) / Math.PI;
  }

  if (WIDE_HEAD.has(family)) {
    if (g.cutting_head_diameter !== undefined && Math.abs(g.cutting_head_diameter - D) > 1e-9) {
      fail('cutting_head_diameter must equal cutting_diameter');
    }
    g.cutting_head_diameter = D;
    const hh = num(g, 'cutting_head_height');
    if (hh <= 0 || hh > g.cutting_length + 1e-9)
      fail('cutting_head_height must be in (0,cutting_length]');
  }

  if (family === 'ball_nose_cutter' && Math.abs(num(g, 'corner_radius') - D / 2) > 1e-9) {
    fail('ball corner_radius must equal cutting_diameter/2');
  }
  if (family === 'roundover_cutter') {
    const R = num(g, 'profile_radius'),
      t = num(g, 'tip_diameter');
    if (R <= 0 || Math.abs(t + 2 * R - D) > 1e-9)
      fail('require cutting_diameter = tip_diameter + 2*profile_radius');
  }
  if (family === 'dovetail_cutter') {
    const N = num(g, 'neck_diameter'),
      H = num(g, 'neck_length'),
      F = num(g, 'flare_height');
    if (N <= 0 || N >= D) fail('neck_diameter must be in (0,cutting_diameter)');
    if (Math.abs(H - (g.cutting_length - F)) > 1e-9)
      fail('require neck_length = cutting_length - flare_height');
    if (F <= 0 || H <= 0) fail('flare/neck heights must be > 0');
  }
  if (family === 't_slot_cutter') {
    const N = num(g, 'neck_diameter'),
      H = num(g, 'neck_length');
    if (N <= 0 || N >= D) fail('neck_diameter must be in (0,cutting_diameter)');
    if (Math.abs(g.cutting_head_height + H - g.cutting_length) > 1e-9)
      fail('require head_height + neck_length = cutting_length');
    if (D / 2 - Math.max((0.6 * D) / 2, N / 2 + 0.05) < 0.2)
      fail('t-slot neck leaves <0.2mm room for pockets');
  }
  if (family === 'finger_pull_cutter') {
    const R = num(g, 'profile_radius'),
      t = num(g, 'tip_diameter'),
      N = num(g, 'neck_diameter'),
      H = num(g, 'neck_length');
    if (Math.abs(t + 2 * R - D) > 1e-9)
      fail('require cutting_diameter = tip_diameter + 2*profile_radius');
    if (!(g.cutting_length - H > R)) fail('finger-pull upper span must clear the bulb height');
    if (N <= 0 || N >= D) fail('neck_diameter must be in (0,cutting_diameter)');
  }
  for (const f of ['hinge_boring_bit', 'cylinder_boring_bit']) {
    if (family === f) {
      if (g.insert_count !== 2) fail(`${f} insert_count must be 2`);
      if (!(num(g, 'spur_height') > 0 && num(g, 'scoring_spur_height') > 0))
        fail('spur heights must be > 0');
      if (!(g.scoring_spur_height < g.spur_height && g.spur_height < g.cutting_head_height))
        fail('require 0 < scoring_spur_height < spur_height < cutting_head_height');
      const t = num(g, 'tip_diameter');
      if (t <= 0 || t >= D) fail('tip_diameter must be in (0,cutting_diameter)');
    }
  }
  if (family === 'blind_hole_drill') {
    if (!(num(g, 'spur_height') > 0 && num(g, 'scoring_spur_height') > 0))
      fail('spur heights must be > 0');
    if (!(g.scoring_spur_height < g.spur_height && g.spur_height < g.cutting_length))
      fail('require 0 < scoring_spur_height < spur_height < cutting_length');
    const t = num(g, 'tip_diameter');
    if (t <= 0 || t >= D) fail('tip_diameter must be in (0,cutting_diameter)');
  }
  if (
    ['blind_hole_drill', 'through_hole_drill'].includes(family) &&
    g.drive_flat_depth !== undefined
  ) {
    if (!(num(g, 'drive_flat_depth') > 0 && g.drive_flat_depth < num(g, 'shank_diameter') / 4))
      fail('drive_flat_depth must be in (0,shank_diameter/4)');
  }
  if (family === 'pcd_diamond_cutter') {
    const n = g.insert_count,
      r = g.insert_rows;
    if (!Number.isInteger(n) || !Number.isInteger(r) || n < 2 || r < 1)
      fail('insert_count/rows must be positive integers');
    if (n > 256) fail('insert_count must be <= 256');
    if (n % r !== 0 || n / r < 2)
      fail('insert_count must be divisible by rows with >=2 seats per row');
  }
  if (family === 'surfacing_cutter') {
    if (g.insert_count !== 3) fail('surfacing insert_count must be 3');
    if (!(
      num(g, 'insert_width') > 0 &&
      num(g, 'insert_thickness') > 0 &&
      num(g, 'screw_diameter') > 0
    ))
      fail('insert/screw sizes must be > 0');
    if (g.screw_diameter >= g.insert_width) fail('screw_diameter must be < insert_width');
    if (g.insert_thickness >= g.cutting_head_height) fail('insert_thickness must be < head height');
  }
  if (saw) {
    const bore = num(g, 'bore_diameter'),
      plate = num(g, 'plate_thickness'),
      kerf = num(g, 'kerf');
    if (bore <= 0 || bore >= D) fail('bore_diameter must be in (0,cutting_diameter)');
    if (plate <= 0 || kerf <= plate) fail('require kerf > plate_thickness > 0');
    if (!Number.isInteger(g.insert_count) || g.insert_count < 2 || g.insert_count > 256)
      fail('saw insert_count must be an integer in 2..256');
  }
  // Optional custom-saw arbor: validated here so invalid mounts are rejected
  // before any output; stored as a separate mounting assembly, never geometry.
  let arbor = null;
  if (mounting !== undefined) {
    if (!mounting || typeof mounting !== 'object') fail('mounting must be an object');
    for (const k of Object.keys(mounting)) if (k !== 'arbor') fail(`unknown mounting key '${k}'`);
    if (mounting.arbor === undefined) fail('mounting.arbor is required when mounting is present');
    if (!saw) fail('mounting.arbor is only supported for grooving_saw_blade');
    const a = mounting.arbor;
    if (!a || typeof a !== 'object') fail('mounting.arbor must be an object');
    const afin = (k: string): number => {
      if (typeof a[k] !== 'number' || !Number.isFinite(a[k]))
        fail(`mounting.arbor.${k} must be a finite number`);
      return a[k] as number;
    };
    if (typeof a.aggregate_id !== 'string' || !a.aggregate_id.trim())
      fail('mounting.arbor.aggregate_id must be a nonempty string');
    const journal = afin('journal_diameter_mm'),
      flange = afin('flange_diameter_mm');
    const thick = afin('flange_thickness_mm'),
      pilot = afin('pilot_length_mm');
    const bore = num(g, 'bore_diameter'),
      plate = num(g, 'plate_thickness');
    const gulletR = D / 2 - SAW_PLATE_INSET_MM - SAW_GULLET_DEPTH_MM;
    if (!(journal > 0 && journal <= bore))
      fail('arbor journal_diameter_mm must be in (0,bore_diameter]');
    if (!(flange > bore && flange < 2 * gulletR))
      fail('arbor flange_diameter_mm must clear the bore but stay inside the gullets');
    if (!(thick > 0)) fail('arbor flange_thickness_mm must be > 0');
    if (!(pilot >= plate)) fail('arbor pilot_length_mm must be >= plate_thickness');
    arbor = {
      aggregate_id: a.aggregate_id,
      journal_diameter_mm: journal,
      flange_diameter_mm: flange,
      flange_thickness_mm: thick,
      pilot_length_mm: pilot,
    };
  }

  const mat = { ...defaultMaterials(family), ...(material || {}) };
  for (const [role, mid] of Object.entries(mat)) {
    if (!KNOWN_ROLES.includes(role)) fail(`unknown material role '${role}'`);
    if (!KNOWN_MATERIALS.includes(mid)) fail(`unknown material id '${mid}'`);
  }
  if (material)
    for (const role of Object.keys(material)) {
      if (!(role in defaultMaterials(family)))
        fail(`material role '${role}' not applicable to ${family}`);
    }

  return {
    id,
    family,
    units,
    geometry: g,
    material: mat,
    origin,
    axis,
    verified_manufacturer_spec,
    ...(arbor ? { mounting: { arbor } } : {}),
  };
}

export const loadStockDefinition = makeLoadStockDefinition(normalizeDefinition, {
  checkSafeId: true,
  mismatch: (id) => `definition filename/id mismatch for '${id}'`,
});

const FAMILY_GENERATORS: {
  [key: string]: (def: ToolDef, palette: Palette, opts: GenerateOpts) => ToolGenerated;
} = {
  compression_spiral: generateSpiral,
  upcut_spiral: generateSpiral,
  downcut_spiral: generateSpiral,
  straight_cutter: generateSpiral,
  ball_nose_cutter: generateSpiral,
  blind_hole_drill: generateBoring,
  through_hole_drill: generateBoring,
  hinge_boring_bit: generateBoring,
  cylinder_boring_bit: generateBoring,
  countersink_cutter: generateProfile,
  v_groove_cutter: generateProfile,
  chamfer_cutter: generateProfile,
  roundover_cutter: generateProfile,
  dovetail_cutter: generateProfile,
  t_slot_cutter: generateProfile,
  finger_pull_cutter: generateProfile,
  pcd_diamond_cutter: generateIndexed,
  surfacing_cutter: generateIndexed,
  grooving_saw_blade: generateIndexed,
};

export function generate(
  definition: ToolDef,
  palette: Palette,
  opts: GenerateOpts = {},
): ToolGenerated {
  return FAMILY_GENERATORS[definition.family](definition, palette, opts);
}
