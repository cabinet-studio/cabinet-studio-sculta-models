"""Render textured tool previews in Blender (import only, never export).

Usage (from catalogue root):
  blender --background --factory-startup --python-exit-code 1 \\
    --python scripts/preview.py -- <final.glb> <output-prefix> [--neutral-only]

Writes <prefix>-front.png, <prefix>-iso.png (512px), <prefix>-quad.png (1024px
[front,right;top,iso]) and a temporary <prefix>-neutral.png reference iso.
"""
import math
import os
import sys

import bpy
from mathutils import Vector

SIZE = 512
SAMPLES = 24
SEED = 7


def parse_args():
    argv = sys.argv
    if '--' not in argv:
        raise SystemExit('usage: preview.py <final.glb> <output-prefix> [--neutral-only]')
    i = argv.index('--') + 1
    rest = argv[i:]
    neutral_only = '--neutral-only' in rest
    rest = [a for a in rest if a != '--neutral-only']
    if len(rest) != 2:
        raise SystemExit('usage: preview.py <final.glb> <output-prefix> [--neutral-only]')
    return rest[0], rest[1], neutral_only


def clean_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)


def world_bounds():
    pts = []
    for o in bpy.context.scene.objects:
        if o.type != 'MESH':
            continue
        for c in o.bound_box:
            pts.append(o.matrix_world @ Vector(c))
    if not pts:
        raise SystemExit('preview: no meshes after glTF import')
    lo = [min(p[i] for p in pts) for i in range(3)]
    hi = [max(p[i] for p in pts) for i in range(3)]
    center = [(lo[i] + hi[i]) / 2 for i in range(3)]
    extent = [hi[i] - lo[i] for i in range(3)]
    return center, max(extent)


def setup_world_and_lights(center, maxdim):
    world = bpy.context.scene.world
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    bg.inputs['Color'].default_value = (0.82, 0.82, 0.85, 1.0)
    bg.inputs['Strength'].default_value = 0.7
    d = maxdim
    defs = [((1.0, 1.0, 1.0, 1.0), (-d, -d, 2 * d), 120.0, 3.0),
            ((1.0, 1.0, 1.0, 1.0), (2 * d, d, d), 50.0, 3.0),
            ((1.0, 1.0, 1.0, 1.0), (0, 2 * d, 2 * d), 70.0, 1.0)]
    for color, off, power, size in defs:
        data = bpy.data.lights.new('area', 'AREA')
        data.color = color[:3]
        data.energy = power * max(d, 0.01) ** 2 * 8.0
        data.size = max(size * d / 10.0, 0.02)
        obj = bpy.data.objects.new('area', data)
        bpy.context.scene.collection.objects.link(obj)
        obj.location = (center[0] + off[0], center[1] + off[1], center[2] + off[2])
        vec = Vector(center) - obj.location
        obj.rotation_mode = 'QUATERNION'
        obj.rotation_quaternion = vec.to_track_quat('-Z', 'Y')


def make_camera(name, center, direction, ortho_scale):
    data = bpy.data.cameras.new(name)
    data.type = 'ORTHO'
    data.ortho_scale = ortho_scale
    data.clip_start = 0.001
    data.clip_end = 100000.0
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    dv = Vector(direction).normalized()
    dist = ortho_scale * 10.0 + 10.0 * max(ortho_scale, 0.05)
    obj.location = (center[0] + dv[0] * dist, center[1] + dv[1] * dist, center[2] + dv[2] * dist)
    obj.rotation_mode = 'QUATERNION'
    up = 'Z' if abs(dv[1]) > 0.9 else 'Y'
    obj.rotation_quaternion = (-dv).to_track_quat('-Z', up)
    return obj


def setup_render():
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = SAMPLES
    scene.cycles.seed = SEED
    scene.cycles.use_denoising = False
    scene.render.resolution_x = SIZE
    scene.render.resolution_y = SIZE
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'


def render_to(camera, path):
    bpy.context.scene.camera = camera
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        raise SystemExit(f'preview: empty render {path}')


def composite_quad(front, right, tip, iso, out_path):
    imgs = [bpy.data.images.load(p) for p in (front, right, tip, iso)]
    for im in imgs:
        if list(im.size) != [SIZE, SIZE]:
            raise SystemExit(f'preview: bad tile size {im.size}')
    quad = bpy.data.images.new('quad', 2 * SIZE, 2 * SIZE)
    tgt = [0.0] * (2 * SIZE * 2 * SIZE * 4)
    for qi, im in enumerate(imgs):
        src = [0.0] * (SIZE * SIZE * 4)
        im.pixels.foreach_get(src)
        ox = (qi % 2) * SIZE
        oy = (1 - qi // 2) * SIZE  # row 0 (front,right) on top
        for y in range(SIZE):
            for x in range(SIZE):
                s = (y * SIZE + x) * 4
                d = ((oy + y) * 2 * SIZE + ox + x) * 4
                tgt[d:d + 4] = src[s:s + 4]
    quad.pixels.foreach_set(tgt)
    quad.file_format = 'PNG'
    quad.filepath_raw = out_path
    quad.save()
    if not os.path.exists(out_path) or os.path.getsize(out_path) == 0:
        raise SystemExit('preview: empty quad composite')
def main():
    glb_path, prefix, neutral_only = parse_args()
    clean_scene()
    setup_render()
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(glb_path))
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    if not meshes:
        raise SystemExit('preview: glTF import produced no meshes')
    bound = set()
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type == 'TEX_IMAGE' and node.image is not None:
                bound.add(node.image)
    if not bound:
        raise SystemExit('preview: no texture images bound to materials')
    for im in bound:
        if im.size[0] == 0 or len(im.pixels) == 0:
            raise SystemExit(f'preview: image without pixels: {im.name}')
    center, maxdim = world_bounds()
    scale = maxdim * 1.12
    front = make_camera('front', center, (0, -1, 0), scale)
    right = make_camera('right', center, (1, 0, 0), scale)
    tip = make_camera('tip', center, (0, 0, -1), scale)
    iso = make_camera('iso', center, (1, -1, 0.8), scale)
    setup_world_and_lights(center, maxdim)
    if neutral_only:
        render_to(iso, f'{prefix}-neutral.png')
        return
    tmpdir = os.path.dirname(os.path.abspath(prefix)) or '.'
    right_tmp = os.path.join(tmpdir, '.right-tmp.png')
    tip_tmp = os.path.join(tmpdir, '.tip-tmp.png')
    render_to(front, f'{prefix}-front.png')
    render_to(iso, f'{prefix}-iso.png')
    render_to(right, right_tmp)
    render_to(tip, tip_tmp)
    composite_quad(f'{prefix}-front.png', right_tmp, tip_tmp, f'{prefix}-iso.png', f'{prefix}-quad.png')
    for p in (right_tmp, tip_tmp):
        try:
            os.remove(p)
        except OSError:
            pass


main()
