# Cabinet CNC — Parametric Holder Assets

Illustrative visual assets for common CNC-router ATC collet-chuck holders.
Dimensions are modelled from published maker data (Techniks CNC Router
Catalog 2022, Klein 2026 toolholder catalog, Haas/MariTool manufacturer
STEP profiles, DamenCNC 3066 ISO20 drawing, Bright-Tools DIN 69893 HSK-F
table, ISO 15488 ER collet data); profile stations synthesised between
published variants are presets, not manufacturer specifications, and not
authorization for machining. The textured GLB is a visual mesh; feeds,
radius compensation, collision tolerances, toolpath generation, material
removal and machine safety must never use it. Envelope sections in
metadata are from the gauge plane (z=0, +Z toward the nose) for holder
definitions; measure a real holder before trusting them.

## Catalogue (8)

| id          | Interface | Gauge   | Nut Ø × thread | Collet clamp   |
| ----------- | --------- | ------- | -------------- | -------------- |
| iso20-er16  | ISO20     | 49.8 mm | Ø32 × M22x1.5  | ER16 0.5–10 mm |
| iso20-er20  | ISO20     | 49.8 mm | Ø35 × M25x1.5  | ER20 0.5–13 mm |
| iso30-er16  | ISO30     | 50 mm   | Ø32 × M22x1.5  | ER16 0.5–10 mm |
| iso30-er20  | ISO30     | 50 mm   | Ø35 × M25x1.5  | ER20 0.5–13 mm |
| iso30-er25  | ISO30     | 50 mm   | Ø42 × M32x1.5  | ER25 1–16 mm   |
| iso30-er32  | ISO30     | 60 mm   | Ø50 × M40x1.5  | ER32 2–20 mm   |
| iso30-er40  | ISO30     | 60 mm   | Ø63 × M50x1.5  | ER40 2–26 mm   |
| hsk63f-er32 | HSK63F    | 70 mm   | Ø50 × M40x1.5  | ER32 2–20 mm   |

ISO tapers are 7:24 with the gauge plane at the taper big-end face
(ISO30: gauge Ø31.75, 48 mm taper; ISO20: gauge Ø22.225, 35 mm taper and
49.8 mm gauge length per DamenCNC 3066 proportions — the Techniks 52 mm
headline uses a different datum). HSK63F is a 1:10 hollow taper
(Ø38.009 at the face × 25 mm, gripper groove Ø53 × 5 mm, Bright-Tools
DIN 69893 HSK-F). Each asset is a five-part assembly scene (`holder_body`,
`clamping_nut`, `collet`, `tool_shank`, `pull_stud` where fitted): the
collet sits on an 8° seat with extraction groove and slots, recessed
1.5 mm below the nut face; the tool is a representative plain shank stub
(ER16 Ø6 / ER20 Ø8 / ER25 Ø12 / ER32 Ø12 / ER40 Ø20, stickout 30 mm —
no cutting geometry); pull studs are profiled parts (head/neck/shoulder/
projection in each definition). The metadata envelope remains
holder-only (body + nut) cylinder bands from z=0 to the gauge length.
Blueprints are SolidCraft A3 redraws (per-id `.svg` files in
`exports/blueprints/`), with dimension schedules distinguishing the
installed collet bore from the family clamp range. Scope deliberately
excludes BT/CAT metal-milling holders, ISO25, long ER11 chucks and
shrink-fit holders.

## Regenerate

Requires Bun >= 1.4.0 (root `bun install --frozen-lockfile` installs the pinned sculta-3d@0.4.6 engine) and Blender on PATH or via `BLENDER_BIN` (previews render through the shared `shared/preview.ts` + `shared/preview.py`). `--check --all` needs only the engine.

```sh
bun scripts/build.ts --id iso30-er32
bun scripts/build.ts --all
bun scripts/build.ts --check --all
bun test tests/holders.test.ts
```

Sibling to `cabinet-cnc-tool-assets`: both catalogues share the root
`shared/` pipeline (pinned sculta-3d@0.4.6 engine loader, GLB texture
bake, Blender preview script, staged publish); definitions, templates,
blueprints and validation are holder-specific.
