import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEngine, generateWithRetry } from '../scripts/build.mjs';
import { worldTriangles, sliceSection } from '../scripts/validate.mjs';
import { projectVisibleEdges, renderBlueprint, radialSectionZ } from '../scripts/blueprint.mjs';
import { loadStockDefinition, normalizeDefinition, generate } from '../generators/common.mjs';
import { describeTool } from '../generators/engineering.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const palette = JSON.parse(readFileSync(join(ROOT, 'materials', 'palette.json'), 'utf8'));

async function renderStock(id) {
  const def = loadStockDefinition(id, ROOT);
  const engine = await loadEngine();
  const { generated } = await generateWithRetry(engine, generate, def, palette);
  const { solids } = await evalSolids(generated.source);
  return { def, out: renderBlueprint(def, describeTool(def, generated), solids) };
}

async function evalSolids(source) {
  const engine = await loadEngine();
  const session = engine.createSession();
  try {
    const obs = session.eval(source, { strict: true });
    assert.equal(obs.ok, true);
    const raw = Buffer.from(session.exportSceneBytes('glb'));
    const svg = session.exportSceneSvg();
    return { solids: worldTriangles(raw), svg };
  } finally { session.free(); }
}

function legacyFrontMaxVert(svg) {
  const groups = [...svg.matchAll(/<g stroke="#0f172a"[^>]*>(.*?)<\/g>/gs)].map((m) => m[1]);
  assert.ok(groups.length >= 1);
  const lines = [...groups[0].matchAll(/x1="([\d.\-]+)" y1="([\d.\-]+)" x2="([\d.\-]+)" y2="([\d.\-]+)"/g)]
    .map((m) => m.slice(1).map(Number));
  let maxVert = 0;
  for (const [x1, y1, x2, y2] of lines) {
    if (Math.abs(x1 - x2) < 1.0) maxVert = Math.max(maxVert, Math.abs(y1 - y2));
  }
  const ys = lines.flatMap(([, y1, , y2]) => [y1, y2]);
  return { maxVert, span: Math.max(...ys) - Math.min(...ys) };
}

// Unioned length of near-vertical segments at x≈target.
function vertCoverage(segs, target, tol = 0.06, dxTol = 0.08) {
  const iv = [];
  for (const [x0, y0, x1, y1] of segs) {
    if (Math.abs(x0 - x1) > dxTol) continue;
    if (Math.abs((x0 + x1) / 2 - target) > tol) continue;
    iv.push([Math.min(y0, y1), Math.max(y0, y1)]);
  }
  iv.sort((a, b) => a[0] - b[0]);
  let total = 0, cur = null;
  for (const [a, b] of iv) {
    if (!cur || a > cur[1] + 1e-6) { if (cur) total += cur[1] - cur[0]; cur = [a, b]; }
    else cur[1] = Math.max(cur[1], b);
  }
  if (cur) total += cur[1] - cur[0];
  return total;
}

function boxTris(cx, cy, cz, sx, sy, sz) {
  const x0 = cx - sx / 2, x1 = cx + sx / 2;
  const y0 = cy - sy / 2, y1 = cy + sy / 2;
  const z0 = cz - sz / 2, z1 = cz + sz / 2;
  // Outward-wound quads (each split into two CCW-from-outside triangles).
  const quads = [
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], // bottom (-z)
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], // top (+z)
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], // back (+y)
    [[x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [x0, y0, z0]], // front (-y)
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], // right (+x)
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], // left (-x)
  ];
  // Verify CCW-from-outside: flip quads whose normal points inward.
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const out = [];
  for (let q of quads) {
    const n = cross(sub(q[1], q[0]), sub(q[2], q[0]));
    const c = [(q[0][0] + q[2][0]) / 2 - cx, (q[0][1] + q[2][1]) / 2 - cy, (q[0][2] + q[2][2]) / 2 - cz];
    if (dot(n, c) < 0) q = [q[0], q[3], q[2], q[1]];
    out.push([q[0], q[1], q[2]], [q[0], q[2], q[3]]);
  }
  return out;
}

const SIDE = { dir: [0, -1, 0], up: [0, 0, 1] };
const CUTEND = { dir: [0, 0, -1], up: [0, -1, 0] };

