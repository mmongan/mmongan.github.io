# Claude Code Guidance

## Application

This repository is a webcam hand-tracking web application: MediaPipe Hand Landmarker (Tasks Vision) reads hands from the user's camera, and a Babylon.js scene renders the experience. TypeScript + Vite, deployed to GitHub Pages from this repository (mmongan.github.io).

- Tracking is **webcam-based and fully on-device**: video frames and landmarks are processed in the browser and never sent anywhere. The camera starts only from an explicit user action, permission denial gets a clear in-page explanation (not a dead screen), and stopping tracking releases the `MediaStream` tracks.
- Target: desktop and mobile browsers. No headset is required; WebXR is out of scope unless explicitly added later.

## Source Layout

- `src/main.ts` is the single application entrypoint referenced by `src/index.html` and `package.json`.
- `src/scene/engine.ts` owns the shared Babylon engine and scene singleton. Reuse it; never create a second engine or scene for a feature.
- `src/tracking/` owns the camera and recognition pipeline: `getUserMedia` lifecycle, the `HandLandmarker` instance, per-frame detection, landmark smoothing, and gesture recognition. Nothing outside `src/tracking/` touches MediaPipe types directly — it consumes the module's own `HandPose` types.
- `src/hands/` owns the 3D visualization of tracked hands (landmark meshes, bones, effects) built from `HandPose`, not raw MediaPipe results.
- `src/ui/` owns shared DOM references, camera/permission status, and on-page controls.

Keep modules within their feature boundaries. Use descriptive filenames; no `index.ts` barrels. Create a new folder only for a cohesive boundary of multiple related modules.

## Hand Tracking Pipeline

- Use `@mediapipe/tasks-vision` `HandLandmarker` with `runningMode: "VIDEO"`, `numHands: 2`, GPU delegate with CPU fallback. Bundle the `.task` model and the WASM assets with the app (served from `src/assets/`) so the deployed app works without third-party CDNs at runtime.
- Drive detection with `video.requestVideoFrameCallback` (fall back to `requestAnimationFrame`), passing a monotonic timestamp; never call `detectForVideo` twice with the same timestamp.
- Document and keep one coordinate convention: MediaPipe image landmarks are normalized `[0,1]` with y **down** and are **not mirrored**; the selfie view mirrors the video element, so convert once, in `src/tracking/`, into scene-space `HandPose` coordinates (y up, mirrored to match what the user sees). Everything downstream uses scene space.
- Smoothing (EMA or one-euro) lives in `src/tracking/` as pure per-frame functions keyed on timestamps — no wall-clock state — so a paused tab does not launch hands across the screen on resume.
- Gesture recognition (pinch, fist, point, etc.) derives from `HandPose` with explicit thresholds and hysteresis (enter/exit thresholds differ), and exposes events, not per-frame booleans, to the app.
- Per-frame work runs through a guarded frame-stage helper so one failing stage logs once and cannot kill the render loop.

## Development And Validation

- `npm install`, then `npm run sync-assets` once (copies the MediaPipe wasm runtime out of `node_modules` and downloads `hand_landmarker.task` into the gitignored `src/public/mediapipe/`), `npm run dev` (Vite), `npx tsc --noEmit` (strict), `npm run check`, `npm run build`.
- Standalone checks live in `scripts/check-*.mjs`: plain Node scripts (Babylon `NullEngine` where a scene is needed, stubbed tracking input, no network, no real camera) that assert module behavior directly. Add or update the matching check when changing a module it covers; when unsure which apply, search `scripts/` for the module name.
- Fake hand input for tests: checks and demos feed synthetic `HandPose` frames through the same interface the tracker produces — never require a webcam to validate logic.
- Report only validation commands actually run.

## Change And Deployment Practices

- Inspect nearby callers and preserve public APIs when refactoring; keep changes focused.
- New project-owned source, scripts, styles, HTML, and Markdown files carry the copyright and `SPDX-License-Identifier: AGPL-3.0-or-later` header. Third-party assets keep their own notices.
- Root `index.html` and `assets/` are generated deploy output; edit `src/` instead.
- Do not commit or push unless explicitly requested.
- `npm run deploy` (once created) publishes the build: it copies generated output into the repository root, commits, and pushes to `origin main`. Do not run it unless the user explicitly asks to deploy.
