#!/usr/bin/env node
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, rmSync, mkdtempSync, lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { CATALOG_ORDER, isSafeId, loadStockDefinition, generate } from '../generators/holder.mjs';
import { renderHolderBlueprint } from './blueprint.mjs';
import { validateHolder, sha256Hex } from './validate.mjs';
import { loadEngine, resolveBlender } from '../../cabinet-cnc-tool-assets/scripts/build.mjs';
import { bakeGlb } from '../../cabinet-cnc-tool-assets/scripts/glb.mjs';
import { worldTriangles } from '../../cabinet-cnc-tool-assets/scripts/validate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL_SCRIPTS = join(ROOT, '..', 'cabinet-cnc-tool-assets', 'scripts');
const ARTIFACT_KEYS = ['source', 'glb', 'step', 'svg', 'front', 'iso', 'quad', 'metadata', 'validation'];

export function parseArgs(argv) {
  const ids = []; let all = false, check = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--id') { ids.push(argv[++i]); }
    else if (argv[i] === '--all') all = true;
    else if (argv[i] === '--check') check = true;
    else throw new Error(`unknown argument '${argv[i]}'`);
  }
  return { ids, all, check };
}

const relPaths = (id) => ({
  source: `models/${id}.sculta`, glb: `exports/glb/${id}.glb`, step: `exports/step/${id}.step`,
  svg: `exports/blueprints/${id}.svg`, front: `exports/previews/${id}-front.png`,
  iso: `exports/previews/${id}-iso.png`, quad: `exports/previews/${id}-quad.png`,
  metadata: `metadata/${id}.json`, validation: `validation/${id}.json`,
});

function buildMetadata(def, generated) {
  return {
    ...def, schema_version: 1,
    profile: { body_outer_rz: generated.profile.outer, nut_outer_rz: generated.profile.nutOuter, nut_start_mm: generated.profile.nutStart },
    envelope: generated.profile.envelope,
    notes: {
      visualOnly: 'Textured GLB is a visual mesh only; never use for feeds, radius compensation, collision tolerances, toolpath generation, material removal or machine safety.',
      illustrative: 'Profile stations are measured from manufacturer STEP files where cited; published headline dimensions govern. Modelled variants (slotted nut on ISO20 body) are illustrative presets, not a manufacturer specification.',
      measurement: 'Envelope sections are from the gauge plane (z=0) for consumption by holder definitions; nothing is baked into the runtime asset.',
    },
  };
}

