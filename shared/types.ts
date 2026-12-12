import type { ScultaLintReport, ScultaObservation } from 'sculta-3d';

export type { ScultaLintReport, ScultaObservation };

export type Vec3 = [number, number, number];
export type Tri = [Vec3, Vec3, Vec3];

export interface Solid {
  name: string;
  tris: Tri[];
  normals: Vec3[];
  min: Vec3;
  max: Vec3;
}

export interface PaletteEntry {
  metallic: number;
  roughness: number;
  srgb: string;
}

export interface Palette {
  accents: { [key: string]: string };
  materials: { [key: string]: PaletteEntry };
}

export type SliceStationResult = {
  flutes: number;
  angles: number[];
  outerRadius: number;
  floorRadius: number;
  innerRadius: number;
};

export type AuditResult = {
  closed: boolean;
  shells: number;
  boundaryEdges: number;
  nonManifold: number;
  degenerate: number;
  duplicates: number;
  signedVolume: number;
  outward: boolean;
  eulerGenus: number;
};

export interface WitnessHelpers {
  sliceStation: (tris: Tri[], z: number) => SliceStationResult;
  auditSolid: (tris: Tri[]) => AuditResult;
}

export interface GeneratedSection {
  z: number;
  part?: string;
  expectedFlutes?: number;
  expectedSign?: number;
  expectedOuter?: number;
  expectedFloor?: number;
  expectedOuterR?: number;
  expectedAngle?: number;
  [key: string]: unknown;
}

export interface SurfaceInfo {
  family: string;
  cuttingRadius: number;
  shankRadius: number;
  coreRadius?: number;
  fluteCount: number;
  rotation?: string;
  fluteOffsetRad: number;
  mouthCenterOffset?: number;
}

export interface CuttingBand {
  role: string;
  z_range_mm: [number, number];
  inner_radius_mm?: number;
  outer_radius_mm?: number;
  [key: string]: unknown;
}

export interface CenterSeg {
  z0_mm: number;
  z1_mm: number;
  r0_mm?: number;
  r1_mm?: number;
  [key: string]: unknown;
}

export interface CuttingProfile {
  kind: string;
  z_range_mm: [number, number];
  bands?: CuttingBand[];
  center_profile?: CenterSeg[];
  [key: string]: unknown;
}

export interface GeneratedBase {
  source: string;
  parts: string[];
  seating?: [string, string][];
  genus?: { [key: string]: number };
  witness?: (solids: { [key: string]: Solid }, helpers: WitnessHelpers) => string[];
  sections?: GeneratedSection[];
  surface?: SurfaceInfo;
  phaseAtZ?: ((z: number) => number) | null;
}

export interface ToolGenerated extends GeneratedBase {
  cuttingProfile: CuttingProfile;
  surface?: SurfaceInfo;
  seats?: {
    seatX: number;
    plateR: number;
    boreR: number;
    tipFaceX?: number;
    gulletR?: number;
    [key: string]: unknown;
  };
  driveFlat?: { depth: number; zStart: number } | null;
  rows?: { perRow: number; rowH: number; insH: number };
}

export interface ArborSpec {
  journal_diameter?: number;
  journal_diameter_mm: number;
  pilot_length_mm: number;
  flange_diameter?: number;
  flange_diameter_mm: number;
  flange_thickness_mm: number;
  [key: string]: unknown;
}

export interface ToolGeometry {
  [key: string]: number | string | undefined;
  cutting_diameter: number;
  shank_diameter: number;
  overall_length: number;
  cutting_length: number;
  flute_count: number;
  helix_angle: number;
  helix_handedness?: string;
  upcut_length: number;
  upcut_helix_angle: number;
  downcut_helix_angle: number;
  spur_height: number;
  scoring_spur_height: number;
  tip_diameter: number;
  cutting_head_height: number;
  insert_count: number;
  insert_rows: number;
  insert_width: number;
  insert_thickness: number;
  screw_diameter: number;
  corner_radius: number;
  profile_radius: number;
  neck_diameter: number;
  neck_length: number;
  flare_height: number;
  bore_diameter: number;
  plate_thickness: number;
  kerf: number;
  rake_angle: number;
  relief_angle: number;
  rotation: string;
  core_diameter?: number;
  flute_depth?: number;
  tip_angle?: number;
  tip_length?: number;
  cutting_head_diameter?: number;
  drive_flat_depth?: number;
}

export interface ToolDef {
  id: string;
  family: string;
  units: string;
  geometry: ToolGeometry;
  material: { [key: string]: string };
  origin: string;
  axis: string;
  verified_manufacturer_spec: boolean;
  mounting?: { arbor?: ArborSpec };
}

export interface PullStudProfile {
  head_diameter: number;
  neck_diameter: number;
  shoulder_diameter: number;
  installed_projection_mm: number;
}

