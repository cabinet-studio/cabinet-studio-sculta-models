# Cabinet Studio CNC — Parametric Tool Assets

Illustrative visual assets only. Dimensions are generic modelling presets, not
manufacturer specifications and not authorization for machining. The textured
GLB is a visual mesh; feeds, radius compensation, collision tolerances,
toolpath generation, material removal and machine safety must never use it.

## Regenerate

Requires Bun >= 1.4.0 (root `bun install --frozen-lockfile` installs the pinned sculta-3d@0.4.6 engine) and Blender on PATH or via `BLENDER_BIN` (preview PNGs are Blender renders). `--check --all` needs only the engine. SolidCraft sheets live in `exports/blueprints/` (input and published sheet in one place).

```sh
bun scripts/build.ts --id compression-spiral-9.5-z3
bun scripts/build.ts --all
bun scripts/build.ts --check --all
bun scripts/build.ts --definition /tmp/custom.json --output /tmp/custom-out
```

## Previews

Published PNGs are textured Blender renders: `front` looks from source −Y
with +Z up, `iso` from direction (1,−1,0.8), `quad` is the four-view
`[front,right;top,iso]` inspection sheet. The Sculta quad PNG is a
geometry-inspection intermediate, never shipped as final proof. For the saw,
`front` is edge-on by design; bore and teeth read in top/iso.
