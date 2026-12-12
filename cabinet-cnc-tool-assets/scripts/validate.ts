import type { ScultaLintFinding } from 'sculta-3d';

import { decodeGlb } from '../../shared/glb.ts';
import {
  auditSolid,
  broadphase,
  pairIsNoise,
  seatsOnly,
  sliceStation,
  solidContainsSolid,
  solidsIntersect,
  triTri,
  validateGLBFormat,
  validateSTEPFormat,
  validateSVGFormat,
  WELD,
  worldTriangles,
} from '../../shared/mesh.ts';
import { sha256Hex } from '../../shared/publish.ts';
import type {
  ScultaLintReport,
  ScultaObservation,
  Solid,
  ToolDef,
  ToolGenerated,
  Vec3,
} from '../../shared/types.ts';
import type { ToolDescription } from '../generators/engineering.ts';

export type ToolReport = {
  id: string;
  family: string;
  ok: boolean;
  offsetDeg: number | null;
  tried: number;
  parts: string[];
  triangles: number;
  budget: number;
  sculta: {
    ok: boolean;
    invariants: unknown;
    lint: { clean: boolean; contacts: unknown; info: unknown[]; waived: unknown[] };
  };
  sections: { z: number; flutes: number; outerRadius: number; floorRadius: number }[];
  extents: { min: number[]; max: number[] } | null;
  seating: [string, string][];
  topology: { [key: string]: unknown };
  step: { solids: number; shells: number; surfaces: { [key: string]: number } };
  svg: { bytes: number };
  blueprint: { dimensions: number };
  glb: {
    images: { width: number; height: number }[];
    materials: string[];
    yMax: number;
    nodes: string[];
  };
  raw: { binLength: number; binSha256: string };
  visual: { reviewed: boolean; reviewRef: string };
};

interface ToolValidateCtx {
  definition: ToolDef;
  generated: ToolGenerated;
  observation: ScultaObservation;
  lint: ScultaLintReport;
  rawBytes: Buffer;
  finalBytes: Buffer;
  stepBytes: Buffer;
  svg: string;
  offsetDeg?: number | null;
  tried?: number;
  description?: ToolDescription | null;
}

const SIMPLE_BUDGET = new Set([
  'countersink_cutter',
  'v_groove_cutter',
  'chamfer_cutter',
  'roundover_cutter',
  'dovetail_cutter',
  't_slot_cutter',
  'finger_pull_cutter',
]);
const CORE_CHECK_FAMILIES = new Set([
  'compression_spiral',
  'upcut_spiral',
  'downcut_spiral',
  'straight_cutter',
  'blind_hole_drill',
  'through_hole_drill',
  'ball_nose_cutter',
]);

