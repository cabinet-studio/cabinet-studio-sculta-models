import { deflateSync } from 'node:zlib';

import type { HolderGenerated, Palette, ToolGenerated } from './types.ts';

export interface GlbBufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  [key: string]: unknown;
}
export interface GlbAccessor {
  componentType: number;
  type: string;
  bufferView: number;
  byteOffset?: number;
  count: number;
  [key: string]: unknown;
}
export interface GlbImage {
  bufferView?: number;
  mimeType?: string;
  [key: string]: unknown;
}
export interface GlbMaterial {
  name?: string;
  pbrMetallicRoughness?: {
    baseColorTexture?: { index: number; texCoord: number };
    metallicRoughnessTexture?: { index: number; texCoord: number };
  };
  normalTexture?: { index: number; texCoord: number };
  [key: string]: unknown;
}
export interface GlbNode {
  mesh?: number;
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  name?: string;
  [key: string]: unknown;
}
export interface GlbPrimitive {
  attributes: { [key: string]: number };
  indices?: number;
  mode?: number;
  material?: number;
  [key: string]: unknown;
}
export interface GlbMesh {
  primitives: GlbPrimitive[];
  [key: string]: unknown;
}
export interface GlbJson {
  bufferViews?: GlbBufferView[];
  accessors?: GlbAccessor[];
  images?: GlbImage[];
  meshes?: GlbMesh[];
  nodes?: GlbNode[];
  materials?: GlbMaterial[];
  samplers?: { wrapS?: number; minFilter?: number; magFilter?: number; [key: string]: unknown }[];
  textures?: { sampler?: number; [key: string]: unknown }[];
  buffers?: { byteLength: number; [key: string]: unknown }[];
  [key: string]: unknown;
}
export interface GlbDecoded {
  json: GlbJson;
  bin: Buffer;
  bytes: Buffer;
}

const GLB_MAGIC = 0x46546c67;
const JSON_TYPE = 0x4e4f534a;
const BIN_TYPE = 0x004e4942;

const COMP_SIZE: { [key: number]: number } = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};
const TYPE_COUNT: { [key: string]: number } = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

export function decodeGlb(input: Buffer | Uint8Array): GlbDecoded {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length < 20) throw new Error('GLB too short for header');
  if (bytes.readUInt32LE(0) !== GLB_MAGIC) throw new Error('GLB bad magic');
  if (bytes.readUInt32LE(4) !== 2) throw new Error('GLB unsupported version (need 2.0)');
  if (bytes.readUInt32LE(8) !== bytes.length) throw new Error('GLB total length mismatch');
  const jsonLen = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== JSON_TYPE) throw new Error('GLB first chunk must be JSON');
  if (20 + jsonLen > bytes.length) throw new Error('GLB JSON chunk overruns file');
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString('utf8')) as GlbJson;
  let bin: Buffer = Buffer.alloc(0);
  const off = 20 + jsonLen;
  if (off < bytes.length) {
    const binLen = bytes.readUInt32LE(off);
    if (bytes.readUInt32LE(off + 4) !== BIN_TYPE) throw new Error('GLB second chunk must be BIN');
    if (off + 8 + binLen > bytes.length) throw new Error('GLB BIN chunk overruns file');
    if (off + 8 + binLen !== bytes.length) throw new Error('GLB trailing bytes after BIN chunk');
    bin = bytes.subarray(off + 8, off + 8 + binLen) as Buffer;
  }
  const views = json.bufferViews || [];
  views.forEach((v, i) => {
    if (v.buffer !== 0 && v.buffer !== undefined)
      throw new Error(`bufferView ${i} uses unsupported buffer ${v.buffer}`);
    if ((v.byteOffset || 0) + v.byteLength > bin.length)
      throw new Error(`bufferView ${i} out of BIN bounds`);
  });
  (json.accessors || []).forEach((a, i) => {
    const size = COMP_SIZE[a.componentType] * TYPE_COUNT[a.type];
    if (!size) throw new Error(`accessor ${i} has unsupported layout ${a.componentType}/${a.type}`);
    const v = views[a.bufferView];
    if (!v) throw new Error(`accessor ${i} references missing bufferView ${a.bufferView}`);
    if (v.byteStride !== undefined) throw new Error(`accessor ${i} uses unsupported byte stride`);
    if ((a.byteOffset || 0) + a.count * size > v.byteLength)
      throw new Error(`accessor ${i} exceeds bufferView bounds`);
  });
  (json.images || []).forEach((img, i) => {
    if (img.bufferView === undefined)
      throw new Error(`image ${i} must use bufferView (no external URIs)`);
    if (!views[img.bufferView]) throw new Error(`image ${i} references missing bufferView`);
  });
  return { json, bin, bytes: bytes as Buffer };
}

