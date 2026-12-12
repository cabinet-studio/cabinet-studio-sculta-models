import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import type { ScultaEngine } from 'sculta-3d';

import { isSafeId } from './definition.ts';
import { loadEngine, resolveBlender } from './engine.ts';
import { bakeGlb } from './glb.ts';
import { runPreview } from './preview.ts';
import { ARTIFACT_KEYS, publishStaged, readManifest, relPaths, sha256Hex } from './publish.ts';
import type {
  BuildResult,
  CatalogueAdapter,
  HolderDef,
  HolderGenerated,
  ManifestAsset,
  Palette,
  ScultaLintReport,
  ScultaObservation,
  ToolDef,
  ToolGenerated,
} from './types.ts';

export interface RetryResult {
  generated: ToolGenerated | HolderGenerated;
  obs: ScultaObservation;
  lint: ScultaLintReport;
  offsetDeg: number | null;
  tried: number;
  rawBytes: Buffer;
  stepBytes: Buffer;
}

export function parseArgs(
  argv: string[],
  { customDefinition }: { customDefinition: boolean },
): {
  ids: string[];
  all: boolean;
  check: boolean;
  definition: string | null;
  output: string | null;
} {
  const ids = [];
  let all = false,
    check = false,
    definition = null,
    output = null;
  const val = (flag: string, iRef: { i: number }): string => {
    const v = argv[++iRef.i];
    if (v === undefined || v.startsWith('--')) throw new Error(`missing value for ${flag}`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const ref = { i };
    if (a === '--id') ids.push(val('--id', ref));
    else if (a === '--all') all = true;
    else if (a === '--check') check = true;
    else if (customDefinition && a === '--definition') definition = val('--definition', ref);
    else if (customDefinition && a === '--output') output = val('--output', ref);
    else throw new Error(`unknown flag '${a}'`);
    i = ref.i;
  }
  return { ids, all, check, definition, output };
}

function inside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`));
}

export async function generateWithRetry<
  Gen extends ToolGenerated | HolderGenerated,
  Def extends ToolDef | HolderDef,
>(
  engine: ScultaEngine,
  generate: (def: Def, palette: Palette, opts: { fluteOffsetDeg?: number | null }) => Gen,
  def: Def,
  palette: Palette,
  offsets: (number | null)[],
): Promise<RetryResult & { generated: Gen }> {
  const failures = [];
  for (const offsetDeg of offsets) {
    const generated = generate(def, palette, { fluteOffsetDeg: offsetDeg });
    const session = engine.createSession();
    try {
      const obs = session.eval(generated.source, { strict: true });
      if (!obs.ok) throw new Error('strict eval returned ok=false');
      const lint = session.lint();
      const rawBytes = Buffer.from(session.exportSceneBytes('glb'));
      const stepBytes = Buffer.from(session.exportSceneBytes('step'));
      return { generated, obs, lint, offsetDeg, tried: failures.length + 1, rawBytes, stepBytes };
    } catch (err) {
      failures.push(
        `${offsetDeg}: ${String(err instanceof Error ? err.message : err).slice(0, 140)}`,
      );
    } finally {
      session.free();
    }
  }
  throw new Error(`strict eval failed at all offsets for ${def.id}: ${failures.join(' | ')}`);
}
function solidcraftSvg(root: string, id: string): string {
  const p = join(root, 'exports', 'blueprints', `${id}.svg`);
  try {
    return readFileSync(p, 'utf8');
  } catch {
    throw new Error(`missing SolidCraft blueprint for ${id}: ${p}`);
  }
}

export function customSvg(def: {
  id: string;
  family: string;
  geometry: { [key: string]: unknown };
}): string {
  const rows = Object.entries(def.geometry)
    .filter(([, v]) => typeof v === 'number')
    .map(([k, v]) => k + ': ' + v);
  const lines = [
    def.id + ' (' + def.family + ')',
    'CUSTOM BUILD - not a SolidCraft drawing',
    ...rows,
  ];
  const step = Math.min(18, Math.floor(250 / Math.max(1, lines.length - 1)));
  const body = lines
    .map(
      (l, i) =>
        '\u003ctext x="20" y="' + (40 + i * step) + '" font-size="12">' + l + '\u003c/text>',
    )
    .join('');
  return (
    '\u003c?xml version="1.0" encoding="UTF-8"?>\u003csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 297">' +
    body +
    '\u003c/svg>'
  );
}

export async function buildOneAsset(
  catalogue: CatalogueAdapter,
  engine: ScultaEngine,
  def: ToolDef | HolderDef,
  palette: Palette,
  root: string,
  stageDir: string,
  blenderBin: string,
  custom: boolean = false,
): Promise<BuildResult> {
  let stage = 'generate';
  try {
    const { generated, obs, lint, offsetDeg, tried, rawBytes, stepBytes } = await generateWithRetry(
      engine,
      catalogue.generate,
      def,
      palette,
      catalogue.offsets ?? [null],
    );
    const desc = catalogue.describe ? catalogue.describe(def, generated) : undefined;
    stage = 'export';
    const svg = custom ? customSvg(def) : solidcraftSvg(root, def.id);
    stage = 'texture';
    const finalBytes = bakeGlb(rawBytes, generated, palette);
    stage = 'validate';
    const report = catalogue.validate({
      definition: def,
      generated,
      observation: obs,
      lint,
      rawBytes,
      finalBytes,
      stepBytes,
      svg,
      description: desc,
      offsetDeg,
      tried,
    });
    stage = 'preview';
    const prefix = runPreview(blenderBin, finalBytes, stageDir, def.id);
    stage = 'stage';
    const rel = relPaths(def.id);
    const staged: { [key: string]: Buffer } = {
      source: Buffer.from(generated.source, 'utf8'),
      glb: finalBytes,
      step: stepBytes,
      svg: Buffer.from(svg, 'utf8'),
      front: readFileSync(`${prefix}-front.png`),
      iso: readFileSync(`${prefix}-iso.png`),
      quad: readFileSync(`${prefix}-quad.png`),
      metadata: Buffer.from(
        `${JSON.stringify(catalogue.buildMetadata(def, generated, { description: desc, offsetDeg, tried }), null, 2)}\n`,
        'utf8',
      ),
      validation: Buffer.from(`${JSON.stringify(report, null, 2)}\n`, 'utf8'),
    };
    for (const [key, relPath] of Object.entries(rel)) {
      const dest = join(stageDir, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, staged[key]);
    }
    return { def, rel, report, offsetDeg };
  } catch (err) {
    throw new Error(
      `build ${def.id} failed at ${stage}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// Shared catalogue check: hashes, regenerated source/metadata/STEP/GLB/SVG
// byte-compare, per-catalogue validate hook, visual-review gate.
export async function checkCatalogue(
  catalogue: CatalogueAdapter,
  root: string,
  engine: ScultaEngine,
  palette: Palette,
): Promise<void> {
  const manifest = readManifest(root);
  if (!manifest) throw new Error('no manifest.json to check');
  const ids = manifest.assets.map((a) => a.id);
  if (JSON.stringify(ids) !== JSON.stringify(catalogue.order)) {
    throw new Error(`manifest inventory != catalogue order (got ${ids.length} assets)`);
  }
  const reviewPath = join(root, 'validation', 'visual-review.json');
  if (!existsSync(reviewPath)) throw new Error('missing validation/visual-review.json');
  const review = JSON.parse(readFileSync(reviewPath, 'utf8'));
  for (const id of ids) {
    const entry = manifest.assets.find((a) => a.id === id) as ManifestAsset;
    for (const key of ARTIFACT_KEYS) {
      const relPath = entry.paths[key];
      if (!relPath) throw new Error(`${id}: manifest missing path for ${key}`);
      const disk = readFileSync(join(root, relPath));
      if (sha256Hex(disk) !== entry.sha256[key]) throw new Error(`${id}: hash mismatch for ${key}`);
    }
    const def = catalogue.loadDef(id, root);
    const metadata = JSON.parse(readFileSync(join(root, entry.paths.metadata), 'utf8')) as {
      build?: { fluteOffsetDeg?: unknown; tried?: number };
      [key: string]: unknown;
    };
    const offsetDeg = catalogue.checkOffset ? catalogue.checkOffset(metadata, def) : null;
    const generated = catalogue.generate(def, palette, { fluteOffsetDeg: offsetDeg });
    const desc = catalogue.describe ? catalogue.describe(def, generated) : undefined;
    let tried: number | undefined;
    if (catalogue.offsets) {
      const idx = catalogue.offsets.indexOf(offsetDeg as number);
      if (idx === -1)
        throw new Error(`${id}: saved flute offset ${offsetDeg} is not a retry candidate`);
      tried = idx + 1;
    }
    const metadataText = `${JSON.stringify(catalogue.buildMetadata(def, generated, { description: desc, offsetDeg, tried }), null, 2)}\n`;
    if (readFileSync(join(root, entry.paths.metadata), 'utf8') !== metadataText)
      throw new Error(`${id}: saved metadata differs from regenerated metadata`);
    const savedSculta = readFileSync(join(root, entry.paths.source), 'utf8');
    if (savedSculta !== generated.source)
      throw new Error(`${id}: saved .sculta differs from regenerated source`);
    const session = engine.createSession();
    let obs: ScultaObservation;
    let lint: ScultaLintReport;
    let rawBytes: Buffer;
    let stepRegen: Buffer;
    try {
      obs = session.eval(savedSculta, { strict: true });
      if (!obs.ok) throw new Error(`${id}: saved source fails strict re-eval`);
      lint = session.lint();
      rawBytes = Buffer.from(session.exportSceneBytes('glb'));
      stepRegen = Buffer.from(session.exportSceneBytes('step'));
    } finally {
      session.free();
    }
    if (!stepRegen.equals(readFileSync(join(root, entry.paths.step))))
      throw new Error(`${id}: saved STEP differs from regenerated STEP`);
    const finalBytes = readFileSync(join(root, entry.paths.glb));
    if (!bakeGlb(rawBytes, generated, palette).equals(finalBytes))
      throw new Error(`${id}: saved GLB differs from deterministic rebake`);
    // Sheet lives at its published path; the manifest hash above covers it.
    const svg = solidcraftSvg(root, def.id);
    await catalogue.validate({
      definition: def,
      generated,
      observation: obs,
      lint,
      rawBytes,
      stepBytes: stepRegen,
      finalBytes,
      svg,
      description: desc,
      offsetDeg,
      tried: tried ?? 1,
    });
    const rev = review[id];
    if (!rev || typeof rev.observations !== 'string' || !rev.observations.trim()) {
      throw new Error(`${id}: missing or empty visual review observations`);
    }
    if (
      catalogue.requireBlueprintObservations === true &&
      (typeof rev.blueprint_observations !== 'string' || !rev.blueprint_observations.trim())
    ) {
      throw new Error(`${id}: missing or empty blueprint observations`);
    }
    for (const key of ['front', 'iso', 'quad', 'svg']) {
      if (rev[`${key}_sha256`] !== entry.sha256[key])
        throw new Error(`${id}: visual review ${key} hash mismatch`);
    }
    process.stdout.write(`check ${id}: PASS\n`);
  }
  process.stdout.write(`check: all ${ids.length} assets verified\n`);
}

export async function main(
  argv: string[],
  catalogue: CatalogueAdapter,
  root: string,
): Promise<void> {
  root = resolve(root);
  const { ids, all, check, definition, output } = parseArgs(argv, {
    customDefinition: catalogue.customDefinition === true,
  });
  const selectors = [
    ids.length ? 'id' : null,
    all ? 'all' : null,
    definition ? 'definition' : null,
  ].filter(Boolean);
  if (check && !all) throw new Error('--check requires --all');
  if (selectors.length === 0)
    throw new Error('no selector: pass --id, --all, or --definition/--output');
  if (selectors.length > 1) throw new Error(`conflicting selectors: ${selectors.join(', ')}`);
  if (definition && !output) throw new Error('--definition requires --output');
  if (!definition && output) throw new Error('--output requires --definition');
  const palette = JSON.parse(
    readFileSync(join(resolve(root), 'materials', 'palette.json'), 'utf8'),
  ) as Palette;

  if (definition) {
    const defPath = resolve(definition);
    const outDir = resolve(output as string);
    const rootReal = resolve(root);
    if (inside(rootReal, outDir))
      throw new Error('custom output must be outside the catalogue tree');
    const raw = JSON.parse(readFileSync(defPath, 'utf8'));
    if (!isSafeId(raw.id)) throw new Error(`invalid id '${raw.id}'`);
    const def = catalogue.normalizeDefinition(raw); // throws before any filesystem write
    if (existsSync(outDir) && readdirSync(outDir).length > 0)
      throw new Error('custom output dir must not exist or be empty');
    const engine = await loadEngine();
    const blenderBin = resolveBlender();
    const parent = dirname(outDir);
    if (!existsSync(parent)) throw new Error(`output parent missing: ${parent}`);
    const stageDir = mkdtempSync(join(parent, '.staging-'));
    try {
      mkdirSync(outDir, { recursive: true });
      const r = await buildOneAsset(
        catalogue,
        engine,
        def,
        palette,
        root,
        stageDir,
        blenderBin,
        true,
      );
      publishStaged(
        outDir,
        stageDir,
        [{ id: def.id, family: def.family, origin: def.origin, rel: r.rel }],
        catalogue.order,
      );
      process.stdout.write(catalogue.reportLine(r) + '\n');
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
    return;
  }

  const list = all ? [...catalogue.order] : [...ids];
  if (new Set(list).size !== list.length) throw new Error('duplicate --id values');
  const defs = list.map((id) => {
    if (!isSafeId(id)) throw new Error(`invalid id '${id}'`);
    if (!catalogue.order.includes(id)) throw new Error(`unknown id '${id}'`);
    return catalogue.loadDef(id, root); // validates filename/id match + parameters
  });
  if (check) {
    const engine = await loadEngine();
    await checkCatalogue(catalogue, root, engine, palette);
    return;
  }
  const engine = await loadEngine();
  const blenderBin = resolveBlender();
  const failures = [];
  for (const def of defs) {
    const stageDir = mkdtempSync(join(resolve(root), '.staging-'));
    try {
      const r = await buildOneAsset(catalogue, engine, def, palette, root, stageDir, blenderBin);
      publishStaged(
        root,
        stageDir,
        [
          {
            id: def.id,
            family: def.family,
            ...((def as HolderDef).interface !== undefined
              ? { interface: (def as HolderDef).interface }
              : {}),
            origin: def.origin,
            rel: r.rel,
          },
        ],
        catalogue.order,
      );
      rmSync(stageDir, { recursive: true, force: true });
      process.stdout.write(catalogue.reportLine(r) + '\n');
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
      process.stderr.write(
        `${err instanceof Error ? err.message : String(err)}\n(staging kept at ${stageDir})\n`,
      );
    }
  }
  if (failures.length)
    throw new Error(`${failures.length}/${defs.length} builds failed:\n- ${failures.join('\n- ')}`);
}