export interface HolderGeometry {
  [key: string]: number | string | boolean | [number, number] | PullStudProfile | null | undefined;
  gauge_length: number;
  flange_diameter: number;
  taper_gauge_diameter: number;
  taper_length: number;
  taper_tip_diameter: number;
  nut_diameter: number;
  nut_length: number;
  nut_slots: number;
  nose_diameter: number;
  collet_series: string;
  collet_diameter: number;
  collet_length: number;
  clamp_range_mm: [number, number];
  nut_thread: string;
  pull_stud_thread: string | null;
  wrench_flats: number | null;
  installed_tool_diameter_mm: number;
  tool_stickout_mm: number;
  internal_bore_diameter_mm: number;
  nut_type: string;
  pull_stud_profile?: PullStudProfile;
  hollow_bore_diameter: number;
  gripper_groove_diameter_mm: number;
  gripper_groove_width_mm: number;
}

export interface HolderSource {
  title: string;
  url: string;
}

export interface HolderDef {
  id: string;
  family: string;
  interface: string;
  units: string;
  axis: string;
  origin: string;
  verified_manufacturer_spec: boolean;
  geometry: HolderGeometry;
  material: { [key: string]: string };
  sources: HolderSource[];
}

export interface HolderProfile {
  outer: [number, number][];
  nutOuter: [number, number][];
  nutStart: number;
  envelope: { start_mm: number; end_mm: number; radius_mm: number }[];
  declaredContacts: [string, string][];
  zBodyTop: number;
  collet: {
    outer: [number, number][];
    frontZ: number;
    backZ: number;
    noseLen: number;
    taperLen: number;
    taperStartZ: number;
    groove: { z: number; width: number; depth: number };
    slots: { count: number; width: number; z0: number };
    [key: string]: unknown;
  };
  tool: {
    radius: number;
    innerZ: number;
    outerZ: number;
    insertionMm: number;
    minEngagementMm: number;
    [key: string]: unknown;
  };
  nutInner: {
    faceOpeningR: number;
    frontBoreR: number;
    threadBoreR: number;
    ringLandR: number;
    slotW: number;
  };
  stud: [number, number][] | null;
  boreStartZ: number;
  interfaceDims: {
    d1: number;
    d2: number;
    d3: number;
    l1: number;
    l2: number;
    f1: number;
    f2: number;
    f3: number;
  } | null;
  noseR?: number;
  nutR?: number;
  [key: string]: unknown;
}

export type WitnessFn = (solids: { [key: string]: Solid }, helpers: WitnessHelpers) => string[];

export interface GenerateOpts {
  fluteOffsetDeg?: number | null;
}

export interface HolderGenerated extends GeneratedBase {
  profile: HolderProfile;
  sections: GeneratedSection[];
}

export interface ReportLike {
  triangles: number;
  bbox_mm?: { z_min: number; z_max: number; r_max: number };
  [key: string]: unknown;
}

export interface ValidateCtx {
  definition: ToolDef | HolderDef;
  generated: ToolGenerated | HolderGenerated;
  observation: ScultaObservation;
  lint: ScultaLintReport;
  rawBytes: Buffer;
  finalBytes: Buffer;
  stepBytes: Buffer;
  svg: string;
  description: unknown;
  offsetDeg: number | null;
  tried: number;
}

export interface BuildInfo {
  description: unknown;
  offsetDeg: number | null;
  tried: number | undefined;
}

export interface BuildResult {
  def: ToolDef | HolderDef;
  rel: { [key: string]: string };
  report: ReportLike;
  offsetDeg: number | null;
}

export interface CatalogueAdapter {
  order: string[];
  loadDef(id: string, root: string): ToolDef | HolderDef;
  normalizeDefinition(raw: unknown): ToolDef | HolderDef;
  generate(
    def: ToolDef | HolderDef,
    palette: Palette,
    opts: { fluteOffsetDeg?: number | null },
  ): ToolGenerated | HolderGenerated;
  describe?(def: ToolDef | HolderDef, generated: ToolGenerated | HolderGenerated): unknown;
  validate(ctx: ValidateCtx): ReportLike;
  buildMetadata(
    def: ToolDef | HolderDef,
    generated: ToolGenerated | HolderGenerated,
    build: BuildInfo,
  ): { [key: string]: unknown };
  offsets?: number[];
  customDefinition?: boolean;
  requireBlueprintObservations?: boolean;
  checkOffset?(metadata: { [key: string]: unknown }, def: ToolDef | HolderDef): number;
  reportLine(result: BuildResult): string;
}

export interface ManifestAsset {
  id: string;
  family: string;
  interface?: string;
  origin: string;
  paths: { [key: string]: string };
  sha256: { [key: string]: string };
}

export interface Manifest {
  format_version: number;
  source_units: string;
  glb_units: string;
  source_axis: string;
  glb_axis: string;
  source_to_glb: { scale: number; axes: string[] };
  assets: ManifestAsset[];
}

export interface BuiltEntry {
  id: string;
  family: string;
  interface?: string;
  origin: string;
  rel: { [key: string]: string };
}
