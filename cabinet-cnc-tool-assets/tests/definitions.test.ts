import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isSafeId } from '../../shared/definition.ts';
import { customSvg } from '../../shared/runner.ts';
import { CATALOG_ORDER, loadStockDefinition, normalizeDefinition } from '../generators/common.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('stock reference loads with exact preset values', () => {
  const def = loadStockDefinition('compression-spiral-9.5-z3', ROOT);
  assert.equal(def.geometry.cutting_diameter, 9.5);
  assert.equal(def.geometry.shank_diameter, 9.525);
  assert.equal(def.geometry.overall_length, 76);
  assert.equal(def.geometry.cutting_length, 25);
  assert.equal(def.geometry.flute_count, 3);
  assert.equal(def.family, 'compression_spiral');
  assert.equal(def.units, 'mm');
});

test('custom fallback sheet fits every geometry row', () => {
  const def = loadStockDefinition('blind-hole-drill', ROOT);
  const svg = customSvg(def);
  const ys = [...svg.matchAll(/y="(\d+)"/g)].map((m) => Number(m[1]));
  const numeric = Object.values(def.geometry).filter((v) => typeof v === 'number').length;
  assert.equal(ys.length, numeric + 2);
  assert.ok(!(Math.max(...ys) > 297), 'last row inside the 297-unit sheet');
});

test('rejects non-numeric and out-of-range helix angles', () => {
  const raw = JSON.parse(readFileSync(join(ROOT, 'definitions', 'upcut-spiral.json'), 'utf8'));
  for (const bad of [null, '-30', 0, 61]) {
    const clone = JSON.parse(JSON.stringify(raw));
    clone.geometry.helix_angle = bad;
    assert.throws(() => normalizeDefinition(clone), /helix_angle/);
  }
});

test('core diameter and flute depth normalize equivalently', () => {
  const a = loadStockDefinition('upcut-spiral', ROOT);
  assert.equal(a.geometry.core_diameter, 3.7);
  assert.ok(Math.abs((a.geometry.flute_depth as number) - (6.35 - 3.7) / 2) < 1e-9);
  const raw = JSON.parse(readFileSync(join(ROOT, 'definitions', 'upcut-spiral.json'), 'utf8'));
  delete raw.geometry.core_diameter;
  raw.geometry.flute_depth = (6.35 - 3.7) / 2;
  const b = normalizeDefinition(raw);
  assert.ok(Math.abs((b.geometry.core_diameter as number) - 3.7) < 1e-9);
});

test('taper tip angle and tip length normalize equivalently', () => {
  const raw = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'countersink-cutter.json'), 'utf8'),
  );
  const a = normalizeDefinition(raw);
  assert.ok(
    (a.geometry.tip_length as number) > 0 &&
      (a.geometry.tip_length as number) <= a.geometry.cutting_length,
  );
  const alt = JSON.parse(JSON.stringify(raw));
  delete alt.geometry.tip_angle;
  alt.geometry.tip_length = a.geometry.tip_length as number;
  const b = normalizeDefinition(alt);
  assert.ok(Math.abs((b.geometry.tip_angle as number) - 90) < 0.5);
});

