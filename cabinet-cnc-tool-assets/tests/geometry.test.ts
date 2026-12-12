import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadEngine } from '../../shared/engine.ts';
import {
  auditSolid,
  sliceStation,
  solidContainsSolid,
  solidsIntersect,
  worldTriangles,
} from '../../shared/mesh.ts';
import { generateWithRetry } from '../../shared/runner.ts';
import type { Solid, Tri, Vec3 } from '../../shared/types.ts';
import { generate, loadStockDefinition, normalizeDefinition } from '../generators/common.ts';
import { OFFSET_CANDIDATES } from '../scripts/build.ts';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const palette = JSON.parse(readFileSync(join(ROOT, 'materials', 'palette.json'), 'utf8'));

async function evalGlb(source: string) {
  const engine = await loadEngine();
  const session = engine.createSession();
  try {
    const obs = session.eval(source, { strict: true });
    assert.equal(obs.ok, true);
    return { obs, glb: Buffer.from(session.exportSceneBytes('glb')) };
  } finally {
    session.free();
  }
}

test('reference compression has true helical flutes with both signs', async () => {
  const def = loadStockDefinition('compression-spiral-9.5-z3', ROOT);
  const engine = await loadEngine();
  const { generated: gen } = await generateWithRetry(
    engine,
    generate,
    def,
    palette,
    OFFSET_CANDIDATES,
  );
  assert.deepEqual(gen.parts, ['tool_body']);
  const { obs, glb } = await evalGlb(gen.source);
  assert.match(obs.text, /WT=ok NM=0 B=0/);
  const solids = worldTriangles(glb);
  assert.equal(solids.length, 1);
  const audit = auditSolid(solids[0].tris);
  assert.equal(audit.closed, true);
  assert.equal(audit.shells, 1);
  assert.ok(Math.abs(solids[0].min[2] - 0) < 0.05);
  assert.ok(Math.abs(solids[0].max[2] - 76) < 0.05);
  for (const z of [1.5, 4.5, 8, 16, 22]) {
    const s = sliceStation(solids[0].tris, z);
    assert.equal(s.flutes, 3, `z=${z}`);
    assert.ok(Math.abs(s.outerRadius - 4.75) < 0.05, `z=${z} r=${s.outerRadius}`);
    assert.ok(Math.abs(s.floorRadius - 2.85) < 0.12, `z=${z} floor=${s.floorRadius}`);
  }
  const shank = sliceStation(solids[0].tris, 50);
  assert.equal(shank.flutes, 0);
  assert.ok(Math.abs(shank.outerRadius - 4.7625) < 0.05);
  // phase slopes: positive below transition, negative above
  const a15 = sliceStation(solids[0].tris, 1.5).angles[0];
  const a45 = sliceStation(solids[0].tris, 4.5).angles[0];
  const a8 = sliceStation(solids[0].tris, 8).angles[0];
  const a16 = sliceStation(solids[0].tris, 16).angles[0];
  const pitch = (2 * Math.PI) / 3;
  const slope = (x: number, y: number): number => {
    let d = (y - x) % pitch;
    if (d > pitch / 2) d -= pitch;
    if (d < -pitch / 2) d += pitch;
    return d;
  };
  assert.ok(slope(a15, a45) > 0.02, 'upcut slope positive');
  assert.ok(slope(a8, a16) < -0.02, 'downcut slope negative');
}, 60000);

test('ccw compression validates mirrored signs with unequal angles', async () => {
  const raw = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'compression-spiral-9.5-z3.json'), 'utf8'),
  );
  raw.id = 'compression-spiral-ccw';
  raw.geometry = {
    ...raw.geometry,
    rotation: 'ccw',
    upcut_helix_angle: 25,
    downcut_helix_angle: 35,
  };
  const def = normalizeDefinition(raw);
  const engine = await loadEngine();
  const {
    generated: gen,
    obs,
    lint,
    rawBytes,
    stepBytes,
  } = await generateWithRetry(engine, generate, def, palette, OFFSET_CANDIDATES);
  assert.ok(
    gen.sections!.filter((s) => s.z < 6 && s.expectedSign === -1).length >= 2,
    'lower stations expect -1 for ccw',
  );
  assert.ok(
    gen.sections!.filter((s) => s.z > 6 && s.expectedSign === 1).length >= 2,
    'upper stations expect +1 for ccw',
  );
  const { bakeGlb } = await import('../../shared/glb.ts');
  const { validateAsset } = await import('../scripts/validate.ts');
  const { describeTool } = await import('../generators/engineering.ts');
  const finalBytes = bakeGlb(rawBytes, gen, palette);
  const svg = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'exports',
      'blueprints',
      'compression-spiral-9.5-z3.svg',
    ),
    'utf8',
  );
  const report = validateAsset({
    definition: def,
    generated: gen,
    observation: obs,
    lint,
    rawBytes,
    finalBytes,
    stepBytes,
    svg,
    description: describeTool(def, gen),
  });
  assert.equal(report.ok, true);
}, 300000);

