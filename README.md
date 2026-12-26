# STOMP

STOMP is an original freestyle skiing physics playtest. The compact playground has four jumps in three sizes, a wide practice slope and four reset points. Choose **Butter runout** for near-flat practice.

## Play

Open the deployed website or a provided browser build, then select **Drop in**. The game runs in a WebGL 2 and WebAssembly browser.

| Action | Keyboard | Standard gamepad |
| --- | --- | --- |
| Steer skis | A / D | Left stick horizontal |
| Tip / tail butter on snow, leg pitch in flight | W / S | Left stick vertical |
| Lean torso | Up / Down | Right stick vertical |
| Twist torso | Left / Right | Right stick horizontal |
| Compress on hold, pop on release | Space | A / Cross |
| Reset at selected point | Hold R for 0.3 s | Y / Triangle |
| Toggle slow motion | T | |
| Tune and inspect physics | F | X / Square |
| Cycle chase and side camera | C | |
| Pause / resume | Escape | B / Circle |

Try **A + Right Arrow** to carve left while sweeping the torso and arms right. Alternate the arrows with WASD released to practise winding up while the skis track downhill. Hold **W** to load the ski tips or **S** to load the tails. The unloaded ends can rise when the snow and your balance allow it. W and S also change lower-body pitch in flight. Drag to orbit the camera.

Hold **Up** or **Down** to spread both hands near shoulder height. Hold **Right** for about half a second to twist the torso and point the right arm back along the skis. The left arm bends and reaches forward. **Left** mirrors the sweep. Add **W** or **S** on snow to raise one arm and lower the other. **W + Up + Right** gives a pronounced diagonal reach. The same movements work with the right stick and left-stick pressure.

Hold **Space** on snow to crouch and release to pop. To practise a spin on **Upper slope**, let the skier glide straight, then hold **Space + Right** for about 0.6 seconds. Switch to **Left** while holding Space. Release Space roughly 0.15 seconds later, then let go of Left just after takeoff. Mirror the arrows to spin the other way. Try **T** for slow motion while learning the timing. The slope, edge grip, lean and timing determine the rotation and landing.

Hold **R** for 300 ms to reset at the selected point. The countdown uses real time during slow motion and fires once per hold. A short tap cancels. The on-screen Reset button remains available. Press **F** for the input monitor and tuning panel. Open **Pose, contact and momentum** to compare requested and actual joint angles, measured tip, binding and tail loads, and total linear and angular momentum. Green 3D lines show actual headings and violet lines show motor targets. Settings are saved in this browser and **Reset tuning to defaults** restores the playtest values.

## Physics model

The 120 Hz Bullet world uses 17 dynamic bodies and 16 articulated joints. The original low-poly character, skis, camera, and course layout remain in use. Each ski groups Bullet contact points into tip, binding and tail regions. Each loaded region uses local slip, edge angle and contact load for traction. In a stable running stance, the snow also resists pivoting through a bounded friction torque. It fades as the skis unload or the player asks for a carve or butter. The hip motors gain yaw support under load, and the waist motor's yaw torque is limited more tightly on snow. Ski steering targets are relative to the pelvis.

W/S shift part of the leg force along the contact-supported skis with a reaction at the pelvis. During a crouch the legs brace against the skis, so an arm reversal can transfer angular momentum through the loaded edges. The pop pushes mainly along the snow normal and tapers as the legs straighten. Ground balance resists excess pitch during extension and eases off with deliberate lean or butter pressure.

Each arm retains 3.36 kg across the upper arm, forearm and hand. Shoulder and elbow motors share the effort of holding a reach. A damped spring measures wrist displacement and velocity relative to the rotating torso. The resulting force contributes torque at both joints. The motors smooth and limit the combined torque, then apply equal and opposite reactions through the rig. The hands can lag, rebound and change the skier's inertia during a wind-up or release.

In flight, the joints stay active even during an inversion. The legs resist excessive ski pitch, yaw and boot separation relative to the rotating pelvis. The pelvis receives the reaction forces and torques. You can change your shape and redistribute spin in the air. Total angular momentum comes from takeoff. The separate air stability setting defaults to 15% and damps excess relative motion. It backs off on commanded axes and turns off at 0%. Landing assistance damps rapid leg compression on ski contact. Both skis taking weight lets the rider brace sooner.

The simulation distinguishes forward, switch, and sideways travel using ski orientation and velocity. A backward landing can ride out in switch with slightly softer steering and less balance assistance. Repeated or heavy body contact can confirm a crash, with low ski support and divergent skis making sustained limb contact more significant. The muscles then relax into a ragdoll that stays down until reset. Rigid skis, simplified contact pressure, and filtered limb self-collisions remain approximations. See [ASSETS.md](ASSETS.md) for the model system.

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
