import { decodeGlb } from '../../shared/glb.ts';
import {
  auditSolid,
  minPairDistance,
  sampledInsideCount,
  sliceStation,
  solidsIntersect,
  validateSTEPFormat,
  validateSVGFormat,
  worldTriangles,
} from '../../shared/mesh.ts';
import type {
  HolderDef,
  HolderGenerated,
  PullStudProfile,
  ScultaLintReport,
  ScultaObservation,
  Tri,
} from '../../shared/types.ts';
import { taperTipZ } from '../generators/holder.ts';

export type HolderReport = {
  id: string;
  triangles: number;
  bbox_mm: { z_min: number; z_max: number; r_max: number };
  parts: {
    [key: string]: { triangles: number; bbox_mm: { z_min: number; z_max: number; r_max: number } };
  };
  sections: {
    part: string;
    z: number;
    expected_outer_r: number;
    measured_outer_r: number;
    inner_r: number;
  }[];
  glb_images: number;
  glb_materials: string[];
  envelope: unknown;
  failures: string[];
};

interface HolderValidateCtx {
  definition: HolderDef;
  generated: HolderGenerated;
  observation: ScultaObservation;
  lint: ScultaLintReport;
  rawBytes: Buffer;
  finalBytes: Buffer;
  stepBytes: Buffer;
  svg: string;
}