test('spiral tips open flutes at lips but keep the central web', async () => {
  const engine = await loadEngine();
  for (const id of ['upcut-spiral', 'straight-cutter', 'compression-spiral-9.5-z3']) {
    const def = loadStockDefinition(id, ROOT);
    const { generated: gen } = await generateWithRetry(
      engine,
      generate,
      def,
      palette,
      OFFSET_CANDIDATES,
    );
    assert.equal(typeof gen.witness, 'function', `${id}: spiral witness exists`);
    const { glb } = await evalGlb(gen.source);
    const solids = Object.fromEntries(worldTriangles(glb).map((s) => [s.name, s]));
    assert.deepEqual(
      gen.witness!(solids, { sliceStation, auditSolid }),
      [],
      `${id}: tip witness passes`,
    );
  }
}, 300000);

test('downcut, cone and dovetail witnesses pass on stock presets', async () => {
  const engine = await loadEngine();
  for (const id of [
    'downcut-spiral',
    'countersink-cutter',
    'v-groove-cutter',
    'chamfer-cutter',
    'dovetail-cutter',
  ]) {
    const def = loadStockDefinition(id, ROOT);
    const { generated: gen } = await generateWithRetry(
      engine,
      generate,
      def,
      palette,
      OFFSET_CANDIDATES,
    );
    assert.equal(typeof gen.witness, 'function', `${id}: witness exists`);
    const { glb } = await evalGlb(gen.source);
    const solids = Object.fromEntries(worldTriangles(glb).map((s) => [s.name, s]));
    assert.deepEqual(
      gen.witness!(solids, { sliceStation, auditSolid }),
      [],
      `${id}: witness passes`,
    );
  }
}, 300000);

test('blind drill cuts a brad point with opposed scoring teeth', async () => {
  const def = loadStockDefinition('blind-hole-drill', ROOT);
  const engine = await loadEngine();
  const { generated: gen } = await generateWithRetry(
    engine,
    generate,
    def,
    palette,
    OFFSET_CANDIDATES,
  );
  assert.equal(gen.cuttingProfile.kind, 'radial_bands');
  const bands = Object.fromEntries(gen.cuttingProfile.bands!.map((b) => [b.role, b]));
  assert.deepEqual(bands.scoring_spur.z_range_mm, [0.8, 1.5]);
  assert.deepEqual(bands.bottom_lips.z_range_mm, [1.5, 1.5]);
  assert.deepEqual(bands.axial_flutes.z_range_mm, [1.5, 27]);
  assert.equal(gen.cuttingProfile.center_profile![0].r0_mm, 0);
  const { glb } = await evalGlb(gen.source);
  const solids = Object.fromEntries(worldTriangles(glb).map((s) => [s.name, s]));
  assert.deepEqual(gen.witness!(solids, { sliceStation, auditSolid }), []);
}, 300000);