export function readAccessor(
  decoded: GlbDecoded,
  index: number,
): { bytes: Buffer; count: number; componentType: number; type: string } {
  const { json, bin } = decoded;
  const a = json.accessors![index];
  if (!a) throw new Error(`accessor ${index} out of range`);
  const v = json.bufferViews![a.bufferView];
  const size = COMP_SIZE[a.componentType] * TYPE_COUNT[a.type];
  const start = (v.byteOffset || 0) + (a.byteOffset || 0);
  const bytes = bin.subarray(start, start + a.count * size) as Buffer;
  return { bytes, count: a.count, componentType: a.componentType, type: a.type };
}

export function accessorArray(
  decoded: GlbDecoded,
  index: number,
): {
  array: Float32Array | Uint16Array | Uint32Array | Uint8Array;
  count: number;
  itemSize: number;
} {
  const { bytes, count, componentType, type } = readAccessor(decoded, index);
  const n = TYPE_COUNT[type];
  const fresh = new Uint8Array(bytes); // fresh ArrayBuffer: always aligned
  const arr = (() => {
    switch (componentType) {
      case 5126:
        return new Float32Array(fresh.buffer, 0, count * n);
      case 5123:
        return new Uint16Array(fresh.buffer, 0, count * n);
      case 5125:
        return new Uint32Array(fresh.buffer, 0, count * n);
      case 5121:
        return new Uint8Array(fresh.buffer, 0, count * n);
      default:
        throw new Error(`unsupported accessor component ${componentType}`);
    }
  })();
  return { array: arr, count, itemSize: n };
}

// ---- minimal PNG encoder (8-bit RGB, filter 0) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
  return Buffer.concat([head, data, crc]);
}