test('legacy exporter misses cylinder sides; vector projection preserves them', async () => {
  const { solids, svg } = await evalSolids('units("mm")\ntool_body = cyl(5, 30, segs=64, z0=0)');
  const legacy = legacyFrontMaxVert(svg);
  assert.ok(legacy.span > 200, `legacy front spans ${legacy.span}px`);
  assert.ok(legacy.maxVert < 20, `legacy longest vertical ${legacy.maxVert}px should miss the sides`);
  const r = projectVisibleEdges(solids, SIDE.dir, SIDE.up);
  assert.ok(vertCoverage(r.outline, -5) >= 29.9, `left side coverage ${vertCoverage(r.outline, -5)}`);
  assert.ok(vertCoverage(r.outline, 5) >= 29.9, `right side coverage ${vertCoverage(r.outline, 5)}`);
  const iso = projectVisibleEdges(solids, [1, -1, 0.8], [0, 0, 1]);
  assert.ok(iso.outline.length > 4, 'iso has silhouette segments');
  assert.deepEqual(projectVisibleEdges(solids, SIDE.dir, SIDE.up), r, 'deterministic');
}, { timeout: 60000 });

test('stepped cylinder transitions silhouette at the step', async () => {
  const { solids } = await evalSolids(
    'units("mm")\n_a = cyl(5, 30, segs=64, z0=0)\n_b = cyl(8, 6, segs=64, z0=0)\ntool_body = _a | add(_b)');
  const r = projectVisibleEdges(solids, SIDE.dir, SIDE.up);
  const covIn = (target, lo, hi) => {
    const segs = r.outline.filter(([, y0, , y1]) => Math.min(y0, y1) < hi && Math.max(y0, y1) > lo)
      .map(([x0, y0, x1, y1]) => [x0, Math.max(Math.min(y0, y1), lo), x1, Math.min(Math.max(y0, y1), hi)]);
    return vertCoverage(segs, target);
  };
  assert.ok(covIn(8, 0, 6) >= 5.8, 'lower step at ±8');
  assert.ok(covIn(-8, 0, 6) >= 5.8, 'lower step at -8');
  assert.ok(covIn(5, 6, 30) >= 23.5, 'upper shank at ±5');
  assert.ok(covIn(-5, 6, 30) >= 23.5, 'upper shank at -5');
}, { timeout: 60000 });

test('cone sides reach the apex', async () => {
  const { solids } = await evalSolids('units("mm")\ntool_body = cone(5, 0, 12, z0=0)');
  const r = projectVisibleEdges(solids, SIDE.dir, SIDE.up);
  const near = (x, y, tol) => r.outline.some(([x0, y0, x1, y1]) =>
    Math.min(Math.hypot(x0 - x, y0 - y), Math.hypot(x1 - x, y1 - y)) < tol
    || (Math.min(x0, x1) <= x + tol && Math.max(x0, x1) >= x - tol
      && Math.min(y0, y1) <= y + tol && Math.max(y0, y1) >= y - tol
      && Math.abs((y1 - y0) * (x - x0) - (x1 - x0) * (y - y0)) / (Math.hypot(x1 - x0, y1 - y0) || 1) < tol));
  assert.ok(near(0, 12, 0.3), 'apex reached');
  assert.ok(near(-5, 0, 0.3), 'base left reached');
  assert.ok(near(5, 0, 0.3), 'base right reached');
}, { timeout: 60000 });

test('sphere outline spans diameter without latitude grid', async () => {
  const { solids } = await evalSolids('units("mm")\ntool_body = sphere(5) | move(0, 0, 5)');
  const r = projectVisibleEdges(solids, SIDE.dir, SIDE.up);
  const xs = r.outline.flatMap(([x0, , x1]) => [x0, x1]);
  const ys = r.outline.flatMap(([, y0, , y1]) => [y0, y1]);
  assert.ok(Math.max(...xs) - Math.min(...xs) >= 9.8, 'spans Ø10 wide');
  assert.ok(Math.max(...ys) - Math.min(...ys) >= 9.8, 'spans Ø10 tall');
  assert.ok(r.outline.length + r.features.length < 400, `no tessellation grid (${r.outline.length + r.features.length} segs)`);
}, { timeout: 60000 });

test('occlusion clips partially and fully hidden edges', () => {
  const front = { name: 'front', tris: boxTris(0, -2, 2, 2, 0.5, 2) }; // x±1, z 1..3
  const fin = { name: 'fin', tris: boxTris(0, 2, 2, 0.2, 0.5, 4) }; // x±0.1, z 0..4
  const nub = { name: 'nub', tris: boxTris(0.5, 2, 2, 0.2, 0.5, 1) }; // x 0.4..0.6, z 1.5..2.5, fully behind
  const r = projectVisibleEdges([front, fin, nub], SIDE.dir, SIDE.up);
  const all = [...r.outline, ...r.features];
  const band = (x, lo, hi) => vertCoverage(all.filter(([, y0, , y1]) =>
    Math.min(y0, y1) < hi && Math.max(y0, y1) > lo)
    .map(([a, b, c, d]) => [a, Math.max(Math.min(b, d), lo), c, Math.min(Math.max(b, d), hi)]), x);
  assert.ok(band(0.1, 0, 1) >= 0.9, 'fin visible below occluder');
  assert.ok(band(0.1, 3, 4) >= 0.9, 'fin visible above occluder');
  assert.ok(band(0.1, 1.1, 2.9) <= 0.15, 'fin hidden behind occluder');
  assert.ok(band(0.5, 1.5, 2.5) <= 0.15, 'fully occluded nub emits nothing there');
});

