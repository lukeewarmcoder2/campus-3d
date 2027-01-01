# Project: IILM 3D Voxel Campus Tour

## Architecture & Hard Constraints
- Stack: Vite + React + TypeScript + Three.js (`@react-three/fiber`).
- Zero Blender / zero heavy `.glb` buildings: campus architecture is rendered as a Minecraft-style 16x16x32 voxel chunk grid (`Uint8Array`).
- Rendering: Face-culled indexed `BufferGeometry` per chunk (1 draw call per chunk), shared `MeshLambertMaterial({ vertexColors: true })`, circular `renderDistance` with distance fog, and strict `.dispose()` on chunk unload.
- Physics: O(1) AABB collision directly against the voxel grid (`getWorldBlock`). Do NOT install Rapier, Cannon, or Ammo.js.
- Mobile-first (Instagram in-app browser): Lock viewport to `100dvh`, `touch-action: none`, `user-select: none`, and keep total bundle under 5 MB.

## Code Standards
- Strict TypeScript (no `any`), functional React components.
- Keep voxel math and chunk meshing pure (zero DOM/React imports) in `src/voxel/` so it can move to a Web Worker cleanly.
- Never fetch Overpass API from the client; campus GeoJSON is pre-baked in `public/data/campus.geojson`.
- Always run `npm run build` to verify TypeScript and bundle size after major edits.