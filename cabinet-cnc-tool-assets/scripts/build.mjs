#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync, renameSync, rmSync, mkdtempSync, lstatSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, relative, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { CATALOG_ORDER, isSafeId, loadStockDefinition, normalizeDefinition, generate } from '../generators/common.mjs';
import { describeTool } from '../generators/engineering.mjs';
import { bakeGlb } from './glb.mjs';
import { validateAsset, sha256Hex, worldTriangles } from './validate.mjs';
import { renderBlueprint } from './blueprint.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function parseArgs(argv) {
  const ids = [];
  let all = false, check = false, definition = null, output = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--id') ids.push(argv[++i]);
    else if (a === '--all') all = true;
    else if (a === '--check') check = true;
    else if (a === '--definition') definition = argv[++i];
    else if (a === '--output') output = argv[++i];
    else throw new Error(`unknown flag '${a}'`);
  }
  return { ids, all, check, definition, output };
}

function inside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`));
}

export function resolveScultaPackageDir() {
  const override = process.env.SCULTA_PACKAGE_DIR || process.env.FORMA_PACKAGE_DIR;
  if (override) {
    const pkg = join(resolve(override), 'package.json');
    if (!existsSync(pkg)) throw new Error(`SCULTA_PACKAGE_DIR has no package.json: ${override}`);
    const { name, version } = JSON.parse(readFileSync(pkg, 'utf8'));
    if (name !== 'sculta-3d' || version !== '0.4.6') throw new Error(`SCULTA_PACKAGE_DIR must be sculta-3d@0.4.6 (got ${name}@${version})`);
    return resolve(override);
  }
  try {
    const guess = join(dirname(fileURLToPath(import.meta.resolve('sculta-3d/package.json'))));
    const { name, version } = JSON.parse(readFileSync(join(guess, 'package.json'), 'utf8'));
    if (name === 'sculta-3d' && version === '0.4.6') return guess;
  } catch { /* fall through to cache scan */ }
  const cache = process.env.npm_config_cache || join(homedir(), '.npm');
  const npx = join(cache, '_npx');
  if (existsSync(npx)) {
    for (const entry of readdirSync(npx)) {
      const dir = join(npx, entry, 'node_modules', 'sculta-3d');
      const pkg = join(dir, 'package.json');
      if (!existsSync(pkg)) continue;
      try {
        const { name, version } = JSON.parse(readFileSync(pkg, 'utf8'));
        if (name === 'sculta-3d' && version === '0.4.6') return dir;
      } catch { /* keep scanning */ }
    }
  }
  throw new Error('sculta-3d@0.4.6 not found; restore with: npm exec --yes --package=sculta-3d@0.4.6 -- sculta-3d --version');
}

let _engine = null;
export async function loadEngine() {
  if (_engine) return _engine;
  const dir = resolveScultaPackageDir();
  const lib = await import(pathToFileURL(join(dir, 'lib', 'index.mjs')).href);
  _engine = await lib.loadSculta();
  return _engine;
}

export function resolveBlender() {
  if (process.env.BLENDER_BIN) {
    if (!existsSync(process.env.BLENDER_BIN)) throw new Error(`BLENDER_BIN not found: ${process.env.BLENDER_BIN}`);
    return process.env.BLENDER_BIN;
  }
  try {
    const found = execFileSync('command', ['-v', 'blender'], { encoding: 'utf8' }).trim().split('\n')[0];
    if (found && existsSync(found)) return found;
  } catch { /* fall through */ }
  const mac = '/Applications/Blender.app/Contents/MacOS/Blender';
  if (existsSync(mac)) return mac;
  throw new Error('blender not found (BLENDER_BIN, PATH, or macOS app)');
}

// Appended angles are verified passes (135: unequal roundover; 15/105/165:
// stock roundover; 150/30: spares). Prefix order preserved: existing builds
// keep their offsets.
export const OFFSET_CANDIDATES = [7.5, 24.5, 41.5, 58.5, 83.5, 102.5, 131.5, 135, 15, 105, 165, 150, 30, 20, 195];

// Deterministic strict-eval retry over flute-set offsets (fixed order, first
// pass wins). Grazing between helical walls and blank facets is angular, so a
// different absolute flute position usually clears it with identical geometry.
export async function generateWithRetry(engine, generate, def, palette) {
  const failures = [];
  for (const offsetDeg of OFFSET_CANDIDATES) {
    const generated = generate(def, palette, { fluteOffsetDeg: offsetDeg });
    const session = engine.createSession();
    try {
      const obs = session.eval(generated.source, { strict: true });
      if (!obs.ok) throw new Error('strict eval returned ok=false');
      const lint = session.lint();
      return { generated, obs, lint, offsetDeg, tried: failures.length + 1 };
    } catch (err) {
      failures.push(`${offsetDeg}: ${String(err.message || err).slice(0, 140)}`);
    } finally {
      session.free();
    }
  }
  throw new Error(`strict eval failed at all offsets for ${def.id}: ${failures.join(' | ')}`);
}
const ARTIFACT_KEYS = ['source', 'glb', 'step', 'svg', 'front', 'iso', 'quad', 'metadata', 'validation'];

function relPaths(id) {
  return {
    source: `models/${id}.sculta`,
    glb: `exports/glb/${id}.glb`,
    step: `exports/step/${id}.step`,
    svg: `exports/blueprints/${id}.svg`,
    front: `exports/previews/${id}-front.png`,
    iso: `exports/previews/${id}-iso.png`,
    quad: `exports/previews/${id}-quad.png`,
    metadata: `metadata/${id}.json`,
    validation: `validation/${id}.json`,
  };
}

function buildMetadata(def, generated, offsetDeg, tried) {
  const desc = describeTool(def, generated);
  return {
    ...def,
    schema_version: 3,
    drawing_revision: desc.drawing_revision,
    source_status: desc.source_status,
    engineering: desc.engineering,
    mounting: desc.mounting,
    capabilities: desc.capabilities,
    envelopes: desc.envelopes,
    regions: desc.regions,
    build: { fluteOffsetDeg: offsetDeg, tried },
    notes: {
      visualOnly: 'Textured GLB is a visual mesh only; never use for feeds, radius compensation, collision tolerances, toolpath generation, material removal or machine safety.',
      illustrative: 'Dimensions are generic illustrative presets, not manufacturer specifications.',
      measurement: 'Measurement overlays consume this metadata dynamically; nothing is baked into the runtime asset.',
    },
  };
}

async function buildOneAsset(engine, def, palette, outRoot, stageDir, blenderBin, scriptDir) {
  let stage = 'generate';
  try {
    const { generated, obs, lint, offsetDeg, tried } = await generateWithRetry(engine, generate, def, palette);
    stage = 'export';
    const session = engine.createSession();
    let rawBytes, stepBytes, svg;
    try {
      const obs2 = session.eval(generated.source, { strict: true });
      if (!obs2.ok) throw new Error('re-eval failed strict');
      for (const part of generated.parts) session.invariants(part);
      rawBytes = Buffer.from(session.exportSceneBytes('glb'));
      stepBytes = Buffer.from(session.exportSceneBytes('step'));
      svg = renderBlueprint(def, describeTool(def, generated), worldTriangles(rawBytes)).svg;
    } finally {
      session.free();
    }
    stage = 'texture';
    const finalBytes = bakeGlb(rawBytes, generated, palette);
    stage = 'validate';
    const report = validateAsset({ definition: def, generated, observation: obs, lint, rawBytes, finalBytes, stepBytes, svg, offsetDeg, tried, description: describeTool(def, generated) });
    stage = 'preview';
    const stageGlb = join(stageDir, `tmp-${def.id}.glb`);
    const prefix = join(stageDir, `pv-${def.id}`);
    writeFileSync(stageGlb, finalBytes);
    try {
      execFileSync(blenderBin, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', join(scriptDir, 'preview.py'), '--', stageGlb, prefix], { stdio: 'pipe', timeout: 600000 });
    } catch (e) {
      const tail = String(e.stderr || e.message || e).slice(-800);
      throw new Error(`blender preview failed: ${tail}`);
    } finally {
      rmSync(stageGlb, { force: true });
    }
    stage = 'stage';
    const rel = relPaths(def.id);
    const staged = {
      source: Buffer.from(generated.source, 'utf8'),
      glb: finalBytes,
      step: stepBytes,
      svg: Buffer.from(svg, 'utf8'),
      front: readFileSync(`${prefix}-front.png`),
      iso: readFileSync(`${prefix}-iso.png`),
      quad: readFileSync(`${prefix}-quad.png`),
      metadata: Buffer.from(`${JSON.stringify(buildMetadata(def, generated, offsetDeg, tried), null, 2)}\n`, 'utf8'),
      validation: Buffer.from(`${JSON.stringify(report, null, 2)}\n`, 'utf8'),
    };
    for (const [key, relPath] of Object.entries(rel)) {
      const dest = join(stageDir, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, staged[key]);
    }
    return { rel, staged, report, triangles: report.triangles, offsetDeg, tried };
  } catch (err) {
    throw new Error(`build ${def.id} failed at ${stage}: ${err.message}`);
  }
}

function readManifest(outRoot) {
  const p = join(outRoot, 'manifest.json');
  if (!existsSync(p)) return null;
  const m = JSON.parse(readFileSync(p, 'utf8'));
  if (m.format_version !== 1) throw new Error('foreign manifest (format_version != 1)');
  for (const a of m.assets || []) {
    for (const rel of Object.values(a.paths || {})) {
      if (isAbsolute(rel) || rel.split('/').includes('..')) throw new Error('foreign manifest (escaping path)');
    }
  }
  return m;
}

function ownedPaths(manifest) {
  const owned = new Set();
  for (const a of manifest?.assets || []) {
    for (const rel of Object.values(a.paths || {})) owned.add(rel);
  }
  return owned;
}

function publishStaged(outRoot, stageDir, built) {
  const prev = readManifest(outRoot);
  const owned = ownedPaths(prev);
  if (existsSync(outRoot) && lstatSync(outRoot).isSymbolicLink()) throw new Error('output root is a symlink');
  const backupDir = join(stageDir, '.backup');
  mkdirSync(backupDir, { recursive: true });
  const moved = [];
  try {
    for (const b of built) {
      for (const [key, relPath] of Object.entries(b.rel)) {
        const dest = join(outRoot, relPath);
        if (existsSync(dest)) {
          if (lstatSync(dest).isSymbolicLink()) throw new Error(`refusing symlink output: ${relPath}`);
          if (!owned.has(relPath)) throw new Error(`refusing foreign output: ${relPath}`);
          const backup = join(backupDir, relPath);
          mkdirSync(dirname(backup), { recursive: true });
          renameSync(dest, backup);
          moved.push([backup, dest]);
        } else {
          mkdirSync(dirname(dest), { recursive: true });
        }
        renameSync(join(stageDir, relPath), dest);
        moved.push([null, dest]);
      }
    }
    const known = new Set(CATALOG_ORDER);
    const ids = new Set([...(prev ? prev.assets.map((a) => a.id) : []), ...built.map((b) => b.id)]);
    const order = [...CATALOG_ORDER.filter((id) => ids.has(id)), ...[...ids].filter((id) => !known.has(id)).sort()];
    const assets = order.map((id) => {
      const b = built.find((x) => x.id === id);
      if (b) {
        const sha256 = {};
        for (const [key, relPath] of Object.entries(b.rel)) sha256[key] = sha256Hex(readFileSync(join(outRoot, relPath)));
        return { id: b.id, family: b.family, origin: b.origin, paths: b.rel, sha256 };
      }
      return prev.assets.find((a) => a.id === id);
    });
    const manifest = {
      format_version: 1,
      source_units: 'mm',
      glb_units: 'm',
      source_axis: '+Z',
      glb_axis: '+Y',
      source_to_glb: { scale: 0.001, axes: ['x', 'z', '-y'] },
      assets,
    };
    const manifestPath = join(outRoot, 'manifest.json');
    const manifestTmp = join(stageDir, 'manifest.json');
    writeFileSync(manifestTmp, `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(manifestTmp, manifestPath);
  } catch (err) {
    for (const [backup, dest] of moved.reverse()) {
      try {
        if (backup) renameSync(backup, dest);
        else rmSync(dest, { force: true });
      } catch { /* best effort */ }
    }
    throw err;
  }
}

