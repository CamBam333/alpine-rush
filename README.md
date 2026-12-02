# STOMP

STOMP is an original freestyle skiing physics playtest. The compact playground has four jumps, rolling snow, a wide practice slope and four reset points.

## Play

Open the deployed website or a provided browser build, then select **Drop in**. The game runs in a WebGL 2 and WebAssembly browser.

| Action | Keyboard | Standard gamepad |
| --- | --- | --- |
| Steer skis | A / D | Left stick horizontal |
| Extend / compress legs | W / S | Left stick vertical |
| Lean torso | Up / Down | Right stick vertical |
| Twist torso | Left / Right | Right stick horizontal |
| Grounded pop | Space | A / Cross |
| Reset at selected point | R | Y / Triangle |
| Toggle slow motion | T | |
| Tune and inspect physics | F | X / Square |
| Cycle chase and side camera | C | |
| Pause / resume | Escape | B / Circle |

Try **D + Left Arrow** or **A + Right Arrow** to oppose ski yaw and torso twist. Drag on the scene to orbit. Use the reset-point selector to practice nearer a jump. The debug panel includes joint strength, damping, glide, edge grip, balance and time controls.

## Physics model

The 120 Hz Bullet world owns 17 dynamic bodies and 16 limited constraints. The pelvis, torso, head, limbs, boots and skis have separate masses and inertia. Joint motors apply equal and opposite torques. Damped leg actuators share support between the boots and pelvis. The ski drive works between the pelvis and each ski, and the waist drive uses a separate torso target. The skis apply contact-dependent longitudinal and lateral forces with greater grip on edge. A grounded pop impulse represents pushing off the snow. Gravity and internal motors govern flight, with no predefined trick or landing motions.

Balance assistance combines a ground-only pitch and roll limit, a stabilizing torque and stance forces between the boots and pelvis. An unassisted rider can fall. Arm control uses passive motor targets, and body-to-body collisions within the rig are disabled during this playtest. Box-shaped limb colliders, rigid skis and the grounded pop are deliberate approximations. Pose interpolation and camera control live in `src/main.ts`. Model selection and pivots are separate from the physics. See [ASSETS.md](ASSETS.md).

## Cloud development

```sh
npm ci
npm run assets
npm run dev -- --host 0.0.0.0 --port 3000 --strictPort
npm test
npm run build
```

The committed models are ready to use. Regenerate them when geometry or terrain changes. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium` to use the Cloud image's Chromium. `ALPINE_TEST_URL` optionally targets an existing development or production server. Playwright also runs the Bullet solver directly against its WASM binary.

Run `node scripts/package-playtest.mjs STOMP.html` after building to package a standalone browser playtest.

The project retains the existing GitHub remote and Vite deployment shape. Netlify should build with `npm run build` and publish `dist`. No Netlify project settings are stored in this checkout.
