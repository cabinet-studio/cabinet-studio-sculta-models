import { worldTriangles, sliceStation, sha256Hex } from '../../cabinet-cnc-tool-assets/scripts/validate.mjs';
import { decodeGlb } from '../../cabinet-cnc-tool-assets/scripts/glb.mjs';
import { taperTipZ } from '../generators/holder.mjs';

export { sha256Hex };

export function validateHolder({ definition: def, generated, observation, lint, rawBytes, finalBytes, stepBytes, svg }) {
  const failures = [];
  const g = def.geometry;
  const pm = generated.profile;
  if (!observation.ok) failures.push('sculta observation ok=false');
  for (const part of generated.parts) {
    const inv = observation.parts?.[part];
    if (!inv) { failures.push(`sculta part missing: ${part}`); continue; }
    if (!inv.watertight) failures.push(`${part}: not watertight`);
    if (!inv.consistent_winding) failures.push(`${part}: inconsistent winding`);
    if (inv.components !== 1) failures.push(`${part}: components=${inv.components}`);
    if (inv.non_manifold_edges || inv.boundary_edges || inv.degenerate_faces) failures.push(`${part}: NM=${inv.non_manifold_edges} B=${inv.boundary_edges} degen=${inv.degenerate_faces}`);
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
  for (const part of generated.parts) if (!byName.has(part)) failures.push(`scene export missing part: ${part}`);
  const tipZ = taperTipZ(def);
  const bboxOf = (tris) => {
    const zs = tris.flatMap((t) => t.map((v) => v[2]));
    const rs = tris.flatMap((t) => t.map((v) => Math.hypot(v[0], v[1])));
    return { z_min: Math.min(...zs), z_max: Math.max(...zs), r_max: Math.max(...rs) };
  };
  const approx = (label, got, want) => { if (Math.abs(got - want) > 0.05) failures.push(`${label}: ${got.toFixed(3)} != ${want}`); };
  const parts = {};
  for (const part of generated.parts) {
    const tris = byName.get(part)?.tris || [];
    if (!tris.length) { failures.push(`${part}: no triangles`); continue; }
    const bb = bboxOf(tris);
    parts[part] = { triangles: tris.length, bbox_mm: { z_min: Math.round(bb.z_min * 100) / 100, z_max: Math.round(bb.z_max * 100) / 100, r_max: Math.round(bb.r_max * 100) / 100 } };
    if (part === 'holder_body') { approx('holder_body z_max', bb.z_max, pm.zBodyTop); approx('holder_body z_min', bb.z_min, tipZ); }
    if (part === 'clamping_nut') { approx('clamping_nut z_max', bb.z_max, g.gauge_length); approx('clamping_nut r_max', bb.r_max, g.nut_diameter / 2); }
    if (part === 'collet') { approx('collet z_max', bb.z_max, pm.collet.frontZ); approx('collet r_max', bb.r_max, g.collet_diameter / 2); }
    if (part === 'tool_shank') { approx('tool_shank z_max', bb.z_max, pm.tool.outerZ); approx('tool_shank z_min', bb.z_min, pm.tool.innerZ); }
    if (part === 'pull_stud') approx('pull_stud z_min', bb.z_min, tipZ - g.pull_stud_profile.installed_projection_mm);
  }
  const allTris = solids.flatMap((s) => s.tris);
  const asm = allTris.length ? bboxOf(allTris) : { z_min: 0, z_max: 0, r_max: 0 };

  const sections = [];
  for (const s of generated.sections) {
    const tris = byName.get(s.part)?.tris || [];
    const m = sliceStation(tris, s.z);
    sections.push({ part: s.part, z: s.z, expected_outer_r: s.expectedOuterR, measured_outer_r: Math.round(m.outerRadius * 1000) / 1000, inner_r: Math.round(m.innerRadius * 1000) / 1000 });
    if (Math.abs(m.outerRadius - s.expectedOuterR) > 0.08) failures.push(`section ${s.part} z=${s.z}: outerR ${m.outerRadius.toFixed(3)} != expected ${s.expectedOuterR}`);
  }

  let glbImages = 0, glbMaterials = [];
  try {
    const dec = decodeGlb(finalBytes);
    glbImages = (dec.json.images || []).length;
    glbMaterials = (dec.json.materials || []).map((mm) => mm.name);
    if (!(dec.json.meshes || []).length) failures.push('final GLB has no meshes');
    if (!glbImages) failures.push('final GLB has no baked texture images');
    for (const m of [def.material.body, def.material.nut, def.material.collet]) if (!glbMaterials.includes(m)) failures.push(`final GLB missing material ${m}`);
  } catch (e) { failures.push(`final GLB decode: ${e.message}`); }

  const step = Buffer.from(stepBytes).toString('utf8');
  if (stepBytes.length < 1000 || !step.includes('CLOSED_SHELL')) failures.push(`STEP export suspicious (${stepBytes.length} bytes)`);

  if (!svg.startsWith('<?xml') || !svg.includes('SECTION A–A') || !svg.includes('REV 02') || !svg.includes(String(g.gauge_length))) failures.push('blueprint SVG missing REV02 section/GL dimension');

  const report = {
    id: def.id, triangles: allTris.length,
    bbox_mm: { z_min: Math.round(asm.z_min * 100) / 100, z_max: Math.round(asm.z_max * 100) / 100, r_max: Math.round(asm.r_max * 100) / 100 },
    parts, sections, glb_images: glbImages, glb_materials: glbMaterials,
    envelope: pm.envelope, failures,
  };
  if (failures.length) throw new Error(`${def.id} validation failed:\n- ${failures.join('\n- ')}`);
  return report;
}