async function buildOneAsset(engine, def, palette, stageDir, blenderBin) {
  const generated = generate(def, palette);
  const session = engine.createSession();
  let rawBytes, stepBytes, observation, lint;
  try {
    observation = session.eval(generated.source, { strict: true });
    if (!observation.ok) throw new Error(`strict eval failed for ${def.id}`);
    lint = session.lint();
    for (const part of generated.parts) session.invariants(part);
    rawBytes = Buffer.from(session.exportSceneBytes('glb'));
    stepBytes = Buffer.from(session.exportSceneBytes('step'));
  } finally { session.free(); }
  const finalBytes = bakeGlb(rawBytes, generated, palette);
  const svg = renderHolderBlueprint(def, generated);
  const report = validateHolder({ definition: def, generated, observation, lint, rawBytes, finalBytes, stepBytes, svg });
  const stageGlb = join(stageDir, `tmp-${def.id}.glb`), prefix = join(stageDir, `pv-${def.id}`);
  writeFileSync(stageGlb, finalBytes);
  try {
    execFileSync(blenderBin, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', join(TOOL_SCRIPTS, 'preview.py'), '--', stageGlb, prefix], { stdio: 'pipe', timeout: 600000 });
  } catch (e) { throw new Error(`blender preview failed: ${String(e.stderr || e.message || e).slice(-800)}`); }
  finally { rmSync(stageGlb, { force: true }); }
  return {
    generated, report,
    staged: {
      source: Buffer.from(generated.source, 'utf8'), glb: finalBytes, step: stepBytes, svg: Buffer.from(svg, 'utf8'),
      front: readFileSync(`${prefix}-front.png`), iso: readFileSync(`${prefix}-iso.png`), quad: readFileSync(`${prefix}-quad.png`),
      metadata: Buffer.from(`${JSON.stringify(buildMetadata(def, generated), null, 2)}\n`, 'utf8'),
      validation: Buffer.from(`${JSON.stringify(report, null, 2)}\n`, 'utf8'),
    },
  };
}

function readManifest(root) {
  const p = join(root, 'manifest.json');
  if (!existsSync(p)) return null;
  const m = JSON.parse(readFileSync(p, 'utf8'));
  if (m.format_version !== 1) throw new Error('foreign manifest (format_version != 1)');
  return m;
}

function publish(root, stageDir, built) {
  const prev = readManifest(root);
  const prevById = new Map((prev?.assets || []).map((a) => [a.id, a]));
  for (const b of built) {
    for (const [key, rel] of Object.entries(relPaths(b.def.id))) {
      const dest = join(root, rel);
      mkdirSync(dirname(dest), { recursive: true });
      const tmp = join(stageDir, `pub-${b.def.id}-${key}`);
      writeFileSync(tmp, b.staged[key]);
      renameSync(tmp, dest);
    }
  }
  const assets = CATALOG_ORDER.filter((id) => prevById.has(id) || built.some((b) => b.def.id === id)).map((id) => {
    const b = built.find((x) => x.def.id === id);
    const paths = relPaths(id);
    if (!b) return prevById.get(id);
    const sha256 = {};
    for (const k of ARTIFACT_KEYS) sha256[k] = sha256Hex(readFileSync(join(root, paths[k])));
    return { id, family: b.def.family, interface: b.def.interface, origin: b.def.origin, paths, sha256 };
  });
  const manifest = { format_version: 1, source_units: 'mm', glb_units: 'm', source_axis: '+Z', glb_axis: '+Y', source_to_glb: { scale: 0.001, axes: ['x', 'z', '-y'] }, assets };
  writeFileSync(join(stageDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(join(stageDir, 'manifest.json'), join(root, 'manifest.json'));
}

async function runCheck(root, engine, palette) {
  const manifest = readManifest(root);
  if (!manifest) throw new Error('no manifest.json to check');
  const ids = manifest.assets.map((a) => a.id);
  if (JSON.stringify(ids) !== JSON.stringify(CATALOG_ORDER)) throw new Error(`manifest inventory != catalogue order (got ${ids.length} assets)`);
  const review = JSON.parse(readFileSync(join(root, 'validation', 'visual-review.json'), 'utf8'));
  for (const id of ids) {
    const entry = manifest.assets.find((a) => a.id === id);
    for (const k of ARTIFACT_KEYS) if (sha256Hex(readFileSync(join(root, entry.paths[k]))) !== entry.sha256[k]) throw new Error(`${id}: hash mismatch for ${k}`);
    const def = loadStockDefinition(id, root);
    const generated = generate(def, palette);
    if (readFileSync(join(root, entry.paths.source), 'utf8') !== generated.source) throw new Error(`${id}: saved .sculta differs from regenerated source`);
    const session = engine.createSession();
    let obs, lint, rawBytes;
    try {
      obs = session.eval(generated.source, { strict: true });
      if (!obs.ok) throw new Error(`${id}: saved source fails strict re-eval`);
      lint = session.lint();
      rawBytes = Buffer.from(session.exportSceneBytes('glb'));
    } finally { session.free(); }
    const stepBytes = readFileSync(join(root, entry.paths.step));
    if (!bakeGlb(rawBytes, generated, palette).equals(readFileSync(join(root, entry.paths.glb)))) throw new Error(`${id}: saved GLB differs from deterministic rebake`);
    const svg = renderHolderBlueprint(def, generated);
    if (svg !== readFileSync(join(root, entry.paths.svg), 'utf8')) throw new Error(`${id}: saved SVG differs from regenerated blueprint`);
    validateHolder({ definition: def, generated, observation: obs, lint, rawBytes, finalBytes: readFileSync(join(root, entry.paths.glb)), stepBytes, svg });
    const rev = review[id];
    if (!rev?.observations?.trim()) throw new Error(`${id}: missing or empty visual review observations`);
    for (const k of ['front', 'iso', 'quad', 'svg']) if (rev[`${k}_sha256`] !== entry.sha256[k]) throw new Error(`${id}: visual review ${k} hash mismatch`);
    process.stdout.write(`check ${id}: PASS\n`);
  }
  process.stdout.write(`check: all ${ids.length} assets verified\n`);
}

export async function main(argv = process.argv.slice(2), root = ROOT) {
  const { ids, all, check } = parseArgs(argv);
  if (check && !all) throw new Error('--check requires --all');
  if (ids.length && all) throw new Error('conflicting selectors: --id and --all');
  if (!ids.length && !all) throw new Error('no selector: pass --id or --all');
  const palette = JSON.parse(readFileSync(join(resolve(root), 'materials', 'palette.json'), 'utf8'));
  const list = all ? [...CATALOG_ORDER] : [...ids];
  if (new Set(list).size !== list.length) throw new Error('duplicate --id values');
  const defs = list.map((id) => {
    if (!isSafeId(id)) throw new Error(`invalid id '${id}'`);
    if (!CATALOG_ORDER.includes(id)) throw new Error(`unknown id '${id}'`);
    return loadStockDefinition(id, root);
  });
  const engine = await loadEngine();
  if (check) { await runCheck(resolve(root), engine, palette); return; }
  const blenderBin = resolveBlender();
  const failures = [];
  for (const def of defs) {
    const stageDir = mkdtempSync(join(resolve(root), '.staging-'));
    try {
      const r = await buildOneAsset(engine, def, palette, stageDir, blenderBin);
      publish(resolve(root), stageDir, [{ def, staged: r.staged }]);
      process.stdout.write(`built ${def.id}: tris=${r.report.triangles} rmax=${r.report.bbox_mm.r_max}\n`);
    } catch (err) {
      failures.push(err.message);
      process.stderr.write(`${err.message}\n(staging kept at ${stageDir})\n`);
    }
  }
  if (failures.length) throw new Error(`${failures.length}/${defs.length} builds failed:\n- ${failures.join('\n- ')}`);
}

const invoked = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invoked) main().then(() => {}, (err) => { process.stderr.write(`ERR: ${err.message}\n`); process.exit(1); });
