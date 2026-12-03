# Trumpet Tracking

A webcam body- and trumpet-tracking web application: [MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/guide) reads your arms, hands, and face from the camera, and a [Babylon.js](https://www.babylonjs.com/) scene renders the tracked body live — along with the trumpet you hold, drawn where it has to be.

**Arms and proper hands.** Each arm is tracked as **shoulder, elbow, wrist, and palm**, and when MediaPipe's hand tracker sees a hand, the scene draws your **whole hand** — all five fingers with their joints and the palm web, following real articulation. A playing grip wrapped around an instrument is exactly what a hand tracker loses, so when it does, a simple hand drawn from the body-pose estimates stands in, and hidden fingers ride the wrist on their last-seen offsets. A hand hidden behind the instrument stays steady: it rides the still-visible elbow with the last-seen forearm, moving with your arm instead of flickering. Every tracked point is also pinned against tracker jitter — tiny wobbles never move it, while real movement follows immediately — and a skeleton holds the whole pose together: your bone lengths are learned once and every frame is refit onto them, so jitter can never stretch or shrink your arms. **Both arms** are drawn as clean line work — shoulder–elbow–wrist–palm bones and the hand's skeleton, no joint spheres (left cyan, right amber). A briefly obscured arm doesn't vanish: it coasts on its last motion as a ghost, palm kept bright — and anything that loses tracking entirely (an arm, your face) simply holds its last seen position until tracking returns or the camera stops.

Your face is tracked too, and drawn as a stylized line portrait: a head outline through your ears that tilts with your head, circles for the eyes, a nose, and a coral smile at your detected mouth.

The trumpet you hold is tracked where it has to be: a trumpet's valve case sits in the left hand, so the scene draws a stylized gold line trumpet anchored there — the valve block in your left palm, the mouthpiece end aimed back at your lips, and a flaring bell ending in a rim ring, the whole horn a fixed 24 inches (your face's width is the real-world ruler, so it scales with you and never stretches). Its shape stays steady — only its position and aim follow you. When you're not holding it — hand lowered or out of view — the trumpet floats in front of you, ready to pick up. The valve caps also leave brief golden trails as they move, so a press lingers for a moment. The horn's position is never detected from pixels: it is where your body says it is.

**Valve presses are tracked too — from the image itself.** Your fingertips rest on the valve buttons, so the tracker watches a small patch of video at each button (it knows where they are from the drawn trumpet) and reads the patch's travel along the valve axis: press a valve and its button — and your fingertip with it — visibly moves down, and the drawn trumpet presses that valve's cap. Travel is measured against your face's width, so it works at any camera distance; lighting changes don't read as motion; hysteresis keeps a held valve from flickering; and a held press never re-teaches the tracker what "released" looks like, so releases stay crisp. A live readout next to the status line shows each valve's state and measured travel.

Touching your face once calibrates hand depth: the tracker learns the offset between its hand and face depth estimates so a hand at your face reads at your face's depth. The camera preview also shows a cyan box around everything the body tracking currently sees.

**Privacy:** tracking runs entirely in your browser. The camera starts only when you press **Start camera**; video frames and pose and face detections never leave your device, and stopping releases the camera.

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