test('deduplicates reversed segments and unions collinear ranges', () => {
  const box = { name: 'b', tris: boxTris(0, 0, 2, 4, 4, 4) };
  const once = projectVisibleEdges([box], SIDE.dir, SIDE.up);
  const twice = projectVisibleEdges([box, { name: 'b2', tris: box.tris.map((t) => [...t].reverse()) }], SIDE.dir, SIDE.up);
  assert.deepEqual(twice, once, 'reversed duplicate adds nothing');
  const stacked = projectVisibleEdges([
    { name: 'lo', tris: boxTris(0, 0, 1, 4, 4, 2) },
    { name: 'hi', tris: boxTris(0, 0, 3, 4, 4, 2) },
  ], SIDE.dir, SIDE.up);
  const at = (x) => stacked.outline.filter(([x0, , x1]) => Math.abs((x0 + x1) / 2 - x) < 0.06 && Math.abs(x0 - x1) < 0.08);
  assert.equal(at(2).length, 1, `collinear right edge unions, got ${at(2).length}`);
  assert.equal(at(-2).length, 1, `collinear left edge unions, got ${at(-2).length}`);
});

test('ring keeps its visible through-hole', async () => {
  const { solids } = await evalSolids('units("mm")\ntool_body = pipe(5, 2, 2, z0=0)');
  const r = projectVisibleEdges(solids, CUTEND.dir, CUTEND.up);
  const xs = r.outline.flatMap(([x0, , x1]) => [x0, x1]);
  assert.ok(Math.max(...xs) >= 4.9 && Math.min(...xs) <= -4.9, 'outer rim spans Ø10');
  let innerLen = 0;
  for (const [x0, y0, x1, y1] of r.outline) {
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const mr = Math.hypot(mx, my);
    if (mr > 1.7 && mr < 2.3) innerLen += Math.hypot(x1 - x0, y1 - y0);
  }
  assert.ok(innerLen > 9, `inner hole rim drawn (len ${innerLen.toFixed(1)})`);
}, { timeout: 60000 });

test('blueprint sheet has required groups, title and true diameters', async () => {
  const { out } = await renderStock('compression-spiral-9.5-z3');
  for (const id of ['side-elevation', 'cutting-end', 'isometric', 'cutting-profile', 'tool-data']) {
    assert.ok(out.svg.includes(`id="${id}"`), `group ${id}`);
  }
  assert.ok(out.svg.includes('REV 03'));
  assert.ok(out.svg.includes('Generic reference'));
  assert.ok(out.svg.includes('Ø9.5<') || out.svg.includes('Ø9.5 '), 'nominal cutting diameter, not shank AABB');
  assert.ok(out.svg.includes('Ø9.525'), 'shank diameter shown separately');
  assert.ok(!out.svg.includes('sculta_scene'));
  assert.ok(!out.svg.includes('NaN') && !out.svg.includes('Infinity'));
  assert.ok(out.stats.edges.side.outline > 10, 'side silhouette edges counted');
  const { out: again } = await renderStock('compression-spiral-9.5-z3');
  assert.equal(again.svg, out.svg, 'deterministic sheet');
}, { timeout: 120000 });

test('text halo is two-pass and never uses paint-order', async () => {
  const { out } = await renderStock('compression-spiral-9.5-z3');
  assert.ok(!out.svg.includes('paint-order'));
  const texts = [...out.svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)];
  const halos = texts.filter((m) => m[0].includes('fill="none"') && m[0].includes('stroke="#ffffff"'));
  assert.ok(halos.length > 0, 'haloed labels exist');
  for (const m of halos) {
    const next = texts[texts.indexOf(m) + 1];
    assert.ok(next, 'halo has a following text element');
    assert.equal(next[1], m[1]);
    assert.ok(!next[0].includes('fill="none"'));
  }
}, { timeout: 120000 });

