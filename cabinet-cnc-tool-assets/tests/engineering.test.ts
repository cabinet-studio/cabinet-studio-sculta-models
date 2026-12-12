import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { generate, loadStockDefinition, normalizeDefinition } from '../generators/common.ts';
import { describeTool, REGION_FEATURES } from '../generators/engineering.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const palette = JSON.parse(readFileSync(join(ROOT, 'materials', 'palette.json'), 'utf8'));
import type { ArborSpec } from '../../shared/types.ts';

function stock(id: string) {
  const def = loadStockDefinition(id, ROOT);
  return { def, desc: describeTool(def, generate(def, palette)) };
}

test('compression separates cutting diameter from shank with transition data', () => {
  const { desc } = stock('compression-spiral-9.5-z3');
  assert.equal(desc.drawing_revision, '03');
  assert.equal(desc.source_status, 'generic_reference');
  assert.equal(desc.engineering.cutting_diameter_mm, 9.5);
  assert.equal(desc.engineering.shank_diameter_mm, 9.525);
  assert.equal(desc.engineering.upcut_length_mm, 6);
  assert.equal(desc.engineering.transition_z_mm, 6);
  assert.equal(desc.engineering.upcut_helix_angle_deg, 30);
  assert.equal(desc.engineering.downcut_helix_angle_deg, 30);
  assert.equal(desc.engineering.rotation_viewed_from_shank_end, 'clockwise');
  assert.equal(desc.capabilities.center_cutting, 'not_verified');
  assert.deepEqual(Object.keys(desc.envelopes).sort(), ['collision', 'cutting']);
  assert.ok(!desc.envelopes.collision.some((b) => b.radius_mm === 16), 'no fictitious holder');
});

test('semantic regions index parts, shank and cutting profile', () => {
  const { desc: blind } = stock('blind-hole-drill');
  const features = new Set(blind.regions.map((r) => r.feature));
  assert.ok(features.has('centre_spur'));
  assert.ok(features.has('cutting_lip'));
  assert.ok(features.has('scoring_spur'));
  const bandRegions = blind.regions.filter((r) => r.source === 'cutting_profile');
  assert.deepEqual(
    bandRegions.map((r) => r.z_range_mm),
    blind.envelopes.cutting.bands!.map((b) => b.z_range_mm),
  );
  for (const r of blind.regions) assert.ok(REGION_FEATURES.includes(r.feature), r.feature);
  const { desc: hinge } = stock('hinge-boring-bit');
  assert.equal(hinge.regions.filter((r) => r.feature === 'carbide_insert').length, 2);
  const { desc: saw } = stock('grooving-saw-blade');
  assert.ok(!saw.regions.some((r) => r.feature === 'shank'));
  const { desc: comp } = stock('compression-spiral-9.5-z3');
  assert.ok(comp.regions.some((r) => r.feature === 'shank'));
});

test('ball profile starts at r=0 with R4 hemisphere', () => {
  const { desc } = stock('ball-nose-cutter');
  const cut = desc.envelopes.cutting as {
    kind: string;
    profile: { kind: string; z0_mm: number; radius_mm: number }[];
    z_range_mm: [number, number];
  };
  assert.equal(cut.kind, 'revolved_profile');
  assert.equal(cut.profile[0].kind, 'arc');
  assert.equal(cut.profile[0].z0_mm, 0);
  assert.equal(cut.profile[0].radius_mm, 4);
  assert.equal(desc.engineering.corner_radius_mm, 4);
});

test('t-slot cut excludes shank and neck, ends at head top', () => {
  const { desc } = stock('t-slot-cutter');
  const cut = desc.envelopes.cutting;
  assert.deepEqual(cut.z_range_mm, [0, 5]);
  assert.equal(desc.engineering.cutting_length_mm, 5);
  const neck = desc.envelopes.collision.find((b) => b.role === 'neck')!;
  assert.equal(neck.radius_mm, 4);
});

test('saw tooth sweep is separate from bore and plate', () => {
  const { desc } = stock('grooving-saw-blade');
  const cut = desc.envelopes.cutting as {
    kind: string;
    profile: { inner_radius_mm: number; outer_radius_mm: number };
    z_range_mm: [number, number];
  };
  assert.equal(cut.kind, 'annulus');
  assert.equal(cut.profile.inner_radius_mm, 58);
  assert.equal(cut.profile.outer_radius_mm, 60);
  assert.equal(desc.engineering.bore_diameter_mm, 22);
  const plate = desc.envelopes.collision.find((b) => b.role === 'plate')!;
  assert.deepEqual(plate.z_range_mm, [-0.9, 0.9]);
  assert.equal(desc.mounting.kind, 'arbor_bore');
  assert.equal(desc.mounting.required_head, 'saw_aggregate');
  assert.equal(desc.mounting.arbor, null);
});