test('drills mirror hands and cut drive flats', async () => {
  const engine = await loadEngine();
  for (const id of ['blind-hole-drill', 'through-hole-drill']) {
    const def = loadStockDefinition(id, ROOT);
    assert.equal(def.geometry.drive_flat_depth, 0.8);
    const { generated: gen } = await generateWithRetry(
      engine,
      generate,
      def,
      palette,
      OFFSET_CANDIDATES,
    );
    assert.ok(gen.driveFlat, `${id}: driveFlat exposed`);
    assert.ok(Math.abs(gen.driveFlat!.zStart - 46.5) < 0.01);
    const { glb } = await evalGlb(gen.source);
    const t = worldTriangles(glb)[0].tris;
    const S = def.geometry.shank_diameter,
      C = def.geometry.cutting_length,
      L = def.geometry.overall_length;
    const flatX = S / 2 - 0.8;
    const ring = t
      .flat()
      .filter((v) => Math.abs(v[0] - flatX) < 0.06 && v[2] > 46.4 && v[2] < 46.6);
    assert.ok(ring.length > 4, `${id}: flat start ring at z=46.5`);
    const chord = sliceStation(t, 50);
    assert.ok(Math.abs(chord.floorRadius - flatX) < 0.06, `${id}: flat chord reads at mid-flat`);
    const mid = sliceStation(t, C + (L - C) / 2);
    assert.equal(mid.flutes, 0);
    assert.ok(Math.abs(mid.outerRadius - S / 2) < 0.05, `${id}: mid-shank stays round`);
    // handedness mirrors by regeneration, never mesh reflection
    const ccw = normalizeDefinition({
      ...JSON.parse(JSON.stringify(def)),
      id: `${id}-ccw`,
      geometry: { ...def.geometry, rotation: 'ccw' },
    });
    const { generated: genCcw } = await generateWithRetry(
      engine,
      generate,
      ccw,
      palette,
      OFFSET_CANDIDATES,
    );
    const { glb: glbCcw } = await evalGlb(genCcw.source);
    const tCcw = worldTriangles(glbCcw)[0].tris;
    const slope = (tris: Tri[]): number => {
      const a = sliceStation(tris, 10).angles[0],
        b = sliceStation(tris, 15).angles[0];
      let d = (b - a) % Math.PI;
      if (d > Math.PI / 2) d -= Math.PI;
      if (d < -Math.PI / 2) d += Math.PI;
      return d;
    };
    assert.ok(slope(t) * slope(tCcw) < 0, `${id}: ccw mirrors flute hand`);
    assert.ok(
      Math.abs(Math.abs(slope(t)) - Math.abs(slope(tCcw))) < 0.1,
      `${id}: mirrored helix magnitude matches`,
    );
  }
}, 300000);

test('boring heads seat inserts on diameter with relieved undersides', async () => {
  const engine = await loadEngine();
  for (const id of ['hinge-boring-bit', 'cylinder-boring-bit']) {
    const def = loadStockDefinition(id, ROOT);
    const { generated: gen } = await generateWithRetry(
      engine,
      generate,
      def,
      palette,
      OFFSET_CANDIDATES,
    );
    assert.equal(gen.cuttingProfile.kind, 'radial_bands');
    const bands = Object.fromEntries(gen.cuttingProfile.bands!.map((b) => [b.role, b]));
    assert.deepEqual(bands.scoring_spur.z_range_mm, [1, 2]);
    assert.deepEqual(bands.bottom_lips.z_range_mm, [2, 2]);
    const { glb } = await evalGlb(gen.source);
    const solids = Object.fromEntries(worldTriangles(glb).map((s) => [s.name, s]));
    assert.deepEqual(
      gen.witness!(solids, { sliceStation, auditSolid }),
      [],
      `${id}: boring witness passes`,
    );
  }
}, 300000);

test('surfacing cuts on inserts below a lifted body', async () => {
  const def = loadStockDefinition('surfacing-cutter', ROOT);
  const engine = await loadEngine();
  const {
    generated: gen,
    obs,
    lint,
    rawBytes,
    stepBytes,
  } = await generateWithRetry(engine, generate, def, palette, OFFSET_CANDIDATES);
  assert.equal(gen.cuttingProfile.kind, 'radial_bands');
  const { bakeGlb } = await import('../../shared/glb.ts');
  const { validateAsset } = await import('../scripts/validate.ts');
  const { describeTool } = await import('../generators/engineering.ts');
  const finalBytes = bakeGlb(rawBytes, gen, palette);
  const svg = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'exports', 'blueprints', def.id + '.svg'),
    'utf8',
  );
  const report = validateAsset({
    definition: def,
    generated: gen,
    observation: obs,
    lint,
    rawBytes,
    finalBytes,
    stepBytes,
    svg,
    description: describeTool(def, gen),
  });
  assert.equal(report.ok, true);
  assert.equal((report.topology.tool_body as { euler: number }).euler, 3);
}, 300000);

