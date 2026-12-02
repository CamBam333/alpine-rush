# STOMP

STOMP is an original freestyle skiing physics playtest. The compact playground has four jumps, rolling snow, a wide practice slope and four reset points.

## Play

Open the deployed website or a provided browser build, then select **Drop in**. The game runs in a WebGL 2 and WebAssembly browser.

| Action | Keyboard | Standard gamepad |
| --- | --- | --- |
| Steer skis | A / D | Left stick horizontal |
| Shift ski pressure forward / back | W / S | Left stick vertical |
| Lean torso | Up / Down | Right stick vertical |
| Twist torso | Left / Right | Right stick horizontal |
| Compress on hold, pop on release | Space | A / Cross |
| Reset at selected point | R | Y / Triangle |
| Toggle slow motion | T | |
| Tune and inspect physics | F | X / Square |
| Cycle chase and side camera | C | |
| Pause / resume | Escape | B / Circle |

Try **D + Left Arrow** to steer the skis right while twisting the torso left, or **W + D** to steer while shifting pressure forward. Drag the scene to orbit the camera. Use the reset-point selector to practice near a jump.

Hold **Space** on snow to crouch. Release it to extend against the snow. A deeper physical crouch gives the leg muscles more push. Timing the release at a jump lip lets you carry speed into the air. Arrow keys and WASD still work in flight.

Press **F** for the input monitor and tuning panel. Lower body, upper body, jump, air and landing settings are saved in this browser. **Reset tuning to defaults** restores the playtest settings. The normal **R** reset clears the physical rig and held inputs while keeping your tuning.

## Physics model

The 120 Hz Bullet world owns 17 dynamic bodies and 16 articulated joints. STOMP V3 keeps the same terrain, camera and GLBs. It uses separate hip, knee and ankle motor strengths, a damped neutral stance, and softer steering at speed. The ski hulls collide with snow and each other. The remaining limb colliders interact with terrain, with internal body collisions filtered to protect the connected rig.

Grip follows the ski's heading and local velocity at the contact patch. Sideways resistance depends on load, edge angle and slip. Steering changes ski orientation through bounded torques, leaving Bullet to resolve the curved path. Shoulder and elbow motors spread and lead the physical arms as torso input builds. The arm meshes follow their rigid bodies.

The jump controller moves through neutral, compressing, compressed, extending, airborne and landing recovery. The release curve drives equal and opposite forces through the pelvis and supported boots. The ground collision supplies takeoff. Airborne control uses the same joint motors and can tuck the legs with Space.

Air stability defaults to 25%. It damps excessive relative spin between torso and pelvis with equal and opposite torques and backs off along axes being actively controlled. Set air stability to 0% to remove this correction. Landing assistance adds a small bend and extra leg damping on physical contact. Ground balance is separate from air stability and landing recovery. Falls are still possible. Ski flex and full limb self-collision remain approximations for later work. See [ASSETS.md](ASSETS.md) for the existing model system.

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
