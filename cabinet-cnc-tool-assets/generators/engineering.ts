import type { CuttingProfile, ToolDef, ToolGenerated, ToolGeometry } from '../../shared/types.ts';

export interface CollisionBand {
  role: string;
  z_range_mm: [number, number];
  radius_mm: number;
  inner_radius_mm?: number;
  [key: string]: unknown;
}

export interface ToolEngineering {
  cutting_diameter_mm: number;
  overall_length_mm?: number;
  shank_length_mm?: number;
  shank_diameter_mm?: number;
  [key: string]: unknown;
}

export interface RegionEntry {
  feature: string;
  source: string;
  [key: string]: unknown;
}

export interface ToolDescription {
  drawing_revision: string;
  source_status: string;
  engineering: ToolEngineering;
  mounting: { [key: string]: unknown };
  capabilities: { [key: string]: unknown };
  envelopes: { cutting: CuttingProfile; collision: CollisionBand[] };
  regions: RegionEntry[];
}

// Nominal engineering description: drawings, metadata and envelopes share one
// source — normalized definition values plus generator seat/profile
// constants. Never mesh bounding boxes; never machine authorization.

const WIDE_SHANK_START = new Set(['hinge_boring_bit', 'cylinder_boring_bit', 'surfacing_cutter']);
const NECKED = new Set(['dovetail_cutter', 't_slot_cutter', 'finger_pull_cutter']);
const DRILL_SHANK = new Set(['blind_hole_drill', 'through_hole_drill']);
const CONES = new Set(['countersink_cutter', 'v_groove_cutter', 'chamfer_cutter']);
export const REGION_FEATURES = Object.freeze([
  'shank',
  'tool_body',
  'cutting_lip',
  'bottom_cutting_edge',
  'peripheral_cutting_edge',
  'rake_face',
  'relief_face',
  'flute',
  'centre_spur',
  'scoring_spur',
  'carbide_insert',
  'chip_clearance',
  'non_cutting_surface',
]);

const BAND_FEATURE: { [key: string]: string } = {
  scoring_spur: 'scoring_spur',
  bottom_lips: 'cutting_lip',
  axial_flutes: 'flute',
  insert_row: 'carbide_insert',
  bottom_face: 'cutting_lip',
};

function describeRegions(generated: ToolGenerated, engineering: ToolEngineering): RegionEntry[] {
  const cut = generated.cuttingProfile;
  const regions: RegionEntry[] = [];
  for (const part of generated.parts) {
    const feature =
      part === 'tool_body'
        ? 'tool_body'
        : part.startsWith('screw')
          ? 'non_cutting_surface'
          : 'carbide_insert';
    regions.push({ feature, source: 'part', part });
  }
  if ((engineering.shank_length_mm ?? 0) > 0) {
    regions.push({
      feature: 'shank',
      source: 'engineering',
      z_range_mm: [cut.z_range_mm[1], engineering.overall_length_mm as number],
      max_radius_mm: (engineering.shank_diameter_mm as number) / 2,
    });
  }
  for (const b of cut.bands || []) {
    const feature = BAND_FEATURE[b.role];
    if (!feature) throw new Error(`describeTool: unmapped cutting band role '${b.role}'`);
    regions.push({
      feature,
      role: b.role,
      source: 'cutting_profile',
      z_range_mm: b.z_range_mm,
      inner_radius_mm: b.inner_radius_mm,
      outer_radius_mm: b.outer_radius_mm,
    });
  }
  for (const seg of cut.center_profile || []) {
    regions.push({
      feature: 'centre_spur',
      source: 'centre_profile',
      z_range_mm: [seg.z0_mm, seg.z1_mm],
      max_radius_mm: seg.r1_mm,
    });
  }
  for (const r of regions) {
    if (!(REGION_FEATURES as readonly string[]).includes(r.feature))
      throw new Error(`describeTool: unknown region feature '${r.feature}'`);
  }
  return regions;
}

function shankStart(family: string, g: ToolGeometry): number {
  if (WIDE_SHANK_START.has(family)) return g.cutting_head_height;
  return g.cutting_length;
}

function headExtent(family: string, g: ToolGeometry): { top: number; radius: number } {
  const R = g.cutting_diameter / 2;
  if (family === 'dovetail_cutter') return { top: g.flare_height, radius: R };
  if (family === 't_slot_cutter') return { top: g.cutting_head_height, radius: R };
  if (family === 'finger_pull_cutter') return { top: g.cutting_length - g.neck_length, radius: R };
  if (WIDE_SHANK_START.has(family)) return { top: g.cutting_head_height, radius: R };
  return { top: g.cutting_length, radius: R };
}