test('ball witness scales to small diameters with a near-tip sample', async () => {
  const raw = JSON.parse(readFileSync(join(ROOT, 'definitions', 'ball-nose-cutter.json'), 'utf8'));
  raw.id = 'ball-nose-tiny';
  raw.geometry = {
    ...raw.geometry,
    cutting_diameter: 2,
    shank_diameter: 2,
    core_diameter: 1.2,
    corner_radius: 1,
    cutting_length: 2.5,
    overall_length: 10,
  };
  const def = normalizeDefinition(raw);
  const engine = await loadEngine();
  const { generated: gen } = await generateWithRetry(
    engine,
    generate,
    def,
    palette,
    OFFSET_CANDIDATES,
  );
  const { glb } = await evalGlb(gen.source);
  const solids = Object.fromEntries(worldTriangles(glb).map((s) => [s.name, s]));
  assert.deepEqual(gen.witness!(solids, { sliceStation, auditSolid }), []);
  const stock = loadStockDefinition('ball-nose-cutter', ROOT);
  const { generated: genStock } = await generateWithRetry(
    engine,
    generate,
    stock,
    palette,
    OFFSET_CANDIDATES,
  );
  const near = await evalGlb(genStock.source);
  const t = worldTriangles(near.glb)[0].tris;
  const s = sliceStation(t, 0.8);
  assert.equal(s.flutes, 2);
  assert.ok(Math.abs(s.outerRadius - Math.sqrt(2 * 4 * 0.8 - 0.8 * 0.8)) < 0.06);
}, 300000);

test('roundover follows unequal minor radius with tangent joins', async () => {
  const raw = JSON.parse(readFileSync(join(ROOT, 'definitions', 'roundover-cutter.json'), 'utf8'));
  raw.id = 'roundover-custom';
  raw.geometry = { ...raw.geometry, cutting_diameter: 22, tip_diameter: 10, profile_radius: 6 };
  const def = normalizeDefinition(raw);
  const engine = await loadEngine();
  const { generated: gen } = await generateWithRetry(
    engine,
    generate,
    def,
    palette,
    OFFSET_CANDIDATES,
  );
  const { glb } = await evalGlb(gen.source);
  const solids = Object.fromEntries(worldTriangles(glb).map((s) => [s.name, s]));
  const t = solids.tool_body.tris;
  assert.ok(Math.abs(sliceStation(t, 9).outerRadius - 11) < 0.06, 'land reaches D/2 11, not 2R 12');
  assert.ok(Math.abs(sliceStation(t, 0.2).outerRadius - 5) < 0.06, 'arc starts at minor radius 5');
  assert.deepEqual(gen.witness!(solids, { sliceStation, auditSolid }), []);
}, 300000);

test('finger pull forms a lower bulb with relieved neck', async () => {
  const def = loadStockDefinition('finger-pull-cutter', ROOT);
  const engine = await loadEngine();
  const { generated: gen } = await generateWithRetry(
    engine,
    generate,
    def,
    palette,
    OFFSET_CANDIDATES,
  );
  const { glb } = await evalGlb(gen.source);
  const solids = Object.fromEntries(worldTriangles(glb).map((s) => [s.name, s]));
  const t = solids.tool_body.tris;
  assert.ok(Math.abs(sliceStation(t, 5).outerRadius - 12.5) < 0.08, 'widest at bulb equator z=5');
  assert.ok(sliceStation(t, 8.66).outerRadius < 10, 'upper lobe relieved, not top-heavy');
  const neck = sliceStation(t, 14.5);
  assert.equal(neck.flutes, 0);
  assert.ok(Math.abs(neck.outerRadius - 4) < 0.05, 'neck round at r=4');
  assert.deepEqual(gen.witness!(solids, { sliceStation, auditSolid }), []);
}, 300000);

test('t-slot cuts rim-open pockets with genus 0', async () => {
  const def = loadStockDefinition('t-slot-cutter', ROOT);
  const engine = await loadEngine();
  const {
    generated: gen,
    obs,
    lint,
    rawBytes,
    stepBytes,
  } = await generateWithRetry(engine, generate, def, palette, OFFSET_CANDIDATES);
  const { bakeGlb } = await import('../../shared/glb.ts');
  const { validateAsset } = await import('../scripts/validate.ts');
  const { describeTool } = await import('../generators/engineering.ts');
  const finalBytes = bakeGlb(rawBytes, gen, palette);
  const svg = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'exports', 'blueprints', def.id + '.svg'),
    'utf8',
  );
  const report = validateAsset({
    definition: def,
    generated: gen,
    observation: obs,
    lint,
    rawBytes,
    finalBytes,
    stepBytes,
    svg,
    description: describeTool(def, gen),
  });
  assert.equal(report.ok, true);
  assert.equal((report.topology.tool_body as { euler: number }).euler, 0);
}, 300000);

