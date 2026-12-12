import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadEngine } from '../../shared/engine.ts';
import {
  sliceStation,
  solidsIntersect,
  validateSVGFormat,
  worldTriangles,
} from '../../shared/mesh.ts';
import type { HolderDef, Tri, Vec3 } from '../../shared/types.ts';
import {
  CATALOG_ORDER,
  generate,
  loadStockDefinition,
  normalizeDefinition,
  profileModel,
  radiusAt,
  taperTipZ,
} from '../generators/holder.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const palette = JSON.parse(readFileSync(join(ROOT, 'materials', 'palette.json'), 'utf8'));

test('catalogue lists 8 holders', () => {
  assert.equal(CATALOG_ORDER.length, 8);
  assert.equal(CATALOG_ORDER[0], 'iso20-er16');
  assert.equal(CATALOG_ORDER[7], 'hsk63f-er32');
});

test('all stock definitions normalize with sources', () => {
  for (const id of CATALOG_ORDER) {
    const def = loadStockDefinition(id, ROOT);
    assert.equal(def.units, 'mm');
    assert.ok(def.sources.length >= 3, id);
    assert.ok(def.geometry.installed_tool_diameter_mm > 0, id);
    assert.ok(def.material.collet && def.material.tool, id);
  }
});

test('normalize rejects taper mismatch, clamp/tool overflow, nut type, missing profiles', () => {
  const base = loadStockDefinition('iso30-er32', ROOT);
  const bad = (mut: (d: HolderDef) => void, re: RegExp): void => {
    const d = JSON.parse(JSON.stringify(base)) as HolderDef;
    mut(d);
    assert.throws(() => normalizeDefinition(d), re);
  };
  bad((d) => {
    d.geometry.taper_tip_diameter = 25;
  }, /taper_tip_diameter/);
  bad((d) => {
    d.geometry.clamp_range_mm = [2, 25];
  }, /capacity/);
  bad((d) => {
    d.geometry.installed_tool_diameter_mm = 25;
  }, /installed_tool/);
  bad((d) => {
    d.geometry.nut_type = 'hex';
  }, /only slotted/);
  bad((d) => {
    delete d.geometry.pull_stud_profile;
  }, /pull_stud_profile/);
  bad((d) => {
    d.geometry.nose_diameter = 49;
  }, /nose_diameter/);
  bad((d) => {
    d.material.nut = 'unobtainium';
  }, /unknown material/);
  const hsk = loadStockDefinition('hsk63f-er32', ROOT);
  const d2 = JSON.parse(JSON.stringify(hsk));
  d2.geometry.pull_stud_thread = 'M12x1.75';
  assert.throws(() => normalizeDefinition(d2), /no pull stud/);
  const d3 = JSON.parse(JSON.stringify(hsk));
  delete d3.geometry.gripper_groove_diameter_mm;
  assert.throws(() => normalizeDefinition(d3), /gripper_groove/);
});

test('envelope spans gauge length with published max radius', () => {
  const cases = {
    'iso20-er16': [49.8, 16],
    'iso20-er20': [49.8, 17.5],
    'iso30-er32': [60, 25],
    'iso30-er40': [60, 31.5],
    'hsk63f-er32': [70, 31.5],
  };
  for (const [id, [gl, rmax]] of Object.entries(cases)) {
    const { envelope } = profileModel(loadStockDefinition(id, ROOT));
    assert.equal(envelope[0].start_mm, 0, id);
    assert.equal(envelope.at(-1)!.end_mm, gl, id);
    assert.equal(Math.max(...envelope.map((s) => s.radius_mm)), rmax, id);
    for (let i = 1; i < envelope.length; i++)
      assert.equal(envelope[i].start_mm, envelope[i - 1].end_mm, `${id} band ${i} contiguous`);
  }
});

test('taperTipZ: uniform taper_length below gauge plane', () => {
  assert.equal(taperTipZ(loadStockDefinition('iso20-er16', ROOT)), -35);
  assert.equal(taperTipZ(loadStockDefinition('iso30-er32', ROOT)), -48);
  assert.equal(taperTipZ(loadStockDefinition('hsk63f-er32', ROOT)), -25);
});

test('no body protrusion through nut chamfer on any holder', () => {
  for (const id of CATALOG_ORDER) {
    const def = loadStockDefinition(id, ROOT);
    const pm = profileModel(def);
    for (let z = pm.nutStart + 0.25; z <= def.geometry.gauge_length; z += 0.25) {
      if (z > pm.zBodyTop) continue;
      assert.ok(
        radiusAt(pm.outer, z) <= radiusAt(pm.nutOuter, z) + 1e-9,
        `${id} z=${z.toFixed(2)}`,
      );
    }
  }
});

test('collet seat taper is 8 degree half-angle', () => {
  for (const id of CATALOG_ORDER) {
    const pm = profileModel(loadStockDefinition(id, ROOT));
    const [, p1, p2] = pm.collet.outer;
    const slope = Math.abs((p2[0] - p1[0]) / (p2[1] - p1[1]));
    assert.ok(Math.abs(slope - Math.tan((8 * Math.PI) / 180)) < 0.002, `${id} slope ${slope}`);
  }
});

