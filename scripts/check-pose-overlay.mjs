// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the video overlay: a box drawn on a canvas sized to
// the video's pixels around every tracked body point (arm joints and face
// keypoints, scene points mapped back through toScenePoint), reaching above
// a tracked face by the ear-span head-top allowance, padded and
// clamped to the frame, plus one gold box at the VALVE BLOCK exactly where
// the press tracker samples the video (filled while pressed), plus — only
// while capture recording is on — a dashed gold box at the CAPTURE CROP,
// identical to the captureRect the saved images use, cleared with
// nothing tracked, and untouched while the video has no dimensions. Stub
// canvas recording its 2D calls — no DOM, no webcam, no Babylon.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/tracking/valveButtonTracker.ts',
  '../src/ui/valveCapture.ts', // captureRect for the capture-crop box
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
  fillStyle: '',
  clearRect: (...args) => calls.push(['clearRect', '', ...args]),
  strokeRect: (...args) => calls.push(['strokeRect', context2d.strokeStyle, ...args]),
  fillRect: (...args) => calls.push(['fillRect', context2d.fillStyle, ...args]),
  setLineDash: dash => calls.push(['setLineDash', JSON.stringify(dash)]),
};
const canvas = { width: 300, height: 150, getContext: () => context2d };
const video = { videoWidth: 0, videoHeight: 0 };
context.canvas = canvas;
context.video = video;
vm.runInContext('globalThis.overlay = new PoseOverlay(canvas, video)', context);
const update = (
  arms, face = null, region = null, pressed = false, stations = null,
  recording = false,
) => {
  context.armsValue = arms;
  context.faceValue = face;
  context.regionValue = region;
  context.pressedValue = pressed;
  context.stationsValue = stations;
  context.recordingValue = recording;
  vm.runInContext(
    'overlay.update(armsValue, faceValue, regionValue, pressedValue, ' +
    'stationsValue, recordingValue)',
    context);
};
const CYAN = '79, 217, 224';
const GOLD = '217, 164, 65';
const boxes = (kind, color) =>
  calls.filter(call => call[0] === kind && String(call[1]).includes(color));

const arm = {
  side: 'left',
  shoulder: { x: 0.15, y: 0.25, z: 0 }, // video (0.35, 0.25) → (224, 90)
  elbow: { x: 0.1, y: 0.2, z: 0 },      // video (0.4, 0.3) → (256, 108)
  wrist: { x: 0, y: 0.1, z: 0 },        // video (0.5, 0.4) → (320, 144)
  palm: { x: -0.05, y: 0, z: 0 },       // video (0.55, 0.5) → (352, 180)
  thumb: { x: -0.04, y: 0.02, z: 0 },   // inside the box
  index: { x: -0.03, y: 0.01, z: 0 },   // inside the box
  pinky: { x: -0.02, y: 0.03, z: 0 },   // inside the box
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
let drawn = boxes('strokeRect', CYAN);
assert.equal(drawn.length, 1, 'One body box is drawn');
const [, , left, top, boxWidth, boxHeight] = drawn[0];
const pad = 360 * 0.03;
assert.ok(Math.abs(left - (192 - pad)) < 1e-9 && Math.abs(top - (72 - pad)) < 1e-9,
  'The box starts at the outermost tracked point, padded');
assert.ok(Math.abs(boxWidth - (352 - 192 + 2 * pad)) < 1e-9 &&
  Math.abs(boxHeight - (180 - 72 + 2 * pad)) < 1e-9,
  'The box spans every arm joint and face keypoint');
assert.equal(boxes('strokeRect', GOLD).length, 0, 'No valve regions, no gold boxes');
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

// The VALVE BLOCK POSITION: ONE gold box over the whole block of valves,
// exactly the video region the press tracker samples — its along-the-horn
// reach from the region, its height from the tracker, both ear-span sizes
// scaled by the frame height — filled while the block reads pressed.
const HEIGHT_SPANS = vm.runInContext('REGION_HEIGHT_SPANS', context);
const blockRegion = {
  center: { x: 0.1, y: 0.1, z: 0 }, // video (0.4, 0.4)
  press: { x: 0, y: -1 },
  span: 0.2,
  alongSpans: 1.1,
};
calls.length = 0;
update([arm], face, blockRegion, true);
const goldBoxes = boxes('strokeRect', GOLD);
assert.equal(goldBoxes.length, 1, 'The valve block draws one gold box');
const spanPixels = 0.2 * 360;
const valveWidth = spanPixels * 1.1;
const valveHeight = spanPixels * HEIGHT_SPANS;
assert.ok(Math.abs(goldBoxes[0][2] - (0.4 * 640 - valveWidth / 2)) < 1e-9 &&
  Math.abs(goldBoxes[0][3] - (0.4 * 360 - valveHeight / 2)) < 1e-9 &&
  Math.abs(goldBoxes[0][4] - valveWidth) < 1e-9 &&
  Math.abs(goldBoxes[0][5] - valveHeight) < 1e-9,
  'The gold box is the sampled block: centred on the caps row, ear-span sized');
assert.equal(boxes('fillRect', GOLD).length, 1,
  'A pressed block fills its box');
calls.length = 0;
update([arm], face, blockRegion, false);
assert.equal(boxes('fillRect', GOLD).length, 0,
  'A released block leaves its box unfilled');

// The CAPTURE CROP: while capture recording is on, one dashed gold box
// drawn exactly where the capture tool crops its images — the SAME
// captureRegion + captureHand + captureRect the saved PNGs use, so the
// preview box is the saved image. The test arm is the LEFT side (tracked,
// so the region counts), and no valve hand contributes here: the expected
// crop is the region's own (the hand expansion and the stale-region gate
// are covered by the capture check).
const expectedCrop = vm.runInContext(
  'captureRect(regionValue, null, 640, 360)', context);
assert.ok(expectedCrop, 'The capture crop exists for the test region');
calls.length = 0;
update([arm], face, blockRegion, false, null, true);
const captureBoxes = calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes('0.7'));
assert.equal(captureBoxes.length, 1, 'Recording draws one capture-crop box');
assert.ok(
  Math.abs(captureBoxes[0][2] - expectedCrop.left) < 1e-9 &&
  Math.abs(captureBoxes[0][3] - expectedCrop.top) < 1e-9 &&
  Math.abs(captureBoxes[0][4] - expectedCrop.width) < 1e-9 &&
  Math.abs(captureBoxes[0][5] - expectedCrop.height) < 1e-9,
  'The capture box IS the saved crop: identical captureRect geometry');