test('pcd witness verifies insert rows, angles and intervals', async () => {
  const def = loadStockDefinition('pcd-diamond-cutter', ROOT);
  const engine = await loadEngine();
  const { generated: gen } = await generateWithRetry(
    engine,
    generate,
    def,
    palette,
    OFFSET_CANDIDATES,
  );
  const { glb } = await evalGlb(gen.source);
  const solids = Object.fromEntries(worldTriangles(glb).map((s) => [s.name, s]));
  assert.deepEqual(gen.witness!(solids, { sliceStation, auditSolid }), []);
  const rot = (tris: Tri[]): number[][][] =>
    tris.map((tri: Tri): Vec3[] =>
      tri.map(([x, y, z]: Vec3): Vec3 => [(x - y) / Math.SQRT2, (x + y) / Math.SQRT2, z]),
    );
  const spin = gen.witness!(
    { ...solids, insert_01: { tris: rot(solids.insert_01.tris) } as Solid },
    { sliceStation, auditSolid },
  );
  assert.ok(
    spin.some((f) => /angle/i.test(f)),
    `witness catches rotated insert, got: ${spin}`,
  );
  const vs = solids.insert_01.tris.flat();
  const zc = vs.reduce((a, v) => a + v[2] / vs.length, 0);
  const stretch = (tris: Tri[]): number[][][] =>
    tris.map((tri: Tri): Vec3[] => tri.map(([x, y, z]: Vec3): Vec3 => [x, y, zc + (z - zc) * 1.5]));
  const wide = gen.witness!(
    { ...solids, insert_01: { tris: stretch(solids.insert_01.tris) } as Solid },
    { sliceStation, auditSolid },
  );
  assert.ok(
    wide.some((f) => /interval|span|band/i.test(f)),
    `witness catches stretched interval, got: ${wide}`,
  );
}, 300000);

test('ccw saw mirrors tooth direction with clean seats', async () => {
  const raw = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'grooving-saw-blade.json'), 'utf8'),
  );
  raw.id = 'grooving-saw-ccw';
  raw.geometry = { ...raw.geometry, rotation: 'ccw' };
  const def = normalizeDefinition(raw);
  const engine = await loadEngine();
  const {
    generated: gen,
    obs,
    lint,
    rawBytes,
    stepBytes,
  } = await generateWithRetry(engine, generate, def, palette, OFFSET_CANDIDATES);
  // mirrored rake kink sits on the rotation-correct side
  const plate = worldTriangles(rawBytes).find((s) => s.name === 'tool_body')!.tris;
  const pitch = (2 * Math.PI) / 24;
  const want = 1 - (0.4 - (((10 * Math.PI) / 180) * 0.35) / pitch);
  let found = 0;
  for (const v of plate.flat()) {
    if (Math.abs(v[2]) > 0.95 || Math.abs(Math.hypot(v[0], v[1]) - 57.8) > 0.1) continue;
    const f = (((Math.atan2(v[1], v[0]) / pitch) % 1) + 1) % 1;
    let d = Math.abs(f - want);
    if (d > 0.5) d = 1 - d;
    if (d < 0.03) found++;
  }
  assert.ok(found >= 2, 'ccw rake kink mirrored to the correct side');
  const { bakeGlb } = await import('../../shared/glb.ts');
  const { validateAsset } = await import('../scripts/validate.ts');
  const { describeTool } = await import('../generators/engineering.ts');
  const finalBytes = bakeGlb(rawBytes, gen, palette);
  const svg = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'exports',
      'blueprints',
      'grooving-saw-blade.svg',
    ),
    'utf8',
  );
  const report = validateAsset({
    definition: def,
    generated: gen,
    observation: obs,
    lint,
    rawBytes,
    finalBytes,
    stepBytes,
    svg,
    description: describeTool(def, gen),
  });
  assert.equal(report.ok, true);
  assert.equal((report.topology.tool_body as { euler: number }).euler, 1);
}, 300000);