test('generated source is multi-part assembly with per-part sections', () => {
  const iso = generate(loadStockDefinition('iso30-er32', ROOT), palette);
  assert.deepEqual(iso.parts, ['holder_body', 'clamping_nut', 'collet', 'tool_shank', 'pull_stud']);
  const hsk = generate(loadStockDefinition('hsk63f-er32', ROOT), palette);
  assert.deepEqual(hsk.parts, ['holder_body', 'clamping_nut', 'collet', 'tool_shank']);
  for (const gen of [iso, hsk]) {
    assert.ok(
      gen.source.includes('section(holder_body,') && gen.source.includes('section(collet,'),
    );
    assert.ok(gen.sections.every((s) => gen.parts.includes(s.part as string)));
  }
});

test('solidcraft blueprint svg is the canonical A3 sheet', () => {
  const svg = readFileSync(join(ROOT, 'exports', 'blueprints', 'iso20-er16.svg'), 'utf8');
  const res = validateSVGFormat(svg);
  assert.deepEqual(res.failures, []);
  assert.ok(res.dimensions > 0);
});

test('empty A3 sheet fails svg format validation', () => {
  const empty =
    '\u003c?xml version="1.0"?>\n' +
    '\u003csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 297">\u003c/svg>';
  const res = validateSVGFormat(empty);
  assert.ok(res.failures.some((f) => f.includes('dimension')));
});

test('strict eval: all 8 assemblies watertight and disjoint', async () => {
  const engine = await loadEngine();
  for (const id of CATALOG_ORDER) {
    const def = loadStockDefinition(id, ROOT);
    const gen = generate(def, palette);
    const pm = gen.profile;
    const session = engine.createSession();
    try {
      const obs = session.eval(gen.source, { strict: true });
      assert.ok(obs.ok, id);
      assert.deepEqual(Object.keys(obs.parts).sort(), [...gen.parts].sort(), id);
      for (const part of gen.parts) {
        const inv = session.invariants(part);
        assert.equal(inv.watertight, true, `${id} ${part}`);
        assert.equal(inv.components, 1, `${id} ${part}`);
      }
      const lint = session.lint();
      assert.equal(
        (lint.findings || []).filter((f) => f.severity === 'warn').length,
        0,
        `${id} lint warns: ${JSON.stringify(lint.findings)}`,
      );
      const declared = new Set(pm.declaredContacts.map(([a, b]) => [a, b].sort().join('<->')));
      for (const c of lint.contacts || [])
        assert.ok(declared.has([c.a, c.b].sort().join('<->')), `${id} contact ${c.a}<->${c.b}`);
      const solids = Object.fromEntries(
        worldTriangles(Buffer.from(session.exportSceneBytes('glb'))).map((s) => [s.name, s.tris]),
      );
      const bb = (tris: Tri[]): { zmax: number; zmin: number; rmax: number } => ({
        zmax: Math.max(...tris.flatMap((t: Tri): number[] => t.map((v: Vec3): number => v[2]))),
        zmin: Math.min(...tris.flatMap((t: Tri): number[] => t.map((v: Vec3): number => v[2]))),
        rmax: Math.max(
          ...tris.flatMap((t: Tri): number[] => t.map((v: Vec3): number => Math.hypot(v[0], v[1]))),
        ),
      });
      assert.ok(
        Math.abs(bb(solids.clamping_nut).zmax - def.geometry.gauge_length) < 0.05,
        `${id} nut zmax`,
      );
      assert.ok(
        Math.abs(
          bb(solids.tool_shank).zmax - (def.geometry.gauge_length + def.geometry.tool_stickout_mm),
        ) < 0.05,
        `${id} tool zmax`,
      );
      assert.ok(
        Math.abs(bb(solids.collet).rmax - def.geometry.collet_diameter / 2) < 0.05,
        `${id} collet rmax`,
      );
      assert.ok(Math.abs(bb(solids.holder_body).zmax - pm.zBodyTop) < 0.05, `${id} body zmax`);
      for (let i = 0; i < gen.parts.length; i++) {
        for (let j = i + 1; j < gen.parts.length; j++) {
          assert.equal(
            solidsIntersect(solids[gen.parts[i]], solids[gen.parts[j]]),
            false,
            `${id} ${gen.parts[i]}<->${gen.parts[j]} disjoint`,
          );
        }
      }
      const taperMid = gen.sections.find((s) => s.part === 'collet')!;
      assert.ok(
        Math.abs(
          sliceStation(solids.collet, taperMid.z).outerRadius - (taperMid.expectedOuterR as number),
        ) < 0.08,
        `${id} collet section`,
      );
    } finally {
      session.free();
    }
  }
});

test('manifest inventories all 8 with existing artifacts', () => {
  const m = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8')) as {
    assets: { id: string; paths: { [key: string]: string } }[];
  };
  assert.deepEqual(
    m.assets.map((a) => a.id),
    CATALOG_ORDER,
  );
  for (const a of m.assets)
    for (const rel of Object.values(a.paths)) assert.ok(existsSync(join(ROOT, rel)), rel);
});
