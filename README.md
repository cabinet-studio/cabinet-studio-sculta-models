# Sculta workspace

Work folder for [sculta](https://github.com/wrong-nebula/sculta), a headless 3D modeling engine. Uses the published `sculta-3d` engine pinned in the root `package.json` — no clone or native build.

## Prerequisites

- Bun >= 1.4.0. Run `bun install --frozen-lockfile` at the repo root once: it installs the pinned `sculta-3d@0.4.6` engine the build scripts load (exact pin; they otherwise fall back to a warm `npx` cache).
- Blender (on PATH, or `BLENDER_BIN`) — only for rebuilding assets, which renders preview PNGs. `--check` and the test suites do not need it, except the custom-definition CLI round-trip test in `geometry.test.ts`.

## Build a model

```sh
mkdir -p exports
npx -y sculta-3d eval --strict \
  --out exports/flange.glb \
  --render exports/flange.png \
  --draw exports/flange.svg \
  scripts/flange.sculta
```

Add `--unit mm` to declare millimetres (the script below is written in metres). Outputs: `.glb` mesh, `.png` four-view preview, `.svg` dimensioned blueprint.

## Catalogues

- `cabinet-cnc-tool-assets/` — 19 cutting-tool presets (`.sculta` source, GLB/STEP, blueprint, previews, manifest).
- `cabinet-cnc-holder-assets/` — 8 ATC collet-chuck holders (ISO20/ISO30 ER16–ER40, HSK63F ER32) modelled from published maker dimensions; see its README to regenerate.

## Reference

- `npx -y sculta-3d spec` — compact Sculta-Pipe language reference
- `npx -y sculta-3d eval --strict --critique --out model.glb script.sculta` — adds a craftsmanship check
- `npx -y sculta-3d inspect model.glb` — not available in the WASM CLI; native build only

To use the MCP server in an agent client, add this to its MCP config (no config was edited for you):

```json
{
  "mcpServers": {
    "sculta": {
      "command": "npx",
      "args": ["-y", "-p", "sculta-3d", "sculta-mcp"]
    }
  }
}
```
