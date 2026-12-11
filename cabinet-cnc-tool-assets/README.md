# Cabinet Studio CNC — Parametric Tool Assets

Illustrative visual assets only. Dimensions are generic modelling presets, not
manufacturer specifications and not authorization for machining. The textured
GLB is a visual mesh; feeds, radius compensation, collision tolerances,
toolpath generation, material removal and machine safety must never use it.

## Regenerate

```sh
node scripts/build.mjs --id compression-spiral-9.5-z3
node scripts/build.mjs --all
node scripts/build.mjs --check --all
node scripts/build.mjs --definition /tmp/custom.json --output /tmp/custom-out
```

## Previews

Published PNGs are textured Blender renders: `front` looks from source −Y
with +Z up, `iso` from direction (1,−1,0.8), `quad` is the four-view
`[front,right;top,iso]` inspection sheet. The Sculta quad PNG is a
geometry-inspection intermediate, never shipped as final proof. For the saw,
`front` is edge-on by design; bore and teeth read in top/iso.