test('pcd retains axial gaps instead of a filled cylinder', () => {
  const { desc } = stock('pcd-diamond-cutter');
  const cut = desc.envelopes.cutting;
  assert.equal(cut.kind, 'radial_bands');
  const zs = cut.bands!.map((b) => b.z_range_mm);
  assert.deepEqual(zs, [
    [2.25, 7.75],
    [12.25, 17.75],
    [22.25, 27.75],
  ]);
  assert.ok(!('effective_edges' in desc.engineering), 'no invented effective Z');
  assert.equal(desc.engineering.insert_count, 6);
  assert.equal(desc.engineering.segments_per_row, 2);
});

test('drill handedness maps rotation to RH/LH', () => {
  const { desc } = stock('blind-hole-drill');
  assert.equal(desc.engineering.handedness, 'RH');
  assert.equal(desc.mounting.kind, 'drill_shank');
});

test('surfacing regions label screws as non-cutting, inserts as carbide', () => {
  const { desc } = stock('surfacing-cutter');
  const byPart = Object.fromEntries(
    desc.regions.filter((r) => r.part).map((r) => [r.part, r.feature]),
  );
  assert.equal(byPart.insert_01, 'carbide_insert');
  assert.equal(byPart.screw_01, 'non_cutting_surface');
  assert.equal(byPart.screw_03, 'non_cutting_surface');
});

function sawWithArbor(arbor: ArborSpec & { aggregate_id: string }) {
  const raw = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'grooving-saw-blade.json'), 'utf8'),
  );
  raw.id = 'saw-arbor-fixture';
  raw.mounting = { arbor };
  return normalizeDefinition(raw);
}

test('custom saw arbor adds mounting collision without touching blade geometry', () => {
  const def = sawWithArbor({
    aggregate_id: 'fixture-saw',
    journal_diameter_mm: 22,
    flange_diameter_mm: 40,
    flange_thickness_mm: 3,
    pilot_length_mm: 3,
  });
  const gen = generate(def, palette);
  const stockGen = generate(loadStockDefinition('grooving-saw-blade', ROOT), palette);
  assert.deepEqual(gen.parts, stockGen.parts, 'no arbor solids in native geometry');
  assert.equal(
    gen.source,
    stockGen.source.replaceAll('grooving-saw-blade', 'grooving-saw-blade'),
    'source unchanged',
  );
  const desc = describeTool(def, gen);
  const stockDesc = describeTool(loadStockDefinition('grooving-saw-blade', ROOT), stockGen);
  assert.deepEqual(desc.envelopes.cutting, stockDesc.envelopes.cutting, 'active sweep unchanged');
  const journal = desc.envelopes.collision.find((b) => b.role === 'arbor_journal')!;
  const flange = desc.envelopes.collision.find((b) => b.role === 'arbor_flange')!;
  assert.deepEqual(journal.z_range_mm, [-0.9, 2.1]);
  assert.equal(journal.radius_mm, 11);
  assert.deepEqual(flange.z_range_mm, [-3.9, -0.9]);
  assert.equal(flange.radius_mm, 20);
  assert.equal((desc.mounting.arbor as { aggregate_id: string }).aggregate_id, 'fixture-saw');
});

test('invalid arbors are rejected before any output', () => {
  const good = {
    aggregate_id: 'fixture-saw',
    journal_diameter_mm: 22,
    flange_diameter_mm: 40,
    flange_thickness_mm: 3,
    pilot_length_mm: 3,
  };
  const cases: [string, { [key: string]: unknown }][] = [
    ['empty id', { aggregate_id: '' }],
    ['journal over bore', { journal_diameter_mm: 23 }],
    ['flange under bore', { flange_diameter_mm: 22 }],
    ['flange into gullets', { flange_diameter_mm: 120 }],
    ['zero thickness', { flange_thickness_mm: 0 }],
    ['short pilot', { pilot_length_mm: 1 }],
  ];
  for (const [name, mut] of cases) {
    assert.throws(
      () => sawWithArbor({ ...good, ...mut } as ArborSpec & { aggregate_id: string }),
      /arbor|aggregate|journal|flange|pilot|thickness/i,
      name,
    );
  }
  const raw = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'compression-spiral-9.5-z3.json'), 'utf8'),
  );
  raw.mounting = { arbor: good };
  assert.throws(() => normalizeDefinition(raw), /arbor/, 'arbor only on saw');
});