test('custom compression changes diameter, count and length rather than scaling the stock mesh', async () => {
  const raw = JSON.parse(
    readFileSync(join(ROOT, 'definitions', 'compression-spiral-9.5-z3.json'), 'utf8'),
  );
  raw.id = 'compression-spiral-custom';
  raw.geometry = {
    ...raw.geometry,
    cutting_diameter: 8,
    core_diameter: 4.8,
    flute_count: 2,
    cutting_length: 19,
    upcut_length: 4,
  };
  const def = normalizeDefinition(raw);
  const engine = await loadEngine();
  const { generated: gen, rawBytes } = await generateWithRetry(
    engine,
    generate,
    def,
    palette,
    OFFSET_CANDIDATES,
  );
  const glb = rawBytes;
  const solids = worldTriangles(glb);
  const s2 = sliceStation(solids[0].tris, 2);
  const s10 = sliceStation(solids[0].tris, 10);
  assert.equal(s2.flutes, 2);
  assert.equal(s10.flutes, 2);
  assert.ok(Math.abs(s2.outerRadius - 4) < 0.05);
  assert.ok(Math.abs(solids[0].max[2] - 76) < 0.05);
  const shank = sliceStation(solids[0].tris, 50);
  assert.ok(Math.abs(shank.outerRadius - 4.7625) < 0.05);
  const top = sliceStation(solids[0].tris, 18.5);
  assert.equal(top.flutes, 2);
  const above = sliceStation(solids[0].tris, 19.5);
  assert.equal(above.flutes, 0);
  // CLI round-trip into an isolated output root
  const tmp = mkdtempSync(join(tmpdir(), 'cs-cnc-custom-'));
  const defPath = join(tmp, 'custom.json');
  writeFileSync(defPath, JSON.stringify(raw));
  const outDir = join(tmp, 'out');
  const proc = Bun.spawnSync([
    process.execPath,
    join(ROOT, 'scripts', 'build.ts'),
    '--definition',
    defPath,
    '--output',
    outDir,
  ]);
  assert.equal(proc.exitCode, 0, Buffer.from(proc.stderr).toString('utf8'));
  const meta = JSON.parse(
    readFileSync(join(outDir, 'metadata', 'compression-spiral-custom.json'), 'utf8'),
  );
  assert.equal(meta.geometry.cutting_diameter, 8);
  const customSvg = readFileSync(
    join(outDir, 'exports', 'blueprints', 'compression-spiral-custom.svg'),
    'utf8',
  );
  const rowYs = [...customSvg.matchAll(/y="(\d+)"/g)].map((m) => Number(m[1]));
  assert.ok(rowYs.length > 0 && !(Math.max(...rowYs) > 297), 'custom sheet rows fit');
  assert.ok(Math.abs(meta.geometry.core_diameter - 4.8) < 1e-9);
}, 300000);

test('closed shells reject intersection and containment despite clean edges', () => {
  const tet = (o: Vec3, s: number): Tri[] => {
    const [ox, oy, oz] = o;
    const v: Vec3[] = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ].map(([x, y, z]: number[]): Vec3 => [ox + x * s, oy + y * s, oz + z * s]);
    return [
      [v[0], v[2], v[1]],
      [v[0], v[1], v[3]],
      [v[0], v[3], v[2]],
      [v[1], v[2], v[3]],
    ];
  };
  assert.equal(auditSolid(tet([0, 0, 0], 2)).closed, true);
  assert.equal(solidsIntersect(tet([0, 0, 0], 2), tet([1, 0, 0], 2)), true);
  assert.equal(solidsIntersect(tet([0, 0, 0], 2), tet([5, 5, 5], 2)), false);
  assert.equal(solidContainsSolid(tet([0, 0, 0], 4), tet([0.5, 0.5, 0.5], 1)), true);
  assert.equal(solidContainsSolid(tet([0, 0, 0], 2), tet([5, 5, 5], 1)), false);
});

test('glb maps source mm z-up to gltf m y-up with continuous wrap', async () => {
  const { glb } = await evalGlb('units("mm")\ntool_body = cyl(5, 10, segs=64, z0=0) | unwrap()');
  const solids = worldTriangles(glb);
  assert.equal(solids.length, 1);
  assert.ok(Math.abs(solids[0].max[0] - 5) < 0.06);
  assert.ok(Math.abs(solids[0].max[2] - 10) < 0.05);
  assert.ok(Math.abs(solids[0].min[2] - 0) < 0.05);
  const s = sliceStation(solids[0].tris, 5);
  assert.equal(s.flutes, 0);
  assert.ok(Math.abs(s.outerRadius - 5) < 0.06);
});