export function validateHolder({
  definition: def,
  generated,
  observation,
  lint,
  rawBytes,
  finalBytes,
  stepBytes,
  svg,
}: HolderValidateCtx): HolderReport {
  const failures: string[] = [];
  const g = def.geometry;
  const pm = generated.profile;
  if (!observation.ok) failures.push('sculta observation ok=false');
  for (const part of generated.parts) {
    const inv = observation.parts?.[part];
    if (!inv) {
      failures.push(`sculta part missing: ${part}`);
      continue;
    }
    if (!inv.watertight) failures.push(`${part}: not watertight`);
    if (!inv.consistent_winding) failures.push(`${part}: inconsistent winding`);
    if (inv.components !== 1) failures.push(`${part}: components=${inv.components}`);
    if (inv.non_manifold_edges || inv.boundary_edges || inv.degenerate_faces)
      failures.push(
        `${part}: NM=${inv.non_manifold_edges} B=${inv.boundary_edges} degen=${inv.degenerate_faces}`,
      );
    if (!(inv.signed_volume > 0)) failures.push(`${part}: non-positive signed volume`);
  }
  for (const f of lint.findings || []) {
    if (f.severity === 'warn') failures.push(`lint warn [${f.code}] ${f.part}: ${f.message}`);
  }
  const declared = new Set(pm.declaredContacts.map(([a, b]) => [a, b].sort().join('<->')));
  for (const c of lint.contacts || []) {
    const key = [c.a, c.b].sort().join('<->');
    if (!declared.has(key)) failures.push(`unexpected assembly contact: ${key}`);
  }

  const solids = worldTriangles(rawBytes);
  const byName = new Map(solids.map((s) => [s.name, s]));
  for (const part of generated.parts)
    if (!byName.has(part)) failures.push(`scene export missing part: ${part}`);
  const tipZ = taperTipZ(def);
  const bboxOf = (tris: Tri[]): { z_min: number; z_max: number; r_max: number } => {
    const zs = tris.flatMap((t) => t.map((v) => v[2]));
    const rs = tris.flatMap((t) => t.map((v) => Math.hypot(v[0], v[1])));
    return { z_min: Math.min(...zs), z_max: Math.max(...zs), r_max: Math.max(...rs) };
  };
  const approx = (label: string, got: number, want: number): void => {
    if (Math.abs(got - want) > 0.05) failures.push(`${label}: ${got.toFixed(3)} != ${want}`);
  };
  const parts: {
    [key: string]: { triangles: number; bbox_mm: { z_min: number; z_max: number; r_max: number } };
  } = {};
  for (const part of generated.parts) {
    const tris = byName.get(part)?.tris || [];
    if (!tris.length) {
      failures.push(`${part}: no triangles`);
      continue;
    }
    const bb = bboxOf(tris);
    parts[part] = {
      triangles: tris.length,
      bbox_mm: {
        z_min: Math.round(bb.z_min * 100) / 100,
        z_max: Math.round(bb.z_max * 100) / 100,
        r_max: Math.round(bb.r_max * 100) / 100,
      },
    };
    if (part === 'holder_body') {
      approx('holder_body z_max', bb.z_max, pm.zBodyTop);
      approx('holder_body z_min', bb.z_min, tipZ);
    }
    if (part === 'clamping_nut') {
      approx('clamping_nut z_max', bb.z_max, g.gauge_length);
      approx('clamping_nut r_max', bb.r_max, g.nut_diameter / 2);
    }
    if (part === 'collet') {
      approx('collet z_max', bb.z_max, pm.collet.frontZ);
      approx('collet r_max', bb.r_max, g.collet_diameter / 2);
    }
    if (part === 'tool_shank') {
      approx('tool_shank z_max', bb.z_max, pm.tool.outerZ);
      approx('tool_shank z_min', bb.z_min, pm.tool.innerZ);
    }
    if (part === 'pull_stud')
      approx(
        'pull_stud z_min',
        bb.z_min,
        tipZ - (g.pull_stud_profile as PullStudProfile).installed_projection_mm,
      );
  }
  const allTris = solids.flatMap((s) => s.tris);
  const asm = allTris.length ? bboxOf(allTris) : { z_min: 0, z_max: 0, r_max: 0 };

  // Independent final-GLB audit: the textured file that ships must itself be
  // closed per part, keep the raw geometry, and keep parts disjoint (declared
  // seats may carry designed clearance up to the pull-stud seat, max 1.0mm
  // on stock definitions; 1.5mm leaves margin without hiding a floated part).
  try {
    const finalSolids = worldTriangles(finalBytes);
    const finalByName = new Map(finalSolids.map((s) => [s.name, s]));
    for (const name of finalByName.keys()) {
      if (!generated.parts.includes(name)) failures.push(`final GLB unexpected part: ${name}`);
    }
    for (const part of generated.parts) {
      const s = finalByName.get(part);
      if (!s) {
        failures.push(`final GLB missing part: ${part}`);
        continue;
      }
      const a = auditSolid(s.tris);
      if (!a.closed) failures.push(`${part}: final GLB audit failed ${JSON.stringify(a)}`);
      for (const n of s.normals) {
        if (!n.every(Number.isFinite)) {
          failures.push(`${part}: non-finite shading normal`);
          break;
        }
        if (Math.abs(Math.hypot(...n) - 1) > 0.05) {
          failures.push(`${part}: non-unit shading normal`);
          break;
        }
      }
      const rawSolid = byName.get(part);
      if (rawSolid) {
        for (let k = 0; k < 3; k++) {
          if (
            Math.abs(s.min[k] - rawSolid.min[k]) > 0.06 ||
            Math.abs(s.max[k] - rawSolid.max[k]) > 0.06
          ) {
            failures.push(`${part}: final GLB bbox differs from raw export`);
            break;
          }
        }
      }
    }
    const present = generated.parts.filter((p) => finalByName.has(p));
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const A = finalByName.get(present[i])!.tris,
          B = finalByName.get(present[j])!.tris;
        if (solidsIntersect(A, B))
          failures.push(`parts ${present[i]}<->${present[j]} intersect in final GLB`);
        else if (sampledInsideCount(A, B) > 0 || sampledInsideCount(B, A) > 0)
          failures.push(`parts ${present[i]}<->${present[j]} containment in final GLB`);
      }
    }
    for (const [a, b] of pm.declaredContacts) {
      if (!finalByName.has(a) || !finalByName.has(b)) continue;
      const d = minPairDistance(finalByName.get(a)!.tris, finalByName.get(b)!.tris, 1.5);
      if (!(d <= 1.5)) failures.push(`declared seat ${a}<->${b} gap exceeds 1.5mm in final GLB`);
    }
  } catch (e) {
    failures.push(`final GLB audit: ${e instanceof Error ? e.message : String(e)}`);
  }

  const sections: {
    part: string;
    z: number;
    expected_outer_r: number;
    measured_outer_r: number;
    inner_r: number;
  }[] = [];
  for (const s of generated.sections) {
    const tris = byName.get(s.part as string)?.tris || [];
    const m = sliceStation(tris, s.z);
    sections.push({
      part: s.part as string,
      z: s.z,
      expected_outer_r: s.expectedOuterR as number,
      measured_outer_r: Math.round(m.outerRadius * 1000) / 1000,
      inner_r: Math.round(m.innerRadius * 1000) / 1000,
    });
    if (Math.abs(m.outerRadius - (s.expectedOuterR as number)) > 0.08)
      failures.push(
        `section ${s.part} z=${s.z}: outerR ${m.outerRadius.toFixed(3)} != expected ${s.expectedOuterR}`,
      );
  }

  let glbImages = 0;
  let glbMaterials: string[] = [];
  try {
    const dec = decodeGlb(finalBytes);
    glbImages = (dec.json.images || []).length;
    glbMaterials = (dec.json.materials || []).map((mm) => mm.name as string);
    if (!(dec.json.meshes || []).length) failures.push('final GLB has no meshes');
    if (!glbImages) failures.push('final GLB has no baked texture images');
    for (const m of new Set(Object.values(def.material)))
      if (!glbMaterials.includes(m)) failures.push(`final GLB missing material ${m}`);
  } catch (e) {
    failures.push(`final GLB decode: ${e instanceof Error ? e.message : String(e)}`);
  }

  failures.push(...validateSTEPFormat(stepBytes, generated.parts.length).failures);
  failures.push(...validateSVGFormat(svg).failures);

  const report = {
    id: def.id,
    triangles: allTris.length,
    bbox_mm: {
      z_min: Math.round(asm.z_min * 100) / 100,
      z_max: Math.round(asm.z_max * 100) / 100,
      r_max: Math.round(asm.r_max * 100) / 100,
    },
    parts,
    sections,
    glb_images: glbImages,
    glb_materials: glbMaterials,
    envelope: pm.envelope,
    failures,
  };
  if (failures.length) throw new Error(`${def.id} validation failed:\n- ${failures.join('\n- ')}`);
  return report;
}
