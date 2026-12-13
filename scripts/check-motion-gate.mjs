// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the motion-energy gate — the second narrow pixel
// measurement, which never searches the frame: it only answers whether the
// image is HOLDING STILL in a window around a lost arm's hand (the window
// on the arm's own forearm ruler, the mean |luma change| against the
// previous downscaled read at or under STILL_MAX_LUMA). No usable answer
// reads as MOVING: a first frame, a stale previous frame, a dimensionless
// video, and a degenerate forearm all gate nothing, and one read serves a
// whole video frame. Synthetic frames through a stubbed canvas — no
// webcam, no DOM.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({ Uint8ClampedArray });
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/tracking/motionGate.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// A stub document whose canvas renders whatever the "video" paints at the
// downscaled size the gate asks for.
let frame = null;
const fakeContext = {
  drawImage: (video, _x, _y, w, h) => {
    frame = video.paint(w, h);
  },
  getImageData: (_x, _y, w, h) => ({ data: frame, width: w, height: h }),
};
const fakeCanvas = { width: 0, height: 0, getContext: () => fakeContext };
context.docValue = { createElement: () => fakeCanvas };
vm.runInContext('globalThis.gate = new MotionGate(docValue)', context);
const still = (video, pose, timestampMs) => {
  context.videoValue = video;
  context.poseValue = pose;
  return vm.runInContext(
    `gate.still(videoValue, poseValue, ${timestampMs})`, context);
};
const reset = () => vm.runInContext('gate.reset()', context);

// A 640×480 video (aspect 4/3: the 96-wide downscale is 96×72) painting a
// uniform background, with an optional square blob centred at a downscaled
// pixel.
const video = (background, blob = null) => ({
  videoWidth: 640,
  videoHeight: 480,
  paint: (w, h) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const inBlob = blob !== null &&
          Math.abs(x - blob.x) <= blob.r && Math.abs(y - blob.y) <= blob.r;
        const luma = inBlob ? blob.luma : background;
        const i = (y * w + x) * 4;
        data[i] = luma;
        data[i + 1] = luma;
        data[i + 2] = luma;
        data[i + 3] = 255;
      }
    }
    return data;
  },
});
const flat = video(40);

// The lost arm: its palm at scene (0, 0) lands at downscaled pixel
// (48, 36); the forearm (0.2 scene units, 0.2667 aspect-corrected) spans
// a ±14-pixel window around it (0.75 forearms at 72 pixels per scene
// unit): x 34..62, y 22..50.
const pose = {
  side: 'left',
  shoulder: { x: 0.2, y: 0.1, z: 0 },
  elbow: { x: 0.2, y: 0.1, z: 0 },
  wrist: { x: 0, y: 0.1, z: 0 },
  palm: { x: 0, y: 0, z: 0 },
  timestampMs: 0,
};

assert.equal(still(flat, pose, 0), false,
  'A first frame has no comparison: moving');
assert.equal(still(flat, pose, 33), true,
  'A still window across consecutive frames reads still');
assert.equal(still(video(40, { x: 48, y: 36, r: 5, luma: 255 }), pose, 66),
  false, 'A limb moving through the window reads motion');
assert.equal(still(flat, pose, 99), false,
  'The limb leaving the window is motion too');
assert.equal(still(flat, pose, 132), true,
  'The scene settling reads still again');
assert.equal(still(video(40, { x: 85, y: 10, r: 4, luma: 255 }), pose, 165),
  true, 'Motion outside the window never breaks the stillness');
// One read serves a whole video frame: a same-timestamp ask reuses it,
// whatever the video would paint now.
assert.equal(still(video(200), pose, 165), true,
  'A same-timestamp ask reuses the frame already read');
assert.equal(still(flat, pose, 165 + 1000), false,
  'A previous frame gone stale is no comparison: moving');
assert.equal(still(flat, pose, 165 + 1033), true,
  'Consecutive frames again: still');
// The window clamps into the frame at the edge and still answers.
const cornerPose = { ...pose, palm: { x: 0.49, y: 0.49, z: 0 } };
assert.equal(still(flat, cornerPose, 165 + 1066), true,
  'A window clamped at the frame edge still answers');
// No usable geometry gates nothing.
const degenerate = { ...pose, elbow: pose.wrist };
assert.equal(still(flat, degenerate, 165 + 1099), false,
  'A degenerate forearm has no window: moving');
assert.equal(still({ videoWidth: 0, videoHeight: 0, paint: () => null },
  pose, 165 + 1132), false, 'A dimensionless video gates nothing');
// reset() forgets the held frames (camera stop/start).
reset();
assert.equal(still(flat, pose, 165 + 1165), false,
  'reset() forgets the frames: the next read has no comparison');
assert.equal(still(flat, pose, 165 + 1198), true,
  'And the gate settles again on the frame after');
assert.ok(get('STILL_MAX_LUMA') > 0 && get('MOTION_WINDOW_FOREARMS') > 0 &&
  get('MOTION_STALE_MS') > 0, 'The gate publishes its tuning constants');

console.log('Motion-gate checks passed: a still window across consecutive ' +
  'downscaled reads gates the coast clock frozen, a limb moving through ' +
  '(or leaving) the window reads motion, motion outside the window never ' +
  'breaks the stillness, one read serves a whole video frame, and every ' +
  'unusable case — a first frame, a stale previous frame, a clamped-away ' +
  'window, a degenerate forearm, a dimensionless video, a reset gate — ' +
  'reads as moving, never still.');