test('radial section returns closed material loops', async () => {
  const area = (loop) => {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
      const [x0, y0] = loop[i], [x1, y1] = loop[(i + 1) % loop.length];
      a += x0 * y1 - x1 * y0;
    }
    return a / 2;
  };
  const { solids } = await evalSolids('units("mm")\ntool_body = cyl(5, 30, segs=64, z0=0)');
  const cyl = sliceSection(solids[0].tris, 15);
  assert.equal(cyl.length, 1);
  assert.ok(area(cyl[0]) > 0, 'outer boundary is CCW');
  assert.ok(Math.abs(Math.abs(area(cyl[0])) - Math.PI * 25) / (Math.PI * 25) < 0.01);
  const { solids: ring } = await evalSolids('units("mm")\n_a = cyl(8, 4, segs=64, z0=0)\n_b = cyl(5, 4, segs=64, z0=0)\ntool_body = _a | cut(_b)');
  const loops = sliceSection(ring[0].tris, 2);
  assert.equal(loops.length, 2);
  const sum = loops.reduce((acc, l) => acc + area(l), 0);
  assert.ok(Math.abs(sum - Math.PI * 39) / (Math.PI * 39) < 0.01);
  const saw = worldTriangles(readFileSync(join(ROOT, 'exports', 'glb', 'grooving-saw-blade.glb')));
  const sawLoops = sliceSection(saw.flatMap((s) => s.tris), 0);
  const bores = sawLoops.filter((l) => area(l) < 0);
  assert.equal(bores.length, 1, 'one bore hole');
  assert.ok(Math.abs(Math.max(...bores[0].map(([x, y]) => Math.hypot(x, y))) - 11) < 0.1);
  assert.ok(Math.max(...sawLoops.map((l) => area(l))) > 9000, 'plate material around the bore');
  const maxR = Math.max(...sawLoops.flat().map(([x, y]) => Math.hypot(x, y)));
  assert.ok(Math.abs(maxR - 60) < 0.1);
}, { timeout: 120000 });

test('cutting head detail is isolated from the shank', async () => {
  const { out } = await renderStock('blind-hole-drill');
  assert.ok(out.svg.includes('ISOLATED HEAD'), 'small head detailed');
  assert.ok(out.svg.includes('shank excluded'));
  assert.ok(out.svg.includes('clipPath'), 'detail clipped, not deleted');
  assert.ok(out.svg.includes('Ø5'), 'nominal drill diameter');
  const maxR = Number(/id="cutting-head-detail" data-max-r="([\d.]+)"/.exec(out.svg)[1]);
  assert.ok(maxR <= 2.6, `head detail max radius ${maxR} excludes the Ø10 shank`);
  const { out: comp } = await renderStock('compression-spiral-9.5-z3');
  assert.ok(!comp.svg.includes('ISOLATED HEAD'), 'no head detail when head fills the end view');
  const { out: saw } = await renderStock('grooving-saw-blade');
  assert.ok(!saw.svg.includes('cutting-head-detail'));
  assert.ok(saw.svg.includes('RADIAL SECTION'));
}, { timeout: 120000 });

test('radial section height follows the described feature', async () => {
  const zOf = async (id) => {
    const def = loadStockDefinition(id, ROOT);
    return radialSectionZ(def, describeTool(def, generate(def, palette)));
  };
  assert.equal(await zOf('blind-hole-drill'), 13.5);
  assert.equal(await zOf('hinge-boring-bit'), 5);
  assert.equal(await zOf('cylinder-boring-bit'), 5);
  assert.equal(await zOf('grooving-saw-blade'), 0);
  assert.equal(await zOf('ball-nose-cutter'), 2);
  assert.equal(await zOf('through-hole-drill'), 14.75);
  assert.equal(await zOf('countersink-cutter'), 8);
  assert.equal(await zOf('v-groove-cutter'), 7);
  assert.equal(await zOf('chamfer-cutter'), 7.5);
  assert.equal(await zOf('roundover-cutter'), 9);
  assert.equal(await zOf('dovetail-cutter'), 10);
  assert.equal(await zOf('finger-pull-cutter'), 2.5);
  assert.equal(await zOf('surfacing-cutter'), 1);
}, { timeout: 120000 });