export function validateAsset({
  definition,
  generated,
  observation,
  lint,
  rawBytes,
  finalBytes,
  stepBytes,
  svg,
  offsetDeg = null,
  tried = 1,
  description = null,
}: ToolValidateCtx): ToolReport {
  const failures: string[] = [];
  const g = definition.geometry;
  const Rcut = g.cutting_diameter / 2;
  const saw = definition.family === 'grooving_saw_blade';

  // 1. Sculta observation + lint.
  if (!observation.ok) failures.push('sculta observation ok=false');
  for (const part of generated.parts) {
    const inv = observation.parts[part];
    if (!inv) {
      failures.push(`sculta part missing: ${part}`);
      continue;
    }
    if (!inv.watertight) failures.push(`${part}: not watertight`);
    if (!inv.consistent_winding) failures.push(`${part}: inconsistent winding`);
    if (inv.components !== 1) failures.push(`${part}: components=${inv.components}`);
    if (inv.nan_verts) failures.push(`${part}: NaN verts`);
    if (inv.non_manifold_edges || inv.boundary_edges || inv.degenerate_faces) {
      failures.push(
        `${part}: NM=${inv.non_manifold_edges} B=${inv.boundary_edges} degen=${inv.degenerate_faces}`,
      );
    }
    if (!(inv.signed_volume > 0)) failures.push(`${part}: non-positive signed volume`);
  }
  for (const name of Object.keys(observation.parts || {})) {
    if (!generated.parts.includes(name)) failures.push(`unexpected scene part: ${name}`);
  }
  // A saw plate is intentionally thin (1.8 x 120); its EXTREME_ASPECT warn is
  // waived for this family only and recorded literally below. Plate thickness,
  // kerf, bore and teeth are verified independently by slices and witnesses.
  const waived: ScultaLintFinding[] = [];
  for (const f of lint.findings || []) {
    if (f.severity === 'warn') {
      if (definition.family === 'grooving_saw_blade' && f.code === 'EXTREME_ASPECT') waived.push(f);
      else failures.push(`lint warn [${f.code}] ${f.part}: ${f.message}`);
    }
  }
  const info = (lint.findings || []).filter((f) => f.severity !== 'warn');
  const expectedSeats = new Set(
    (generated.seating || []).map(([a, b]) => [a, b].sort().join('<->')),
  );
  const actualContacts = new Set((lint.contacts || []).map((c) => [c.a, c.b].sort().join('<->')));
  for (const c of actualContacts) {
    if (!expectedSeats.has(c)) failures.push(`unexpected assembly contact: ${c}`);
  }

  // 2. Independent GLB audit.
  let solids: Solid[] = [];
  try {
    solids = worldTriangles(finalBytes);
  } catch (e) {
    failures.push(`final GLB decode: ${e instanceof Error ? e.message : String(e)}`);
  }
  const byName = new Map(solids.map((s) => [s.name, s]));
  const topology: { [key: string]: unknown } = {};
  for (const part of generated.parts) {
    const s = byName.get(part);
    if (!s) {
      failures.push(`final GLB missing solid: ${part}`);
      continue;
    }
    const a = auditSolid(s.tris);
    if (!a.closed) failures.push(`${part}: audit failed ${JSON.stringify(a)}`);
    const intended = generated.genus?.[part] ?? 0;
    topology[part] = { euler: a.eulerGenus, intended };
    if (a.eulerGenus !== intended)
      failures.push(`${part}: euler genus ${a.eulerGenus} != declared ${intended}`);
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
    // self-intersection: shortlist pairs, skip shared-vertex neighbours
    const pairs = broadphase(s.tris, s.tris);
    const wkey = (v: Vec3): string => v.map((c: number): number => Math.round(c / WELD)).join(',');
    const seenPair = new Set();
    for (const [i, j] of pairs) {
      if (i >= j) continue;
      const pk = `${i}:${j}`;
      if (seenPair.has(pk)) continue;
      seenPair.add(pk);
      const keys = new Set(s.tris[i].flatMap((v) => wkey(v)));
      if (s.tris[j].some((v) => keys.has(wkey(v)))) continue;
      const r = triTri(s.tris[i], s.tris[j]);
      if ((r === 'cross' || r === 'coplanar') && !pairIsNoise(s.tris[i], s.tris[j])) {
        failures.push(`${part}: self-intersection (${r}) tris ${i}/${j}`);
        break;
      }
    }
  }
  // collision bands must conservatively cover every physical vertex (mounting
  // assemblies excluded: they have no native solids)
  if (description) {
    const TOL = 0.06;
    const bands = (description.envelopes?.collision || []).filter(
      (b) => !b.role.startsWith('arbor_'),
    );
    for (const s of solids) {
      let bad = null;
      for (const tri of s.tris) {
        for (const v of tri) {
          const r = Math.hypot(v[0], v[1]);
          const ok = bands.some(
            (b) =>
              v[2] >= b.z_range_mm[0] - TOL &&
              v[2] <= b.z_range_mm[1] + TOL &&
              r <= b.radius_mm + TOL &&
              (b.inner_radius_mm === undefined || r >= b.inner_radius_mm - TOL),
          );
          if (!ok) {
            bad = v;
            break;
          }
        }
        if (bad) break;
      }
      if (bad)
        failures.push(
          `${s.name}: vertex [${bad.map((x) => x.toFixed(3)).join(',')}] outside collision bands`,
        );
    }
  }
  // inter-part seats vs overlap
  const names = [...byName.keys()];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const key = [names[i], names[j]].sort().join('<->');
      const A = byName.get(names[i])!.tris,
        B = byName.get(names[j])!.tris;
      if (expectedSeats.has(key)) {
        if (!seatsOnly(A, B)) failures.push(`seat pair ${key} is not clean zero-volume contact`);
      } else if (solidsIntersect(A, B) || solidContainsSolid(A, B) || solidContainsSolid(B, A)) {
        failures.push(`unexpected overlap between ${names[i]} and ${names[j]}`);
      }
    }
  }
  // every insert/screw connected to tool_body through declared seats
  if (names.length > 1) {
    const adj = new Map(names.map((n) => [n, [] as string[]]));
    for (const [a, b] of generated.seating || []) {
      if (adj.has(a) && adj.has(b)) {
        adj.get(a)!.push(b);
        adj.get(b)!.push(a);
      }
    }
    const seen = new Set(['tool_body']);
    const queue = ['tool_body'];
    while (queue.length) {
      for (const m of adj.get(queue.pop() as string) || []) {
        if (!seen.has(m)) {
          seen.add(m);
          queue.push(m);
        }
      }
    }
    for (const n of names) {
      if (!seen.has(n)) failures.push(`part ${n} not connected through declared seats`);
    }
  }
  // family-specific witnesses (tip geometry, spurs, profiles, assemblies)
  if (typeof generated.witness === 'function') {
    try {
      failures.push(...generated.witness(Object.fromEntries(byName), { sliceStation, auditSolid }));
    } catch (e) {
      failures.push(`witness error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // 3. Sections, phase, extents on tool_body (saw: plate solid).
  const main = byName.get('tool_body') || solids[0];
  const sectionResults = [];
  if (main) {
    const F = g.flute_count || generated.surface?.fluteCount || 0;
    const pitch = F ? (2 * Math.PI) / F : 2 * Math.PI;
    for (const s of generated.sections || []) {
      const m = sliceStation(main.tris, s.z);
      sectionResults.push({ z: s.z, ...m });
      if (m.flutes !== s.expectedFlutes)
        failures.push(`z=${s.z}: flutes ${m.flutes} != expected ${s.expectedFlutes}`);
      if (s.expectedOuter !== undefined) {
        if (Math.abs(m.outerRadius - s.expectedOuter) > 0.05)
          failures.push(
            `z=${s.z}: outer ${m.outerRadius.toFixed(3)} != expected ${s.expectedOuter}`,
          );
      } else if (!saw && Math.abs(m.outerRadius - Rcut) > 0.05) {
        failures.push(`z=${s.z}: outer ${m.outerRadius.toFixed(3)} != R ${Rcut}`);
      }
      if (s.expectedFloor !== undefined) {
        if (Math.abs(m.floorRadius - s.expectedFloor) > 0.12)
          failures.push(
            `z=${s.z}: floor ${m.floorRadius.toFixed(3)} != expected ${s.expectedFloor}`,
          );
      } else if (
        CORE_CHECK_FAMILIES.has(definition.family) &&
        Math.abs(m.floorRadius - (g.core_diameter as number) / 2) > 0.12
      ) {
        failures.push(
          `z=${s.z}: floor ${m.floorRadius.toFixed(3)} != core/2 ${(g.core_diameter as number) / 2}`,
        );
      }
      const phaseAtZ = generated.phaseAtZ;
      if (F && (s.expectedAngle !== undefined || phaseAtZ)) {
        const pred =
          s.expectedAngle !== undefined
            ? ((s.expectedAngle % pitch) + pitch) % pitch
            : (((phaseAtZ!(s.z) +
                (generated.surface?.fluteOffsetRad || 0) +
                (generated.surface?.mouthCenterOffset || 0)) %
                pitch) +
                pitch) %
              pitch;
        for (const a of m.angles) {
          const rel = ((a % pitch) + pitch) % pitch;
          let d = Math.abs(rel - pred) % pitch;
          if (d > pitch / 2) d = pitch - d;
          if (d > (8 * Math.PI) / 180) {
            failures.push(
              `z=${s.z}: flute angle ${((a * 180) / Math.PI).toFixed(1)} off predicted phase`,
            );
            break;
          }
        }
      }
    }
    // helix fit over same-sign runs using intermediate slices
    const stations = (generated.sections || []).filter((s) => s.expectedSign !== 0);
    const runs = [];
    for (const s of stations) {
      const last = runs[runs.length - 1];
      if (last && last.sign === s.expectedSign) last.stations.push(s.z);
      else runs.push({ sign: s.expectedSign, stations: [s.z] });
    }
    const phaseRuns = [];
    for (const run of runs) {
      if (run.stations.length < 2) continue;
      const lo = Math.min(...run.stations),
        hi = Math.max(...run.stations);
      const zs = [];
      for (let z = lo; z < hi; z += 1) zs.push(z);
      zs.push(hi);
      let total = 0;
      let prev = sliceStation(main.tris, zs[0]).angles[0];
      let ok = prev !== undefined;
      for (let k = 1; k < zs.length && ok; k++) {
        const cur = sliceStation(main.tris, zs[k]).angles[0];
        if (cur === undefined) {
          ok = false;
          break;
        }
        let d = (cur - prev) % pitch;
        if (d > pitch / 2) d -= pitch;
        if (d < -pitch / 2) d += pitch;
        total += d;
        prev = cur;
      }
      if (!ok) {
        failures.push(`phase run ${lo}..${hi}: missing flute angles`);
        continue;
      }
      phaseRuns.push({ lo, hi, totalDeg: (total * 180) / Math.PI });
      if (Math.sign(total) !== run.sign || Math.abs(total) < 0.02) {
        failures.push(`phase run ${lo}..${hi}: wrong helix sign`);
      }
      const R = generated.surface?.cuttingRadius || Rcut;
      const angleDeg = (Math.atan(Math.abs(total / (hi - lo)) * R) * 180) / Math.PI;
      const declared =
        definition.family === 'compression_spiral'
          ? lo < g.upcut_length
            ? g.upcut_helix_angle
            : g.downcut_helix_angle
          : (run.sign as number) > 0
            ? (g.upcut_helix_angle ?? g.helix_angle)
            : (g.downcut_helix_angle ?? g.helix_angle);
      if (declared && Math.abs(angleDeg - declared) > 4)
        failures.push(
          `phase run ${lo}..${hi}: helix ${angleDeg.toFixed(1)} != declared ${declared}`,
        );
    }
    // straight check (zero-phase families with a real phase function)
    if (stations.length === 0 && generated.phaseAtZ) {
      const zs = (generated.sections || []).map((s) => s.z);
      if (zs.length >= 2) {
        let total = 0;
        let prev = sliceStation(main.tris, zs[0]).angles[0];
        for (let k = 1; k < zs.length; k++) {
          const cur = sliceStation(main.tris, zs[k]).angles[0];
          let d = (cur - prev) % pitch;
          if (d > pitch / 2) d -= pitch;
          if (d < -pitch / 2) d += pitch;
          total += d;
          prev = cur;
        }
        if (Math.abs(total) > (2 * Math.PI) / 180)
          failures.push(`straight flutes drift ${((total * 180) / Math.PI).toFixed(1)}deg`);
      }
    }
    // extents (tip datum is the assembly minimum: inserts may cut below support)
    if (!saw) {
      const asmMin = Math.min(...solids.map((s) => s.min[2]));
      if (Math.abs(asmMin - 0) > 0.05) failures.push(`tip z ${asmMin.toFixed(3)} != 0`);
      if (Math.abs(main.max[2] - g.overall_length) > 0.05)
        failures.push(`top z ${main.max[2].toFixed(3)} != L ${g.overall_length}`);
      const midShank = g.cutting_length + (g.overall_length - g.cutting_length) / 2;
      const sh = sliceStation(main.tris, midShank);
      if (sh.flutes !== 0) failures.push(`shank section has ${sh.flutes} flutes`);
      if (Math.abs(sh.outerRadius - g.shank_diameter / 2) > 0.05)
        failures.push(`shank radius ${sh.outerRadius.toFixed(3)} != S/2`);
    } else {
      const allMax = Math.max(...solids.map((s) => s.max[2]));
      const allMin = Math.min(...solids.map((s) => s.min[2]));
      if (Math.abs(allMax - g.kerf / 2) > 0.05 || Math.abs(allMin + g.kerf / 2) > 0.05) {
        failures.push(
          `saw kerf extent [${allMin.toFixed(2)},${allMax.toFixed(2)}] != +/-${g.kerf / 2}`,
        );
      }
      if (
        Math.abs(main.max[2] - g.plate_thickness / 2) > 0.05 ||
        Math.abs(main.min[2] + g.plate_thickness / 2) > 0.05
      ) {
        failures.push(
          `saw plate extent [${main.min[2].toFixed(2)},${main.max[2].toFixed(2)}] != +/-${g.plate_thickness / 2}`,
        );
      }
    }
  }

  // 4. Formats + budget.
  const glb = validateGLBFormat(finalBytes, definition);
  failures.push(...glb.failures);
  const matNames = new Set(
    (decodeGlb(finalBytes).json.materials || []).map((m) => m.name as string),
  );
  for (const mid of Object.values(definition.material)) {
    if (!matNames.has(mid)) failures.push(`final GLB missing material role ${mid}`);
  }
  const step = validateSTEPFormat(stepBytes, generated.parts.length);
  failures.push(...step.failures);
  const svgRep = validateSVGFormat(svg);
  failures.push(...svgRep.failures);
  const budget = SIMPLE_BUDGET.has(definition.family) ? 10000 : 30000;
  if (glb.triangles > budget) failures.push(`triangle budget ${glb.triangles} > ${budget}`);

  // 5. Raw preservation signature.
  const rawDec = decodeGlb(rawBytes);
  const finalDec = decodeGlb(finalBytes);
  const rawSig = { binLength: rawDec.bin.length, binSha256: sha256Hex(rawDec.bin) };
  if (!finalDec.bin.subarray(0, rawDec.bin.length).equals(rawDec.bin)) {
    failures.push('final BIN prefix differs from raw native export');
  }
  const rawMats = (rawDec.json.materials || []).map((m) => m.name as string).sort();
  const finalMats = [
    ...new Set((finalDec.json.materials || []).map((m) => m.name as string)),
  ].sort();
  for (const n of rawMats) {
    if (!finalMats.includes(n)) failures.push(`final GLB lost native material ${n}`);
  }

  if (failures.length) {
    throw new Error(`validation failed for ${definition.id}:\n- ${failures.join('\n- ')}`);
  }
  return {
    id: definition.id,
    family: definition.family,
    ok: true,
    offsetDeg,
    tried,
    parts: generated.parts,
    triangles: glb.triangles,
    budget,
    sculta: {
      ok: observation.ok,
      invariants: observation.parts,
      lint: { clean: lint.clean, contacts: lint.contacts || [], info, waived },
    },
    sections: sectionResults.map((s) => ({
      z: s.z,
      flutes: s.flutes,
      outerRadius: +s.outerRadius.toFixed(4),
      floorRadius: +s.floorRadius.toFixed(4),
    })),
    extents: main
      ? { min: main.min.map((v) => +v.toFixed(4)), max: main.max.map((v) => +v.toFixed(4)) }
      : null,
    seating: generated.seating || [],
    topology,
    step: { solids: step.solids, shells: step.shells, surfaces: step.surfaces },
    svg: { bytes: svgRep.bytes },
    blueprint: { dimensions: svgRep.dimensions },
    glb: { images: glb.images, materials: [...matNames], yMax: glb.yMax, nodes: glb.nodes },
    raw: rawSig,
    visual: { reviewed: false, reviewRef: 'validation/visual-review.json' },
  };
}
