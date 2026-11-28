# Hand Tracking

A webcam hand-tracking web application: [MediaPipe Hand Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker) reads up to two hands from your camera and a [Babylon.js](https://www.babylonjs.com/) scene renders them live — 21 glowing joints and a skeleton per hand, left in cyan, right in gold, with a pinch gesture brightening the pinching hand.

**Privacy:** tracking runs entirely in your browser. The camera starts only when you press **Start camera**, video frames and landmarks never leave your device, and stopping releases the camera.

## Development

```sh
npm install
npm run sync-assets   # copies the MediaPipe wasm runtime and downloads the hand model (once)
npm run dev           # Vite dev server
```

Validation:

```sh
npx tsc --noEmit      # strict type check
npm run check         # standalone hand-pose checks (no webcam needed)
npm run build         # production build to dist/
```

## License

AGPL-3.0-or-later. See `LICENSE`.