test('rejects invalid core, upcut, count, ids, bore and kerf', () => {
  const ref = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'compression-spiral-9.5-z3.json'), 'utf8'),
  );
  assert.throws(
    () => normalizeDefinition({ ...ref, geometry: { ...ref.geometry, core_diameter: 0 } }),
    /core_diameter/,
  );
  assert.throws(
    () => normalizeDefinition({ ...ref, geometry: { ...ref.geometry, upcut_length: 25 } }),
    /upcut_length/,
  );
  assert.throws(
    () => normalizeDefinition({ ...ref, geometry: { ...ref.geometry, flute_count: 1 } }),
    /flute_count/,
  );
  assert.equal(isSafeId('../evil'), false);
  assert.equal(isSafeId('ok-id.9'), true);
  const saw = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'grooving-saw-blade.json'), 'utf8'),
  );
  assert.throws(
    () => normalizeDefinition({ ...saw, geometry: { ...saw.geometry, bore_diameter: 200 } }),
    /bore/,
  );
  assert.throws(
    () => normalizeDefinition({ ...saw, geometry: { ...saw.geometry, kerf: 0.5 } }),
    /kerf/,
  );
  const contra = JSON.parse(JSON.stringify(ref));
  contra.geometry.flute_depth = 0.1;
  assert.throws(() => normalizeDefinition(contra), /flute_depth/);
  const blind = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'blind-hole-drill.json'), 'utf8'),
  );
  assert.throws(
    () =>
      normalizeDefinition({ ...blind, geometry: { ...blind.geometry, scoring_spur_height: 2 } }),
    /scoring_spur_height/,
  );
  assert.throws(
    () => normalizeDefinition({ ...blind, geometry: { ...blind.geometry, drive_flat_depth: 9 } }),
    /drive_flat_depth/,
  );
  const hinge = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'hinge-boring-bit.json'), 'utf8'),
  );
  assert.throws(
    () => normalizeDefinition({ ...hinge, geometry: { ...hinge.geometry, spur_height: 12 } }),
    /spur_height/,
  );
  const finger = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'finger-pull-cutter.json'), 'utf8'),
  );
  assert.throws(
    () => normalizeDefinition({ ...finger, geometry: { ...finger.geometry, cutting_length: 9 } }),
    /upper span/,
  );
  assert.doesNotThrow(() =>
    normalizeDefinition({ ...finger, geometry: { ...finger.geometry, cutting_length: 11 } }),
  );
  const tslot = JSON.parse(readFileSync(join(ROOT, 'definitions', 't-slot-cutter.json'), 'utf8'));
  assert.throws(
    () => normalizeDefinition({ ...tslot, geometry: { ...tslot.geometry, neck_diameter: 19.6 } }),
    /room/,
  );
  const sawCap = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'grooving-saw-blade.json'), 'utf8'),
  );
  assert.throws(
    () => normalizeDefinition({ ...sawCap, geometry: { ...sawCap.geometry, insert_count: 257 } }),
    /insert_count/,
  );
  const pcdCap = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'pcd-diamond-cutter.json'), 'utf8'),
  );
  assert.throws(
    () =>
      normalizeDefinition({
        ...pcdCap,
        geometry: { ...pcdCap.geometry, insert_count: 999, insert_rows: 1 },
      }),
    /insert_count/,
  );
});

test('invalid custom build leaves output path and catalogue unchanged', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'cs-cnc-def-'));
  const bad = JSON.parse(readFileSync(join(ROOT, 'definitions', 'upcut-spiral.json'), 'utf8'));
  bad.id = 'upcut-spiral-custom-bad';
  bad.geometry.core_diameter = 0;
  const defPath = join(tmp, 'bad.json');
  writeFileSync(defPath, JSON.stringify(bad));
  const outDir = join(tmp, 'out');
  const before = readdirSync(ROOT).sort();
  const proc = Bun.spawnSync([
    process.execPath,
    join(ROOT, 'scripts', 'build.ts'),
    '--definition',
    defPath,
    '--output',
    outDir,
  ]);
  const failed = proc.exitCode !== 0;
  assert.equal(failed, true);
  assert.equal(existsSync(outDir), false);
  assert.deepEqual(readdirSync(ROOT).sort(), before);
});

test('catalogue lists 19 presets in P0/P1/P2 order', () => {
  assert.equal(CATALOG_ORDER.length, 19);
  assert.equal(CATALOG_ORDER[0], 'compression-spiral-9.5-z3');
  assert.equal(CATALOG_ORDER[6], 'hinge-boring-bit');
  assert.equal(CATALOG_ORDER[13], 'ball-nose-cutter');
  assert.equal(CATALOG_ORDER[18], 'grooving-saw-blade');
});
