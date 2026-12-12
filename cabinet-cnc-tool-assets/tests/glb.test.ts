import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadEngine } from '../../shared/engine.ts';
import { bakeGlb, decodeGlb, readAccessor } from '../../shared/glb.ts';
import { loadStockDefinition } from '../generators/common.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const palette = JSON.parse(readFileSync(join(ROOT, 'materials', 'palette.json'), 'utf8'));

function pngInfo(buf: Buffer, off: number) {
  assert.deepEqual([...buf.subarray(off, off + 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(buf.subarray(off + 12, off + 16).toString(), 'IHDR');
  return { width: buf.readUInt32BE(off + 16), height: buf.readUInt32BE(off + 20) };
}

test('bake preserves mesh bytes, binds valid PNGs and is deterministic', async () => {
  const engine = await loadEngine();
  const session = engine.createSession();
  let raw: Buffer = Buffer.alloc(0);
  try {
    session.eval(
      'units("mm")\ntool_body = cyl(4.75, 25, segs=64, z0=0) | mat("aged_amber_carbide", color=(0.72,0.53,0.26), metallic=0.85, roughness=0.38) | smooth(angle=30) | unwrap(angle=45, margin=0.02)',
      { strict: true },
    );
    raw = Buffer.from(session.exportSceneBytes('glb'));
  } finally {
    session.free();
  }
  const def = loadStockDefinition('compression-spiral-9.5-z3', ROOT);
  const { generate } = await import('../generators/common.ts');
  const generated = generate(def, palette);
  const a = bakeGlb(raw, generated, palette);
  const b = bakeGlb(raw, generated, palette);
  assert.deepEqual(a, b);
  const r = decodeGlb(raw),
    f = decodeGlb(a);
  assert.deepEqual(f.bin.subarray(0, r.bin.length), r.bin);
  assert.deepEqual(f.json.nodes, r.json.nodes);
  assert.deepEqual(f.json.meshes, r.json.meshes);
  assert.deepEqual(f.json.accessors, r.json.accessors);
  for (const m of f.json.materials!) {
    assert.ok(m.pbrMetallicRoughness!.baseColorTexture);
    assert.ok(m.pbrMetallicRoughness!.metallicRoughnessTexture);
    assert.ok(m.normalTexture);
    assert.equal(m.pbrMetallicRoughness!.baseColorTexture.texCoord, 0);
  }
  for (const img of f.json.images!) {
    assert.equal(img.mimeType, 'image/png');
    const view = f.json.bufferViews![img.bufferView as number];
    const info = pngInfo(f.bin, view.byteOffset as number);
    assert.ok(info.width === 512 || info.width === 1024);
    assert.equal(info.width, info.height);
  }
  // original POSITION bytes identical
  const rp = readAccessor(r, 0),
    fp = readAccessor(f, 0);
  assert.deepEqual(
    Buffer.from(fp.bytes.buffer, fp.bytes.byteOffset, fp.bytes.byteLength),
    Buffer.from(rp.bytes.buffer, rp.bytes.byteOffset, rp.bytes.byteLength),
  );
});

test('bake rejects corrupt lengths and out-of-range indices', async () => {
  const engine = await loadEngine();
  const session = engine.createSession();
  let raw: Buffer = Buffer.alloc(0);
  try {
    session.eval('units("mm")\ntool_body = cyl(2, 4, z0=0) | unwrap()', { strict: true });
    raw = Buffer.from(session.exportSceneBytes('glb'));
  } finally {
    session.free();
  }
  const badLen = Buffer.from(raw);
  badLen.writeUInt32LE(badLen.readUInt32LE(8) + 100, 8);
  assert.throws(() => decodeGlb(badLen), /length/);
  const badJson = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0' },
      accessors: [{ bufferView: 0, count: 10, componentType: 5126, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteLength: 4 }],
    }),
  );
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + badJson.length, 8);
  head.writeUInt32LE(badJson.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  assert.throws(() => decodeGlb(Buffer.concat([head, badJson])), /bounds|bufferView/i);
});
