#!/usr/bin/env bun
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { main as runMain } from '../../shared/runner.ts';
import type {
  BuildInfo,
  BuildResult,
  CatalogueAdapter,
  ToolDef,
  ToolGenerated,
  ValidateCtx,
} from '../../shared/types.ts';
import {
  CATALOG_ORDER,
  generate,
  loadStockDefinition,
  normalizeDefinition,
} from '../generators/common.ts';
import { describeTool, type ToolDescription } from '../generators/engineering.ts';
import { validateAsset } from './validate.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Appended angles are verified passes (135: unequal roundover; 15/105/165:
// stock roundover; 150/30: spares). Prefix order otherwise preserved: existing
// builds keep their offsets. 125 replaces 102.5 in slot 6: countersink's first
// five candidates fail strict eval under Bun/JSC trig, and 125deg is within
// 2.5deg of the Node-built 7.5deg phase by its 3-flute symmetry; dovetail and
// compression-spiral still fail 125 and keep their later offsets.
export const OFFSET_CANDIDATES = [
  7.5, 24.5, 41.5, 58.5, 83.5, 125, 131.5, 135, 15, 105, 165, 150, 30, 20, 195,
];

function buildMetadata(
  def: ToolDef,
  _generated: ToolGenerated,
  { description, offsetDeg, tried }: BuildInfo,
) {
  const desc = description as ToolDescription;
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
      visualOnly:
        'Textured GLB is a visual mesh only; never use for feeds, radius compensation, collision tolerances, toolpath generation, material removal or machine safety.',
      illustrative: 'Dimensions are generic illustrative presets, not manufacturer specifications.',
      measurement:
        'Measurement overlays consume this metadata dynamically; nothing is baked into the runtime asset.',
    },
  };
}

export const catalogue: CatalogueAdapter = {
  order: CATALOG_ORDER,
  loadDef: loadStockDefinition,
  normalizeDefinition,
  generate,
  describe: describeTool,
  offsets: OFFSET_CANDIDATES,
  customDefinition: true,
  requireBlueprintObservations: true,
  checkOffset(metadata: { [key: string]: unknown }, def: ToolDef) {
    const o = (metadata.build as { fluteOffsetDeg?: unknown } | undefined)?.fluteOffsetDeg;
    if (typeof o !== 'number') throw new Error(`${def.id}: metadata missing build.fluteOffsetDeg`);
    return o;
  },
  validate(ctx: ValidateCtx) {
    return validateAsset({
      definition: ctx.definition as ToolDef,
      generated: ctx.generated as ToolGenerated,
      observation: ctx.observation,
      lint: ctx.lint,
      rawBytes: ctx.rawBytes,
      finalBytes: ctx.finalBytes,
      stepBytes: ctx.stepBytes,
      svg: ctx.svg,
      offsetDeg: ctx.offsetDeg,
      tried: ctx.tried,
      description: ctx.description as ToolDescription,
    });
  },
  buildMetadata,
  reportLine: (r: BuildResult) =>
    `built ${r.def.id}: offset=${r.offsetDeg} tris=${r.report.triangles}`,
};

export async function main(argv = process.argv.slice(2), root = ROOT) {
  return runMain(argv, catalogue, root);
}

const invoked =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invoked)
  main().then(
    () => {},
    (err) => {
      process.stderr.write(`ERR: ${err.message}\n`);
      process.exit(1);
    },
  );