assert.ok(calls.some(call => call[0] === 'setLineDash' && call[1] !== '[]'),
  'The capture box draws dashed');
calls.length = 0;
update([arm], face, blockRegion, false, null, false);
assert.equal(calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes('0.7')).length, 0,
  'Not recording draws no capture box');
calls.length = 0;
update([{ ...arm, coasted: true }], face, blockRegion, false, null, true);
assert.equal(calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes('0.7')).length, 0,
  'A coasted left arm is a stale grip: its region anchors no capture box');

// The PIPE STATIONS: a fainter gold box per station, exactly the video
// region the pipe detector samples across the tube (ear-span sizes scaled
// by the frame height).
const station = {
  center: { x: 0.1, y: 0, z: 0 }, // video (0.4, 0.5)
  across: { x: 0, y: 1 },
  span: 0.2,
  fraction: 0.3,
  acrossSpans: 1.0,
  alongSpans: 0.18,
  maxWidthSpans: 0.35,
};
calls.length = 0;
update([arm], face, null, false, [station]);
const stationBoxes = calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes(GOLD) &&
  String(call[1]).includes('0.45'));
assert.equal(stationBoxes.length, 1, 'Each pipe station draws its fainter gold box');
const stationSpan = 0.2 * 360;
assert.ok(
  Math.abs(stationBoxes[0][2] - (0.4 * 640 - stationSpan * 0.18 / 2)) < 1e-9 &&
  Math.abs(stationBoxes[0][3] - (0.5 * 360 - stationSpan * 1.0 / 2)) < 1e-9 &&
  Math.abs(stationBoxes[0][4] - stationSpan * 0.18) < 1e-9 &&
  Math.abs(stationBoxes[0][5] - stationSpan * 1.0) < 1e-9,
  'The station box is the sampled cross-tube region, centred on the station');

// Nothing tracked: the canvas is cleared and no box is drawn.
calls.length = 0;
update([], null);
assert.ok(calls.some(call => call[0] === 'clearRect'), 'Nothing tracked clears the overlay');
assert.equal(boxes('strokeRect', CYAN).length, 0, 'Nothing tracked draws no body box');
assert.equal(boxes('strokeRect', GOLD).length, 0, 'No regions draw no valve boxes');

console.log('Pose overlay checks passed: the detection-area box drawn on the video around ' +
  'all tracked arm joints and face keypoints, reaching above the face for the top of the ' +
  'head, padded, clamped to the frame, one gold box at ' +
  'the sampled valve block (filled while pressed), fainter gold boxes at the ' +
  'sampled pipe stations, a dashed gold box at the capture crop only while recording ' +
  '(identical to the saved captureRect), cleared when nothing is ' +
  'tracked, and idle without video dimensions.');