export function describeTool(definition: ToolDef, generated: ToolGenerated): ToolDescription {
  const { family, geometry: g } = definition;
  const saw = family === 'grooving_saw_blade';
  const D = g.cutting_diameter,
    R = D / 2;
  const cut = generated.cuttingProfile;
  if (
    !cut ||
    typeof cut.kind !== 'string' ||
    !Array.isArray(cut.z_range_mm) ||
    cut.z_range_mm.length !== 2
  ) {
    throw new Error('describeTool: generator must supply cuttingProfile with kind + z_range_mm');
  }

  const engineering: ToolEngineering = { cutting_diameter_mm: D };
  let mounting: { [key: string]: unknown };
  let capabilities: { [key: string]: unknown };
  let collision: CollisionBand[];

  if (saw) {
    const seats = generated.seats;
    if (!seats || typeof seats.seatX !== 'number')
      throw new Error('describeTool: saw generator must expose seats');
    engineering.bore_diameter_mm = g.bore_diameter;
    engineering.plate_thickness_mm = g.plate_thickness;
    engineering.kerf_mm = g.kerf;
    engineering.tooth_count = g.insert_count;
    engineering.rotation_viewed_from_shank_end =
      g.rotation === 'cw' ? 'clockwise' : 'counterclockwise';
    const arbor = definition.mounting?.arbor ?? null;
    mounting = {
      kind: 'arbor_bore',
      bore_diameter_mm: g.bore_diameter,
      required_head: 'saw_aggregate',
      axis: '+Z',
      machine_compatibility: 'not_verified',
      arbor,
    };
    capabilities = { plunge: 'not_verified', ramp: 'not_verified', center_cutting: 'not_verified' };
    collision = [
      {
        role: 'plate',
        z_range_mm: [-g.plate_thickness / 2, g.plate_thickness / 2],
        radius_mm: seats.plateR,
        inner_radius_mm: seats.boreR,
      },
      {
        role: 'teeth',
        z_range_mm: [-g.kerf / 2, g.kerf / 2],
        radius_mm: R,
        inner_radius_mm: seats.seatX,
      },
    ];
    if (arbor) {
      collision.push(
        {
          role: 'arbor_journal',
          z_range_mm: [-g.plate_thickness / 2, -g.plate_thickness / 2 + arbor.pilot_length_mm],
          radius_mm: arbor.journal_diameter_mm / 2,
        },
        {
          role: 'arbor_flange',
          z_range_mm: [-g.plate_thickness / 2 - arbor.flange_thickness_mm, -g.plate_thickness / 2],
          radius_mm: arbor.flange_diameter_mm / 2,
        },
      );
    }
  } else {
    const L = g.overall_length,
      S = g.shank_diameter;
    const sStart = shankStart(family, g);
    const head = headExtent(family, g);
    engineering.overall_length_mm = L;
    engineering.cutting_length_mm =
      family === 'pcd_diamond_cutter'
        ? g.cutting_length // physical head span; bands carry the actual intervals
        : cut.z_range_mm[1] - cut.z_range_mm[0];
    engineering.shank_diameter_mm = S;
    engineering.shank_length_mm = L - sStart;
    if (NECKED.has(family)) {
      engineering.neck_diameter_mm = g.neck_diameter;
      engineering.neck_length_mm = g.neck_length;
    }
    if (g.flute_count !== undefined) engineering.flute_count = g.flute_count;
    if (g.insert_count !== undefined) engineering.insert_count = g.insert_count;
    if (family === 'pcd_diamond_cutter') {
      engineering.insert_rows = g.insert_rows;
      engineering.segments_per_row = g.insert_count / g.insert_rows;
    }
    engineering.rotation_viewed_from_shank_end =
      g.rotation === 'cw' ? 'clockwise' : 'counterclockwise';
    if (DRILL_SHANK.has(family)) engineering.handedness = g.rotation === 'cw' ? 'RH' : 'LH';

    if (family === 'compression_spiral') {
      engineering.upcut_length_mm = g.upcut_length;
      engineering.transition_z_mm = g.upcut_length;
      engineering.upcut_helix_angle_deg = g.upcut_helix_angle;
      engineering.downcut_helix_angle_deg = g.downcut_helix_angle;
    } else if (family === 'upcut_spiral' || family === 'downcut_spiral') {
      engineering.helix_angle_deg = g.helix_angle;
      engineering.helix_handedness = g.helix_handedness;
      engineering.chip_flow = family === 'upcut_spiral' ? 'toward_shank' : 'toward_tip';
    } else if (family === 'blind_hole_drill') {
      engineering.helix_angle_deg = g.helix_angle;
      engineering.spur_height_mm = g.spur_height;
      engineering.scoring_spur_height_mm = g.scoring_spur_height;
      engineering.tip_diameter_mm = g.tip_diameter;
    } else if (family === 'through_hole_drill') {
      engineering.helix_angle_deg = g.helix_angle;
      engineering.tip_angle_deg = g.tip_angle;
      engineering.tip_length_mm = g.tip_length;
      engineering.tip_diameter_mm = g.tip_diameter;
    } else if (family === 'hinge_boring_bit' || family === 'cylinder_boring_bit') {
      engineering.cutting_head_height_mm = g.cutting_head_height;
      engineering.spur_height_mm = g.spur_height;
      engineering.scoring_spur_height_mm = g.scoring_spur_height;
      engineering.tip_diameter_mm = g.tip_diameter;
    } else if (family === 'surfacing_cutter') {
      engineering.cutting_head_height_mm = g.cutting_head_height;
      engineering.insert_width_mm = g.insert_width;
      engineering.insert_thickness_mm = g.insert_thickness;
      engineering.screw_diameter_mm = g.screw_diameter;
      engineering.sweep_inner_radius_mm = D / 4;
      engineering.sweep_outer_radius_mm = R;
    } else if (family === 'ball_nose_cutter') {
      engineering.corner_radius_mm = g.corner_radius;
      engineering.helix_angle_deg = g.helix_angle;
    } else if (CONES.has(family)) {
      engineering.tip_angle_deg = g.tip_angle;
      engineering.tip_diameter_mm = g.tip_diameter;
      engineering.tip_length_mm = g.tip_length;
    } else if (family === 'roundover_cutter') {
      engineering.profile_radius_mm = g.profile_radius;
      engineering.tip_diameter_mm = g.tip_diameter;
      engineering.land_joint = 'intentional_corner';
    } else if (family === 'dovetail_cutter') {
      engineering.flare_height_mm = g.flare_height;
      engineering.angle_to_axis_deg =
        (Math.atan2((D - g.neck_diameter) / 2, g.flare_height) * 180) / Math.PI;
    } else if (family === 't_slot_cutter') {
      engineering.cutting_head_height_mm = g.cutting_head_height;
    } else if (family === 'finger_pull_cutter') {
      engineering.profile_radius_mm = g.profile_radius;
      engineering.tip_diameter_mm = g.tip_diameter;
    }

    const flat = generated.driveFlat;
    mounting = DRILL_SHANK.has(family)
      ? {
          kind: 'drill_shank',
          shank_diameter_mm: S,
          shank_length_mm: L - sStart,
          machine_compatibility: 'not_verified',
        }
      : {
          kind: 'cylindrical_shank',
          shank_diameter_mm: S,
          shank_length_mm: L - sStart,
          machine_compatibility: 'not_verified',
        };
    if (flat) {
      mounting.drive_flat_depth_mm = flat.depth;
      mounting.flat_z_start_mm = flat.zStart;
    }
    capabilities = {
      plunge: 'not_verified',
      ramp: 'not_verified',
      center_cutting: family === 'straight_cutter' ? 'not_modeled' : 'not_verified',
    };
    if (family === 'dovetail_cutter') capabilities.entry = 'open_end_or_precleared_entry_required';

    collision = [{ role: 'head', z_range_mm: [0, head.top], radius_mm: head.radius }];
    if (NECKED.has(family)) {
      collision.push({
        role: 'neck',
        z_range_mm: [head.top, g.cutting_length],
        radius_mm: g.neck_diameter / 2,
      });
    }
    collision.push({ role: 'shank', z_range_mm: [sStart, L], radius_mm: S / 2 });
  }

  return {
    drawing_revision: '03',
    source_status: 'generic_reference',
    engineering,
    mounting,
    capabilities,
    envelopes: { cutting: cut, collision },
    regions: describeRegions(generated, engineering),
  };
}
