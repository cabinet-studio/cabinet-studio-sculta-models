import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

import type { BuiltEntry, Manifest, ManifestAsset } from './types.ts';

export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export const ARTIFACT_KEYS = [
  'source',
  'glb',
  'step',
  'svg',
  'front',
  'iso',
  'quad',
  'metadata',
  'validation',
];
export function relPaths(id: string): { [key: string]: string } {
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

export function readManifest(outRoot: string): Manifest | null {
  const p = join(outRoot, 'manifest.json');
  if (!existsSync(p)) return null;
  const m = JSON.parse(readFileSync(p, 'utf8')) as Manifest;
  if (m.format_version !== 1) throw new Error('foreign manifest (format_version != 1)');
  for (const a of m.assets || []) {
    for (const rel of Object.values(a.paths || {})) {
      if (isAbsolute(rel) || rel.split('/').includes('..'))
        throw new Error('foreign manifest (escaping path)');
    }
  }
  return m;
}
function ownedPaths(manifest: Manifest | null): Set<string> {
  const owned = new Set<string>();
  for (const a of manifest?.assets || []) {
    for (const rel of Object.values(a.paths || {})) owned.add(rel);
  }
  return owned;
}

export function publishStaged(
  outRoot: string,
  stageDir: string,
  built: BuiltEntry[],
  catalogOrder: string[],
): void {
  const prev = readManifest(outRoot);
  const owned = ownedPaths(prev);
  if (existsSync(outRoot) && lstatSync(outRoot).isSymbolicLink())
    throw new Error('output root is a symlink');
  const backupDir = join(stageDir, '.backup');
  mkdirSync(backupDir, { recursive: true });
  const moved: [string | null, string][] = [];
  try {
    for (const b of built) {
      for (const [, relPath] of Object.entries(b.rel)) {
        const dest = join(outRoot, relPath);
        const stagedFile = join(stageDir, relPath);
        if (existsSync(dest)) {
          if (lstatSync(dest).isSymbolicLink())
            throw new Error(`refusing symlink output: ${relPath}`);
          if (!lstatSync(dest).isFile()) throw new Error(`refusing non-file output: ${relPath}`);
          // In-place input (stock sheet in exports/blueprints/): already
          // byte-identical at the destination, nothing to publish over it.
          if (existsSync(stagedFile) && readFileSync(stagedFile).equals(readFileSync(dest)))
            continue;
          if (!owned.has(relPath)) throw new Error(`refusing foreign output: ${relPath}`);
          const backup = join(backupDir, relPath);
          mkdirSync(dirname(backup), { recursive: true });
          renameSync(dest, backup);
          moved.push([backup, dest]);
        } else {
          mkdirSync(dirname(dest), { recursive: true });
        }
        renameSync(stagedFile, dest);
        moved.push([null, dest]);
      }
    }
    const known = new Set(catalogOrder);
    const ids = new Set([...(prev ? prev.assets.map((a) => a.id) : []), ...built.map((b) => b.id)]);
    const order = [
      ...catalogOrder.filter((id) => ids.has(id)),
      ...[...ids].filter((id) => !known.has(id)).sort(),
    ];
    const assets = order.map((id) => {
      const b = built.find((x) => x.id === id);
      if (b) {
        const sha256: { [key: string]: string } = {};
        for (const [key, relPath] of Object.entries(b.rel))
          sha256[key] = sha256Hex(readFileSync(join(outRoot, relPath)));
        return {
          id: b.id,
          family: b.family,
          ...(b.interface !== undefined ? { interface: b.interface } : {}),
          origin: b.origin,
          paths: b.rel,
          sha256,
        };
      }
      return prev?.assets.find((a) => a.id === id) as ManifestAsset;
    });
    const manifest: Manifest = {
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
      } catch {
        /* best effort */
      }
    }
    throw err;
  }
}
