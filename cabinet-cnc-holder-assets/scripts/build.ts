#!/usr/bin/env bun
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { main as runMain } from '../../shared/runner.ts';
import type {
  BuildResult,
  CatalogueAdapter,
  HolderDef,
  HolderGenerated,
  ValidateCtx,
} from '../../shared/types.ts';
import {
  CATALOG_ORDER,
  generate,
  loadStockDefinition,
  normalizeDefinition,
} from '../generators/holder.ts';
import { validateHolder } from './validate.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function buildMetadata(def: HolderDef, generated: HolderGenerated) {
  return {
    ...def,
    schema_version: 1,
    profile: {
      body_outer_rz: generated.profile.outer,
      nut_outer_rz: generated.profile.nutOuter,
      nut_start_mm: generated.profile.nutStart,
    },
    envelope: generated.profile.envelope,
    notes: {
      visualOnly:
        'Textured GLB is a visual mesh only; never use for feeds, radius compensation, collision tolerances, toolpath generation, material removal or machine safety.',
      illustrative:
        'Profile stations are measured from manufacturer STEP files where cited; published headline dimensions govern. Modelled variants (slotted nut on ISO20 body) are illustrative presets, not a manufacturer specification.',
      measurement:
        'Envelope sections are from the gauge plane (z=0) for consumption by holder definitions; nothing is baked into the runtime asset.',
    },
  };
}

export const catalogue: CatalogueAdapter = {
  order: CATALOG_ORDER,
  loadDef: loadStockDefinition,
  normalizeDefinition,
  generate,
  validate(ctx: ValidateCtx) {
    return validateHolder({
      definition: ctx.definition as HolderDef,
      generated: ctx.generated as HolderGenerated,
      observation: ctx.observation,
      lint: ctx.lint,
      rawBytes: ctx.rawBytes,
      finalBytes: ctx.finalBytes,
      stepBytes: ctx.stepBytes,
      svg: ctx.svg,
    });
  },
  buildMetadata,
  reportLine: (r: BuildResult) =>
    `built ${r.def.id}: tris=${r.report.triangles} rmax=${r.report.bbox_mm!.r_max}`,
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