export function encodePngRgb(width: number, height: number, rgb: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    rows[y * (1 + width * 3)] = 0;
    Buffer.from(new Uint8Array(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3)).copy(
      rows,
      y * (1 + width * 3) + 1,
    );
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- procedural engraving patterns (physical space, deterministic) ----
function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function patternHeight(
  role: string,
  p: { x: number; y: number; z: number; r: number; theta: number },
  ctx: { harmonics: number; flutePhase: (z: number) => number; flutes: number },
): number {
  // p: {x, y, z, r, theta}, ctx: {harmonics, flutePhase(z), flutes, amp}
  const { x, y, z, theta } = p;
  if (role === 'polished') {
    return 0.25 * (Math.sin(9 * theta + 1.3) * Math.sin(0.9 * z + 0.5));
  }
  if (role === 'cap') {
    return Math.sin((2 * Math.PI * x) / 0.6 + 1.1) * Math.sin((2 * Math.PI * y) / 0.6 + 2.9);
  }
  if (role === 'shank') {
    const k = ctx.harmonics;
    return (
      (Math.sin(k * theta + 1.7) * (0.75 + 0.25 * Math.sin((2 * Math.PI * z) / 7 + 0.4)) +
        0.3 * Math.sin(2 * k * theta + 4.2)) /
      1.3
    );
  }
  // cutting walls: faint flute-following grind lines only (no cross-hatch:
  // diagonal terms alias into visible stripes at preview resolution)
  const phi = theta - ctx.flutePhase(z);
  const k = ctx.harmonics;
  return Math.sin(k * phi + 0.6) * 0.6;
}

function classifyPrimitive(matName: string, normal: number[], r: number): string {
  if (matName === 'polished_cutting_edge') return 'polished';
  const axial = Math.abs(normal[2]);
  if (axial > 0.7 || r < 0.4) return 'cap';
  if (matName === 'brushed_tool_steel') return 'shank';
  return 'cutting';
}

function bakeMeshAtlas(
  decoded: GlbDecoded,
  meshIndex: number,
  size: number,
  generated: ToolGenerated | HolderGenerated,
): { base: Buffer; nrm: Buffer; mr: Buffer; uncovered: number; primCounts: number[] } {
  const { json } = decoded;
  const mesh = json.meshes![meshIndex];
  const surf = generated.surface;
  const rNom = surf?.shankRadius || surf?.cuttingRadius || 5;
  const harmonics = Math.max(8, Math.round((2 * Math.PI * rNom) / 0.35));
  const flutePhase = (z: number): number =>
    (generated.phaseAtZ ? generated.phaseAtZ(z) : 0) + (surf?.fluteOffsetRad || 0);
  const ctx = { harmonics, flutePhase, flutes: surf?.fluteCount || 1 };

  // Gather world-space (source-mm) triangles with UVs + material per primitive.
  const nodes = json.nodes || [];
  const nodeOfMesh = nodes.findIndex((n) => n.mesh === meshIndex);
  const mat4 = nodeOfMesh >= 0 && nodes[nodeOfMesh].matrix ? nodes[nodeOfMesh].matrix : null;
  const applyMat = (v: number[]): number[] => {
    if (!mat4) return v;
    const [x, y, z] = v;
    const w = mat4[3] * x + mat4[7] * y + mat4[11] * z + mat4[15];
    return [
      (mat4[0] * x + mat4[4] * y + mat4[8] * z + mat4[12]) / w,
      (mat4[1] * x + mat4[5] * y + mat4[9] * z + mat4[13]) / w,
      (mat4[2] * x + mat4[6] * y + mat4[10] * z + mat4[14]) / w,
    ];
  };
  const toSrc = ([gx, gy, gz]: number[]): number[] => [1000 * gx, -1000 * gz, 1000 * gy]; // glTF Y-up m -> source Z-up mm
  const toSrcDir = ([gx, gy, gz]: number[]): number[] => {
    const v = [gx, -gz, gy];
    const l = Math.hypot(...v) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };

  const tris: { P: number[][]; N: number[][]; U: number[][]; mat: string; pi: number }[] = [];
  const primCounts = mesh.primitives.map(() => 0);
  mesh.primitives.forEach((prim, pi) => {
    const pos = accessorArray(decoded, prim.attributes.POSITION).array;
    const nor = accessorArray(decoded, prim.attributes.NORMAL).array;
    const uv = accessorArray(decoded, prim.attributes.TEXCOORD_0).array;
    const idx = prim.indices !== undefined ? accessorArray(decoded, prim.indices).array : null;
    const matName = ((json.materials?.[prim.material as number] || {}) as GlbMaterial).name || '';
    const nTri = idx ? idx.length / 3 : pos.length / 9;
    for (let t = 0; t < nTri; t++) {
      const vi = idx ? [idx[3 * t], idx[3 * t + 1], idx[3 * t + 2]] : [3 * t, 3 * t + 1, 3 * t + 2];
      const P = vi.map((k) => toSrc(applyMat([pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]])));
      const N = vi.map((k) => toSrcDir([nor[3 * k], nor[3 * k + 1], nor[3 * k + 2]]));
      const U = vi.map((k) => [uv[2 * k], uv[2 * k + 1]]);
      tris.push({ P, N, U, mat: matName, pi });
    }
  });

  const cover = new Int32Array(size * size).fill(-1);
  const bary = new Float32Array(size * size * 3);
  const edge = (a: number[], b: number[], c: number[]): number =>
    (c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0]);
  tris.forEach((tri, ti) => {
    const [u0, u1, u2] = tri.U;
    const area = edge(u0, u1, u2);
    if (Math.abs(area) < 1e-12) return;
    const xs = tri.U.map((u) => u[0] * size),
      ys = tri.U.map((u) => u[1] * size);
    const x0 = Math.max(0, Math.floor(Math.min(...xs))),
      x1 = Math.min(size - 1, Math.ceil(Math.max(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys))),
      y1 = Math.min(size - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const p = [(x + 0.5) / size, (y + 0.5) / size];
        const w0 = edge(u1, u2, p) / area,
          w1 = edge(u2, u0, p) / area,
          w2 = edge(u0, u1, p) / area;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        const o = y * size + x;
        if (cover[o] !== -1) continue;
        cover[o] = ti;
        bary[3 * o] = w0;
        bary[3 * o + 1] = w1;
        bary[3 * o + 2] = w2;
        primCounts[tri.pi]++;
      }
    }
  });

  const uncovered = primCounts.filter((c) => c === 0).length;
  // 4px nearest-chart dilation (fills uncovered only; never overwrites charts).
  const owner = Int32Array.from(cover);
  for (let pass = 0; pass < 4; pass++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const o = y * size + x;
        if (owner[o] !== -1) continue;
        const cand = [];
        if (x > 0 && owner[o - 1] !== -1) cand.push(owner[o - 1]);
        if (y > 0 && owner[o - size] !== -1) cand.push(owner[o - size]);
        if (x < size - 1 && owner[o + 1] !== -1) cand.push(owner[o + 1]);
        if (y < size - 1 && owner[o + size] !== -1) cand.push(owner[o + size]);
        if (cand.length) owner[o] = cand[0];
      }
    }
  }

  const base = Buffer.alloc(size * size * 3, 255);
  const nrm = Buffer.alloc(size * size * 3);
  const mr = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) nrm[i * 3 + 2] = 255;
  for (let i = 0; i < size * size; i++) {
    mr[i * 3] = 255;
    mr[i * 3 + 1] = 255;
    mr[i * 3 + 2] = 255;
  }

  const hAt = (role: string, P: number[]): number => {
    const [x, y, z] = P;
    const r = Math.hypot(x, y);
    return patternHeight(role, { x, y, z, r, theta: Math.atan2(y, x) }, ctx);
  };

  for (let o = 0; o < size * size; o++) {
    const ti = owner[o];
    if (ti === -1) continue;
    const tri = tris[ti];
    const w0 = cover[o] === -1 ? 1 / 3 : bary[3 * o],
      w1 = cover[o] === -1 ? 1 / 3 : bary[3 * o + 1],
      w2 = cover[o] === -1 ? 1 / 3 : bary[3 * o + 2];
    const P = [0, 1, 2].map((k) => w0 * tri.P[0][k] + w1 * tri.P[1][k] + w2 * tri.P[2][k]);
    let N = [0, 1, 2].map((k) => w0 * tri.N[0][k] + w1 * tri.N[1][k] + w2 * tri.N[2][k]);
    const nl = Math.hypot(...N) || 1;
    N = N.map((v) => v / nl);
    const r = Math.hypot(P[0], P[1]);
    const role = classifyPrimitive(tri.mat, N, r);
    // Tangent frame from UV derivatives (orthogonalized, UV sign kept).
    const [p0, p1, p2] = tri.P;
    const [t0, t1, t2] = tri.U;
    const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    const d1 = [t1[0] - t0[0], t1[1] - t0[1]],
      d2 = [t2[0] - t0[0], t2[1] - t0[1]];
    const det = d1[0] * d2[1] - d2[0] * d1[1];
    let T: number[];
    let B: number[];
    if (Math.abs(det) < 1e-12) {
      T = Math.abs(N[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      T = T.map((v, k) => v - N[k] * (T[0] * N[0] + T[1] * N[1] + T[2] * N[2]));
      const l = Math.hypot(...T) || 1;
      T = T.map((v) => v / l);
      B = [N[1] * T[2] - N[2] * T[1], N[2] * T[0] - N[0] * T[2], N[0] * T[1] - N[1] * T[0]];
    } else {
      const f = 1 / det;
      let T0 = [
        (e1[0] * d2[1] - e2[0] * d1[1]) * f,
        (e1[1] * d2[1] - e2[1] * d1[1]) * f,
        (e1[2] * d2[1] - e2[2] * d1[1]) * f,
      ];
      const B0 = [
        (e2[0] * d1[0] - e1[0] * d2[0]) * f,
        (e2[1] * d1[0] - e1[1] * d2[0]) * f,
        (e2[2] * d1[0] - e1[2] * d2[0]) * f,
      ];
      const d = T0[0] * N[0] + T0[1] * N[1] + T0[2] * N[2];
      T0 = T0.map((v, k) => v - N[k] * d);
      const l = Math.hypot(...T0) || 1;
      T = T0.map((v) => v / l);
      const c = [N[1] * T[2] - N[2] * T[1], N[2] * T[0] - N[0] * T[2], N[0] * T[1] - N[1] * T[0]];
      const w = c[0] * B0[0] + c[1] * B0[1] + c[2] * B0[2] < 0 ? -1 : 1;
      B = c.map((v) => v * w);
    }
    const amp = role === 'polished' ? 0.0004 : role === 'cap' ? 0.001 : 0.0012;
    const fade =
      smoothstep(0.4, 1.5, r) *
      (role === 'cap' || role === 'polished' ? 1 : 1 - 0.5 * smoothstep(0.3, 0.7, Math.abs(N[2])));
    const eps = 0.03;
    const h = hAt(role, P);
    const hx =
      (hAt(role, [P[0] + T[0] * eps, P[1] + T[1] * eps, P[2] + T[2] * eps]) -
        hAt(role, [P[0] - T[0] * eps, P[1] - T[1] * eps, P[2] - T[2] * eps])) /
      (2 * eps);
    const hy =
      (hAt(role, [P[0] + B[0] * eps, P[1] + B[1] * eps, P[2] + B[2] * eps]) -
        hAt(role, [P[0] - B[0] * eps, P[1] - B[1] * eps, P[2] - B[2] * eps])) /
      (2 * eps);
    const shade = Math.min(1, Math.max(0, 0.5 + 0.5 * h));
    const dark = 1 - 0.02 * shade * fade;
    base[3 * o] = Math.round(255 * dark);
    base[3 * o + 1] = Math.round(255 * dark);
    base[3 * o + 2] = Math.round(255 * dark);
    const cap = role === 'polished' ? 0.015 : 0.04;
    let nx = -hx * amp * 60 * fade,
      ny = -hy * amp * 60 * fade;
    const nl2 = Math.hypot(nx, ny);
    if (nl2 > cap) {
      nx = (nx / nl2) * cap;
      ny = (ny / nl2) * cap;
    }
    const nz = Math.sqrt(Math.max(0.01, 1 - nx * nx - ny * ny));
    nrm[3 * o] = Math.round(128 + 127 * nx);
    nrm[3 * o + 1] = Math.round(128 + 127 * ny);
    nrm[3 * o + 2] = Math.round(128 + 127 * nz);
    const mult = 1 - 0.03 * shade * fade;
    mr[3 * o] = 255;
    mr[3 * o + 1] = Math.round(255 * mult);
    mr[3 * o + 2] = Math.round(255 * mult);
  }
  return { base, nrm, mr, uncovered, primCounts };
}

export function bakeGlb(
  rawBytes: Buffer | Uint8Array,
  generated: ToolGenerated | HolderGenerated,
  _palette: Palette,
): Buffer {
  const raw = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
  const decoded = decodeGlb(raw);
  const json = JSON.parse(JSON.stringify(decoded.json)) as GlbJson;
  const meshCount = (json.meshes || []).length;
  if (!meshCount) throw new Error('bakeGlb: no meshes to texture');
  for (const mesh of json.meshes!) {
    for (const prim of mesh.primitives) {
      if (prim.attributes.TEXCOORD_0 === undefined)
        throw new Error('bakeGlb: primitive lacks TEXCOORD_0');
      if (prim.material === undefined) throw new Error('bakeGlb: primitive lacks material');
    }
  }

  // Rasterize each unique mesh (512, retry 1024 when a chart is uncovered).
  const atlases = [];
  for (let mi = 0; mi < meshCount; mi++) {
    let atlas = bakeMeshAtlas(decoded, mi, 512, generated);
    if (atlas.uncovered > 0) {
      atlas = bakeMeshAtlas(decoded, mi, 1024, generated);
      if (atlas.uncovered > 0)
        throw new Error(
          `bakeGlb: mesh ${mi} has ${atlas.uncovered} uncovered charts at 1024 (fix unwrap/geometry)`,
        );
    }
    atlases.push(atlas);
  }

  // Encode + append images (4-byte aligned, original BIN untouched).
  const chunks = [decoded.bin];
  let cursor = decoded.bin.length;
  const pad = (n: number): number => (4 - (n % 4)) % 4;
  const views = json.bufferViews as GlbBufferView[];
  if (!json.images) json.images = [];
  const images = json.images;
  if (!json.samplers) json.samplers = [];
  const samplers = json.samplers;
  if (!json.textures) json.textures = [];
  const textures = json.textures;
  samplers.push({ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 });
  const samplerIdx = samplers.length - 1;

  const meshTex: number[][] = [];
  atlases.forEach((atlas) => {
    const size = Math.round(Math.sqrt(atlas.base.length / 3));
    const pngs = [
      encodePngRgb(size, size, atlas.base),
      encodePngRgb(size, size, atlas.nrm),
      encodePngRgb(size, size, atlas.mr),
    ];
    const texIdx = [];
    for (const png of pngs) {
      const off = cursor;
      chunks.push(png);
      cursor += png.length;
      const p = pad(png.length);
      if (p) {
        chunks.push(Buffer.alloc(p));
        cursor += p;
      }
      views.push({ buffer: 0, byteOffset: off, byteLength: png.length });
      images.push({ bufferView: views.length - 1, mimeType: 'image/png' });
      textures.push({ source: images.length - 1, sampler: samplerIdx });
      texIdx.push(textures.length - 1);
    }
    meshTex.push(texIdx);
  });

  // Bind per-mesh textures; clone a material JSON entry only when it is shared
  // across meshes with different atlases (name + factors retained).
  const matMeshes = new Map<number, Set<number>>();
  json.meshes!.forEach((mesh, mi) => {
    mesh.primitives.forEach((prim) => {
      if (!matMeshes.has(prim.material as number))
        matMeshes.set(prim.material as number, new Set());
      matMeshes.get(prim.material as number)!.add(mi);
    });
  });
  const cloneFor = new Map<string, number>(); // `${matIdx}:${meshIdx}` -> newMatIdx
  json.meshes!.forEach((mesh, mi) => {
    mesh.primitives.forEach((prim) => {
      const shared = matMeshes.get(prim.material as number)!.size > 1;
      let target: number = prim.material as number;
      if (shared) {
        const key = `${prim.material}:${mi}`;
        if (!cloneFor.has(key)) {
          cloneFor.set(key, (json.materials as GlbMaterial[]).length);
          json.materials!.push(
            JSON.parse(JSON.stringify(json.materials![prim.material as number])),
          );
        }
        target = cloneFor.get(key)!;
        prim.material = target;
      }
      const mat = (json.materials as GlbMaterial[])[target];
      mat.pbrMetallicRoughness = mat.pbrMetallicRoughness || {};
      mat.pbrMetallicRoughness.baseColorTexture = { index: meshTex[mi][0], texCoord: 0 };
      mat.pbrMetallicRoughness.metallicRoughnessTexture = { index: meshTex[mi][2], texCoord: 0 };
      mat.normalTexture = { index: meshTex[mi][1], texCoord: 0 };
    });
  });
  json.buffers = json.buffers || [{ byteLength: 0 }];
  json.buffers[0].byteLength = cursor;

  const bin = Buffer.concat(chunks);
  const jsonText = Buffer.from(JSON.stringify(json));
  const jsonPad = pad(jsonText.length);
  const total = 12 + 8 + jsonText.length + jsonPad + 8 + bin.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(GLB_MAGIC, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonText.length + jsonPad, 12);
  out.writeUInt32LE(JSON_TYPE, 16);
  jsonText.copy(out, 20);
  out.fill(0x20, 20 + jsonText.length, 20 + jsonText.length + jsonPad);
  const binOff = 20 + jsonText.length + jsonPad;
  out.writeUInt32LE(bin.length, binOff);
  out.writeUInt32LE(BIN_TYPE, binOff + 4);
  bin.copy(out, binOff + 8);

  // Preservation assertions.
  if (!out.subarray(binOff + 8, binOff + 8 + decoded.bin.length).equals(decoded.bin)) {
    throw new Error('bakeGlb: original BIN prefix changed');
  }
  return out;
}
