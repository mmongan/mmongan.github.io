// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the video overlay: a box drawn on a canvas sized to
// the video's pixels around every tracked body point (arm joints and face
// keypoints, scene points mapped back through toScenePoint), reaching above
// a tracked face by the ear-span head-top allowance, padded and clamped to
// the frame. Cleared with nothing tracked,
// and untouched while the video has no dimensions. Stub canvas recording
// its 2D calls — no DOM, no webcam, no Babylon.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/ui/poseOverlay.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}

const calls = [];
const context2d = {
  lineWidth: 0,
  strokeStyle: '',
  clearRect: (...args) => calls.push(['clearRect', '', ...args]),
  strokeRect: (...args) => calls.push(['strokeRect', context2d.strokeStyle, ...args]),
  beginPath: () => calls.push(['beginPath', '']),
  moveTo: (...args) => calls.push(['moveTo', '', ...args]),
  lineTo: (...args) => calls.push(['lineTo', '', ...args]),
  closePath: () => calls.push(['closePath', '']),
  stroke: () => calls.push(['stroke', context2d.strokeStyle]),
};
const canvas = { width: 300, height: 150, getContext: () => context2d };
const video = { videoWidth: 0, videoHeight: 0 };
context.canvas = canvas;
context.video = video;
vm.runInContext('globalThis.overlay = new PoseOverlay(canvas, video)', context);
const update = (arms, face = null) => {
  context.armsValue = arms;
  context.faceValue = face;
  vm.runInContext('overlay.update(armsValue, faceValue)', context);
};
const CYAN = '79, 217, 224';
const boxes = (kind, color) =>
  calls.filter(call => call[0] === kind && String(call[1]).includes(color));

const arm = {
  side: 'left',
  shoulder: { x: 0.15, y: 0.25, z: 0 }, // video (0.35, 0.25) → (224, 90)
  elbow: { x: 0.1, y: 0.2, z: 0 },      // video (0.4, 0.3) → (256, 108)
  wrist: { x: 0, y: 0.1, z: 0 },        // video (0.5, 0.4) → (320, 144)
  palm: { x: -0.05, y: 0, z: 0 },       // video (0.55, 0.5) → (352, 180)
  timestampMs: 0,
};
const face = {
  keypoints: [{ x: 0.2, y: 0.3, z: 0 }], // video (0.3, 0.2) → (192, 72)
  mouth: { x: 0.2, y: 0.3, z: 0 },
  timestampMs: 0,
};

// A video without dimensions is left alone: no resize, no drawing.
update([arm], face);
assert.equal(calls.length, 0, 'No video dimensions, no drawing at all');
assert.equal(canvas.width, 300, 'The canvas is not resized without video dimensions');

// With video dimensions, the canvas takes the video's pixel size and the
// box bounds every tracked point, padded by 3% of the height.
video.videoWidth = 640;
video.videoHeight = 360;
update([arm], face);
assert.equal(canvas.width, 640, 'The canvas matches the video width');
assert.equal(canvas.height, 360, 'The canvas matches the video height');
const drawn = boxes('strokeRect', CYAN);
assert.equal(drawn.length, 1, 'One body box is drawn');
const [, , left, top, boxWidth, boxHeight] = drawn[0];
const pad = 360 * 0.03;
assert.ok(Math.abs(left - (192 - pad)) < 1e-9 && Math.abs(top - (72 - pad)) < 1e-9,
  'The box starts at the outermost tracked point, padded');
assert.ok(Math.abs(boxWidth - (352 - 192 + 2 * pad)) < 1e-9 &&
  Math.abs(boxHeight - (180 - 72 + 2 * pad)) < 1e-9,
  'The box spans every arm joint and face keypoint');
assert.ok(context2d.lineWidth >= 2, 'The stroke keeps its pixel floor');

// The box is clamped to the frame.
calls.length = 0;
update([{ ...arm, palm: { x: -0.52, y: -0.52, z: 0 } }]); // video (1.02, 1.02)
const clamped = boxes('strokeRect', CYAN)[0];
assert.ok(clamped[2] + clamped[4] <= 640 + 1e-9 && clamped[3] + clamped[5] <= 360 + 1e-9,
  'The box never leaves the frame');

// A face with ears extends the box ABOVE its topmost keypoint by the
// head-top allowance (ear spans), so the top of the head is inside the
// detection area even though no keypoint marks the crown.
const HEAD_SPANS = vm.runInContext('HEAD_TOP_EAR_SPANS', context);
const fullFace = {
  keypoints: [
    { x: 0.17, y: 0, z: 0 },     // eye,   video (0.33, 0.50) → y 180
    { x: 0.13, y: 0, z: 0 },     // eye,   video (0.37, 0.50)
    { x: 0.15, y: -0.03, z: 0 }, // nose,  video (0.35, 0.53)
    { x: 0.15, y: -0.06, z: 0 }, // mouth, video (0.35, 0.56) → y 201.6
    { x: 0.2, y: -0.02, z: 0 },  // right ear, video (0.30, 0.52)
    { x: 0.1, y: -0.02, z: 0 },  // left ear,  video (0.40, 0.52)
  ],
  mouth: { x: 0.15, y: -0.06, z: 0 },
  timestampMs: 0,
};
calls.length = 0;
update([], fullFace);
const headBox = boxes('strokeRect', CYAN)[0];
const earSpanPixels = 0.1 * 640; // the ears are 0.1 of the width apart, level
const headTop = 180 - earSpanPixels * HEAD_SPANS;
assert.ok(Math.abs(headBox[3] - (headTop - pad)) < 1e-9,
  'The box top reaches the head-top allowance above the topmost face keypoint');
assert.ok(Math.abs(headBox[3] + headBox[5] - (201.6 + pad)) < 1e-9,
  'The head-top allowance leaves the box bottom where the tracked points put it');

// Nothing tracked: the canvas is cleared and no box is drawn.
calls.length = 0;
update([], null);
assert.ok(calls.some(call => call[0] === 'clearRect'), 'Nothing tracked clears the overlay');
assert.equal(boxes('strokeRect', CYAN).length, 0, 'Nothing tracked draws no body box');

console.log('Pose overlay checks passed: the detection-area box drawn on the video around ' +
  'all tracked arm joints and face keypoints, reaching above the face for the top of the ' +
  'head, padded, clamped to the frame, ' +
  'cleared when nothing is tracked, and ' +
  'idle without video dimensions.');
