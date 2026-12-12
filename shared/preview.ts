import { rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PREVIEW_PY = join(dirname(fileURLToPath(import.meta.url)), 'preview.py');

export function runPreview(
  blenderBin: string,
  finalBytes: Buffer,
  stageDir: string,
  id: string,
): string {
  const stageGlb = join(stageDir, `tmp-${id}.glb`);
  const prefix = join(stageDir, `pv-${id}`);
  writeFileSync(stageGlb, finalBytes);
  try {
    const proc = Bun.spawnSync(
      [
        blenderBin,
        '--background',
        '--factory-startup',
        '--python-exit-code',
        '1',
        '--python',
        PREVIEW_PY,
        '--',
        stageGlb,
        prefix,
      ],
      { stdout: 'pipe', stderr: 'pipe', timeout: 600000 },
    );
    if (proc.exitCode !== 0)
      throw new Error(
        `blender preview failed: ${Buffer.from(proc.stderr).toString('utf8').slice(-800)}`,
      );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.startsWith('blender preview failed:')) throw e;
    throw new Error(`blender preview failed: ${msg.slice(-800)}`);
  } finally {
    rmSync(stageGlb, { force: true });
  }
  return prefix;
}