async function runCheck(outRoot, engine, palette) {
  const manifest = readManifest(outRoot);
  if (!manifest) throw new Error('no manifest.json to check');
  const ids = manifest.assets.map((a) => a.id);
  if (JSON.stringify(ids) !== JSON.stringify(CATALOG_ORDER)) {
    throw new Error(`manifest inventory != catalogue order (got ${ids.length} assets)`);
  }
  const reviewPath = join(outRoot, 'validation', 'visual-review.json');
  if (!existsSync(reviewPath)) throw new Error('missing validation/visual-review.json');
  const review = JSON.parse(readFileSync(reviewPath, 'utf8'));
  for (const id of ids) {
    const entry = manifest.assets.find((a) => a.id === id);
    for (const key of ARTIFACT_KEYS) {
      const relPath = entry.paths[key];
      if (!relPath) throw new Error(`${id}: manifest missing path for ${key}`);
      const disk = readFileSync(join(outRoot, relPath));
      if (sha256Hex(disk) !== entry.sha256[key]) throw new Error(`${id}: hash mismatch for ${key}`);
    }
    const def = loadStockDefinition(id, outRoot);
    const meta = JSON.parse(readFileSync(join(outRoot, entry.paths.metadata), 'utf8'));
    const offsetDeg = meta.build?.fluteOffsetDeg;
    if (typeof offsetDeg !== 'number') throw new Error(`${id}: metadata missing build.fluteOffsetDeg`);
    const generated = generate(def, palette, { fluteOffsetDeg: offsetDeg });
    const savedSculta = readFileSync(join(outRoot, entry.paths.source), 'utf8');
    if (savedSculta !== generated.source) throw new Error(`${id}: saved .sculta differs from regenerated source`);
    const session = engine.createSession();
    let obs, lint, rawBytes;
    try {
      obs = session.eval(savedSculta, { strict: true });
      if (!obs.ok) throw new Error(`${id}: saved source fails strict re-eval`);
      lint = session.lint();
      rawBytes = Buffer.from(session.exportSceneBytes('glb'));
    } finally {
      session.free();
    }
    const finalBytes = readFileSync(join(outRoot, entry.paths.glb));
    const rebaked = bakeGlb(rawBytes, generated, palette);
    if (!rebaked.equals(finalBytes)) throw new Error(`${id}: saved GLB differs from deterministic rebake`);
    const regenSvg = renderBlueprint(def, describeTool(def, generated), worldTriangles(rawBytes)).svg;
    if (regenSvg !== readFileSync(join(outRoot, entry.paths.svg), 'utf8')) throw new Error(`${id}: saved SVG differs from regenerated blueprint`);
    const report = JSON.parse(readFileSync(join(outRoot, entry.paths.validation), 'utf8'));
    validateAsset({
      definition: def, generated, observation: obs, lint, rawBytes,
      finalBytes, stepBytes: readFileSync(join(outRoot, entry.paths.step)),
      svg: readFileSync(join(outRoot, entry.paths.svg)), offsetDeg, tried: report.tried || 1,
      description: describeTool(def, generated),
    });
    const rev = review[id];
    if (!rev || typeof rev.observations !== 'string' || !rev.observations.trim()) {
      throw new Error(`${id}: missing or empty visual review observations`);
    }

    if (typeof rev.blueprint_observations !== 'string' || !rev.blueprint_observations.trim()) {
      throw new Error(`${id}: missing or empty blueprint observations`);
    }
    for (const key of ['front', 'iso', 'quad', 'svg']) {
      if (rev[`${key}_sha256`] !== entry.sha256[key]) throw new Error(`${id}: visual review ${key} hash mismatch`);
    }
    process.stdout.write(`check ${id}: PASS\n`);
  }
  process.stdout.write(`check: all ${ids.length} assets verified\n`);
}


