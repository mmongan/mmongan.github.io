# Trumpet Tracking

A webcam body- and instrument-tracking web application: [MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/guide) reads your arms and face from the camera, the app finds a real trumpet in the image by its shape, and a [Babylon.js](https://www.babylonjs.com/) scene renders it all live.

**Arms, not hands.** There is deliberately no full hand tracking — a playing grip wrapped around an instrument is exactly what hand tracking loses. Instead each arm is tracked as three points: **elbow, wrist, and palm** (the palm estimated from the hand's edge when visible, or projected a short way past the wrist along the forearm when the instrument hides it). Arms render as glowing joints with elbow–wrist–palm bones, left in cyan, right in gold. A briefly obscured arm doesn't vanish: it coasts on its last motion as a ghost, palm kept bright, until tracking returns.

Your face is tracked too, and shown in the scene: lavender dots mark your eyes, nose, ears, and mouth with a light face outline, and a coral sphere marks the detected mouth — the point the trumpet anchors to.

The trumpet is the star — a real one, held to your lips. The app *finds the actual instrument in the image* by its shape — the metal circle of the bell connected to the pipe running back to your mouth, in lacquered brass or silver plate alike — and renders a horn fitted to it, wearing the finish it saw: the mouthpiece sits exactly on your detected mouth, the bell takes the detected circle's size, and the three valve pistons land at a real trumpet's proportions along the mouth-to-bell line, valve 1 on the mouthpiece side. The arm tracking feeds back into the detection: a trumpet is held in the left hand, so when your left palm is tracked, the shape model confirms the lead pipe really runs **from your mouth, through your palm, out to the bell** — followed one way the pipe reaches the bell's circle (or the ellipse of a bell seen at an angle), the other way your mouth — and the status line adds "held in the left hand". A palm that isn't on the pipe just means "not held"; the horn itself keeps tracking. The palm can even carry detection alone: lower the horn from your lips, or lose face tracking, and a palm-anchored pipe search takes over — following the metal both ways from your left hand to find the bell at one end and the mouthpiece at the other — so the horn stays tracked in your hand, not just at your mouth. When everything lines up — your mouth, your right palm on the valves, and the bell all detected along one line — a bright green playing line draws from mouth through palm to bell rim, confirming the alignment at a glance; it disappears the moment the palm strays off the pipe. The rendered horn aligns *only* to the detected instrument: no trumpet in view, no horn drawn. It follows the real one in any orientation — bell left, bell right (the status line reports the finish and which way the bell faces), tilted, even pointing straight up — with the valves always riding the pipe and their travel perpendicular to it. All face and image analysis happens on-device, like the rest of the tracking.

**Privacy:** tracking runs entirely in your browser. The camera starts only when you press **Start camera**; video frames, pose and face detections, and instrument analysis never leave your device, and stopping releases the camera.

## Development

```sh
npm install
npm run sync-assets   # copies the MediaPipe wasm runtime and downloads the pose + face models (once)
npm run dev           # Vite dev server
```

Validation:

```sh
npx tsc --noEmit      # strict type check
npm run check         # standalone checks (no webcam needed)
npm run build         # production build to dist/
```

## License

AGPL-3.0-or-later. See `LICENSE`.
