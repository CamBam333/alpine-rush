# STOMP development

- Develop and validate in the Cloud checkout. Use the existing worktree unless the user requests another.
- Build original gameplay, courses, interfaces and models. Preserve the existing GitHub repository and deployment settings.
- Render in-world objects with real GPU-rendered 3D geometry. Keep DOM and CSS for the interface and diagnostics.
- Keep PlayCanvas, TypeScript, Vite and Bullet WebAssembly. Use one fixed-step physics world with interpolated rendering. Drive gameplay through constraints, forces, torques and impulses. Set poses directly only on spawn and reset.
- Keep torso and ski control channels independent. Use separate dynamic bodies for limbs, boots and skis. Preserve genuine airborne motion and keep balance assistance tunable.
- Separate assets from physics. Use the shared terrain samples and document each imported asset and its license in ASSETS.md.
- Run Playwright and the production build. Check simultaneous opposite inputs, physical contacts, takeoff, reset, asset loading and rendered screenshots.
