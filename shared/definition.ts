import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const isSafeId = (id: unknown): boolean =>
  typeof id === 'string' && /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id);

export function fail(msg: string): never {
  throw new Error(msg);
}

export function num(g: { [key: string]: unknown }, k: string): number {
  const v = g[k];
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`geometry.${k} must be a finite number`);
  return v;
}

export function makeLoadStockDefinition<T>(
  normalize: (raw: unknown) => T,
  opts: { checkSafeId: boolean; mismatch: (id: string, rawId: unknown) => string },
): (id: string, root: string) => T {
  return (id, root) => {
    if (opts.checkSafeId && !isSafeId(id)) fail(`invalid id '${id}'`);
    const text = readFileSync(join(root, 'definitions', `${id}.json`), 'utf8');
    const raw = JSON.parse(text) as { id?: unknown };
    if (raw.id !== id) fail(opts.mismatch(id, raw.id));
    return normalize(raw);
  };
}