test('profile panel draws bands, datums and arbor inset', async () => {
  const { out } = await renderStock('pcd-diamond-cutter');
  assert.ok(out.svg.includes('2.25') && out.svg.includes('27.75'), 'PCD band bounds drawn');
  const { out: blind } = await renderStock('blind-hole-drill');
  assert.ok(blind.svg.includes('0.8') && blind.svg.includes('1.5'), 'scoring/lip datums drawn');
  const stockSaw = loadStockDefinition('grooving-saw-blade', ROOT);
  const arb = normalizeDefinition({ ...JSON.parse(JSON.stringify(stockSaw)), id: 'saw-arbor-demo', mounting: { arbor: { aggregate_id: 'fixture-saw', journal_diameter_mm: 22, flange_diameter_mm: 40, flange_thickness_mm: 3, pilot_length_mm: 3 } } });
  const genSaw = generate(stockSaw, palette);
  const { solids } = await evalSolids(genSaw.source);
  const withArbor = renderBlueprint(arb, describeTool(arb, generate(arb, palette)), solids);
  assert.ok(withArbor.svg.includes('fixture-saw'), 'arbor inset identifies aggregate');
  const { out: plain } = await renderStock('grooving-saw-blade');
  assert.ok(!plain.svg.includes('fixture-saw') && !plain.svg.includes('arbor_journal'), 'stock has no arbor inset');
}, { timeout: 180000 });

test('saw side separates plate and kerf thickness', async () => {
  const { out } = await renderStock('grooving-saw-blade');
  assert.ok(out.svg.includes('PLATE') && out.svg.includes('1.8'), 'plate thickness called out');
  assert.ok(out.svg.includes('KERF') && out.svg.includes('2.8'), 'kerf called out separately');
  assert.ok(out.svg.includes('Ø120') && out.svg.includes('Ø22'), 'tooth diameter and bore separated');
}, { timeout: 120000 });

test('blueprint escapes untrusted text and rejects empty views', async () => {
  const stockSaw = loadStockDefinition('grooving-saw-blade', ROOT);
  const evil = normalizeDefinition({ ...JSON.parse(JSON.stringify(stockSaw)), id: 'saw-evil-demo', mounting: { arbor: { aggregate_id: '<b>&"q"', journal_diameter_mm: 22, flange_diameter_mm: 40, flange_thickness_mm: 3, pilot_length_mm: 3 } } });
  const genSaw = generate(stockSaw, palette);
  const { solids } = await evalSolids(genSaw.source);
  const out = renderBlueprint(evil, describeTool(evil, generate(evil, palette)), solids);
  assert.ok(out.svg.includes('&lt;b&gt;&amp;&quot;q&quot;'), 'aggregate id escaped');
  assert.ok(!out.svg.includes('<b>'), 'no raw markup injected');
  const def = loadStockDefinition('upcut-spiral', ROOT);
  const gen = generate(def, palette);
  assert.throws(() => renderBlueprint(def, describeTool(def, gen), []), /empty/);
}, { timeout: 120000 });

test('isometric panel shows shank-side and cutting-end views', async () => {
  const { out } = await renderStock('compression-spiral-9.5-z3');
  const at = out.svg.indexOf('id="isometric"');
  const iso = out.svg.slice(at, out.svg.indexOf('</g>', at));
  assert.ok(iso.includes('shank side'));
  assert.ok(iso.includes('cutting end'));
  assert.equal((iso.match(/stroke-width="1.75"/g) || []).length, 2, 'two projected outlines');
}, { timeout: 120000 });

test('drill schematic draws the centre point and spurs from the lip plane', async () => {
  const { out } = await renderStock('blind-hole-drill');
  const at = out.svg.indexOf('id="cutting-profile"');
  const prof = out.svg.slice(at, out.svg.indexOf('id="tool-data"', at));
  assert.ok(prof.includes('LIP PLANE'));
  assert.ok(prof.includes('h1 1.5'));
  assert.ok(prof.includes('h2 0.7'));
  assert.ok((prof.match(/fill="url\(#bp-hatch\)"/g) || []).length >= 1, 'centre point path drawn');
  const { out: hinge } = await renderStock('hinge-boring-bit');
  assert.ok(hinge.svg.includes('h1 2'));
  assert.ok(hinge.svg.includes('h2 1'));
}, { timeout: 120000 });

test('representations are generated and labelled separately', async () => {
  const { out } = await renderStock('blind-hole-drill');
  assert.ok(out.svg.includes('END PROJECTION'));
  assert.ok(out.svg.includes('CUTTING ENVELOPE'));
  assert.ok(out.svg.includes('COLLISION ENVELOPE'));
  assert.ok(out.svg.includes('RADIAL SECTION'));
  const { out: comp } = await renderStock('compression-spiral-9.5-z3');
  assert.ok(comp.svg.includes('CUTTING / COLLISION ENVELOPE'));
  assert.ok(!comp.svg.includes('CUTTING ENVELOPE'));
  for (const label of ['visible outline', 'functional edge', 'axis', 'cutting envelope', 'sectioned material']) {
    assert.ok(comp.svg.includes(label), label);
  }
}, { timeout: 120000 });
