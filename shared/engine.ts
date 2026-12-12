import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { ScultaEngine } from 'sculta-3d';

export function resolveScultaPackageDir(): string {
  const override = process.env.SCULTA_PACKAGE_DIR || process.env.FORMA_PACKAGE_DIR;
  if (override) {
    const pkg = join(resolve(override), 'package.json');
    if (!existsSync(pkg)) throw new Error(`SCULTA_PACKAGE_DIR has no package.json: ${override}`);
    const { name, version } = JSON.parse(readFileSync(pkg, 'utf8')) as {
      name: string;
      version: string;
    };
    if (name !== 'sculta-3d' || version !== '0.4.6')
      throw new Error(`SCULTA_PACKAGE_DIR must be sculta-3d@0.4.6 (got ${name}@${version})`);
    return resolve(override);
  }
  try {
    // sculta-3d does not export ./package.json; resolve the entry (lib/index.mjs) instead.
    const entry = fileURLToPath(import.meta.resolve('sculta-3d'));
    const guess = join(dirname(entry), '..');
    const { name, version } = JSON.parse(readFileSync(join(guess, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
    };
    if (name === 'sculta-3d' && version === '0.4.6') return resolve(guess);
  } catch {
    /* fall through to cache scan */
  }
  const cache = process.env.npm_config_cache || join(homedir(), '.npm');
  const npx = join(cache, '_npx');
  if (existsSync(npx)) {
    const glob = new Bun.Glob(join(npx, '*', 'node_modules', 'sculta-3d', 'package.json'));
    for (const pkg of glob.scanSync()) {
      try {
        const { name, version } = JSON.parse(readFileSync(pkg, 'utf8')) as {
          name: string;
          version: string;
        };
        if (name === 'sculta-3d' && version === '0.4.6') return dirname(pkg);
      } catch {
        /* keep scanning */
      }
    }
  }
  throw new Error(
    'sculta-3d@0.4.6 not found; restore with: npm exec --yes --package=sculta-3d@0.4.6 -- sculta-3d --version',
  );
}

type ScultaLib = { loadSculta: () => Promise<ScultaEngine> };
let _engine: ScultaEngine | null = null;
export async function loadEngine(): Promise<ScultaEngine> {
  if (_engine) return _engine;
  const dir = resolveScultaPackageDir();
  const lib = (await import(pathToFileURL(join(dir, 'lib', 'index.mjs')).href)) as ScultaLib;
  _engine = await lib.loadSculta();
  return _engine;
}

export function resolveBlender() {
  if (process.env.BLENDER_BIN) {
    if (!existsSync(process.env.BLENDER_BIN))
      throw new Error(`BLENDER_BIN not found: ${process.env.BLENDER_BIN}`);
    return process.env.BLENDER_BIN;
  }
  try {
    const found = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['blender'], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')[0];
    if (found && existsSync(found)) return found;
  } catch {
    /* fall through */
  }
  const mac = '/Applications/Blender.app/Contents/MacOS/Blender';
  if (existsSync(mac)) return mac;
  throw new Error('blender not found (BLENDER_BIN, PATH, or macOS app)');
}