export async function main(argv = process.argv.slice(2), root = ROOT) {
  const { ids, all, check, definition, output } = parseArgs(argv);
  const selectors = [ids.length ? 'id' : null, all ? 'all' : null, definition ? 'definition' : null].filter(Boolean);
  if (check && !all) throw new Error('--check requires --all');
  if (selectors.length === 0) throw new Error('no selector: pass --id, --all, or --definition/--output');
  if (selectors.length > 1) throw new Error(`conflicting selectors: ${selectors.join(', ')}`);
  if (definition && !output) throw new Error('--definition requires --output');
  if (!definition && output) throw new Error('--output requires --definition');
  const palette = JSON.parse(readFileSync(join(resolve(root), 'materials', 'palette.json'), 'utf8'));

  if (definition) {
    const defPath = resolve(definition);
    const outDir = resolve(output);
    const rootReal = resolve(root);
    if (inside(rootReal, outDir)) throw new Error('custom output must be outside the catalogue tree');
    const raw = JSON.parse(readFileSync(defPath, 'utf8'));
    if (!isSafeId(raw.id)) throw new Error(`invalid id '${raw.id}'`);
    const def = normalizeDefinition(raw); // throws before any filesystem write
    if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new Error('custom output dir must not exist or be empty');
    const engine = await loadEngine();
    const blenderBin = resolveBlender();
    const parent = dirname(outDir);
    if (!existsSync(parent)) throw new Error(`output parent missing: ${parent}`);
    const stageDir = mkdtempSync(join(parent, '.staging-'));
    try {
      mkdirSync(outDir, { recursive: true });
      const r = await buildOneAsset(engine, def, palette, outDir, stageDir, blenderBin, dirname(fileURLToPath(import.meta.url)));
      publishStaged(outDir, stageDir, [{ id: def.id, family: def.family, origin: def.origin, rel: r.rel, staged: r.staged }]);
      process.stdout.write(`built ${def.id}: offset=${r.offsetDeg} tris=${r.triangles}\n`);
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
    return;
  }

  const list = all ? [...CATALOG_ORDER] : [...ids];
  if (new Set(list).size !== list.length) throw new Error('duplicate --id values');
  const defs = list.map((id) => {
    if (!isSafeId(id)) throw new Error(`invalid id '${id}'`);
    if (!CATALOG_ORDER.includes(id)) throw new Error(`unknown id '${id}'`);
    return loadStockDefinition(id, root); // validates filename/id match + parameters
  });
  if (check) {
    const engine = await loadEngine();
    await runCheck(resolve(root), engine, palette);
    return;
  }
  const engine = await loadEngine();
  const blenderBin = resolveBlender();
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const failures = [];
  for (const def of defs) {
    const stageDir = mkdtempSync(join(resolve(root), '.staging-'));
    try {
      const r = await buildOneAsset(engine, def, palette, resolve(root), stageDir, blenderBin, scriptDir);
      publishStaged(resolve(root), stageDir, [{ id: def.id, family: def.family, origin: def.origin, rel: r.rel, staged: r.staged }]);
      rmSync(stageDir, { recursive: true, force: true });
      process.stdout.write(`built ${def.id}: offset=${r.offsetDeg} tris=${r.triangles}\n`);
    } catch (err) {
      failures.push(err.message);
      process.stderr.write(`${err.message}\n(staging kept at ${stageDir})\n`);
    }
  }
  if (failures.length) throw new Error(`${failures.length}/${defs.length} builds failed:\n- ${failures.join('\n- ')}`);
}

const invoked = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invoked) {
  main().then(() => {}, (err) => { process.stderr.write(`ERR: ${err.message}\n`); process.exit(1); });
}
