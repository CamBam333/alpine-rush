# STOMP asset guide

All shipped models are original procedural assets. They contain 3D positions, indexed triangle faces, vertex normals and neutral PBR materials. The first playtest uses no imported art packs, textures or fonts.

| Files in `public/assets/models/` | Purpose |
| --- | --- |
| `head.glb`, `torso.glb`, `pelvis.glb` | Separate trunk, pelvis and head |
| `upper-arm.glb`, `forearm.glb`, `hand.glb` | Each model is instanced once per side |
| `thigh.glb`, `lower-leg.glb`, `ski-boot.glb` | Each model is instanced once per side |
| `left-ski.glb`, `right-ski.glb` | Separate volumetric skis with curved tips. The colors distinguish the two bodies. |
| `playground.glb` | Four rises and a runout on the shared terrain grid |

The source for these models is `scripts/generate-models.mjs`, using PlayCanvas geometry utilities. Run `npm run assets` in the Cloud checkout to regenerate them. The asset registry in `src/assets.ts` instantiates these models on visual pivots. The engine dependency is MIT-licensed. The `ammojs3` package includes the zlib notice for its Bullet WASM distribution.

## Coordinates, sizes and origins

Use meters, +Y up and +Z toward the ski tips. At the neutral start pose, +X is the skier's left. Export limbs with their long axis on Y, top toward +Y. Export skis flat along Z with curved tips at +Z. Each part's origin is the corresponding physics body's local center of mass. The playground origin and axes match `src/terrain.ts`.

`src/rig.ts` lists each collision envelope's width, height and depth, plus the mass and the separate attachment locations in meters. For example, the waist attaches at `[0, .115, 0]` on the pelvis and `[0, -.23, 0]` on the torso. Hip offsets are mirrored at ±.165 m. The knee and shin sockets are .22 m from each long-bone center. Boots and skis connect at the two local offsets on the binding row. The reference angles and angular limits are in degrees. The generated ski profile is roughly 1.97 m long and .16 m across.

## Replace a model

1. Export an uncompressed GLB with the same origin, orientation and scale at 1 m per unit. GLB is easiest to keep self-contained. PlayCanvas also accepts glTF through the container loader.
2. Replace the file or change the matching `file` in `src/assets.ts`. A model with a different artist origin can use that entry's optional `offset` in meters, `rotation` in degrees or `scale` multiplier. These corrections affect render geometry only.
3. For a custom slope, update `src/terrain.ts` and regenerate the playground so its visuals and Bullet heightfield stay aligned. For new third-party art, record the exact source, author, license and changes here.
