// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the video overlay: a box drawn on a canvas sized to
// the video's pixels around every tracked body point (arm joints and face
// keypoints, scene points mapped back through toScenePoint), reaching above
// a tracked face by the ear-span head-top allowance, padded and
// clamped to the frame, plus one gold box at the VALVE BLOCK exactly where
// the press tracker samples the video (filled while pressed), plus the
// detected horn drawn as a CONE from the mouth to the bell (axis line and
// two edges closing on the measured bell, or on the nominal bell width)
// with the BELL SEARCH PATCH outlined at the trumpet's fixed length
// and the detected bell's ring, plus the DETECTED TUBES (the fit's
// parallel bundle as fainter gold segments at their measured offsets,
// turning with the fit, absent while unseen), plus — only
// while capture recording is on — a dashed gold box at the CAPTURE CROP,
// identical to the captureRect the saved images use. Cleared with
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
  '../src/tracking/hornLineTracker.ts', // bell patch sizes for the overlay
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
  beginPath: () => calls.push(['beginPath', '']),
  moveTo: (...args) => calls.push(['moveTo', context2d.strokeStyle, ...args]),
  lineTo: (...args) => calls.push(['lineTo', context2d.strokeStyle, ...args]),
  stroke: () => calls.push(['stroke', context2d.strokeStyle]),
  ellipse: (...args) => calls.push(['ellipse', context2d.strokeStyle, ...args]),
  save: () => calls.push(['save', '']),
  restore: () => calls.push(['restore', '']),
  translate: (...args) => calls.push(['translate', '', ...args]),
  rotate: (...args) => calls.push(['rotate', '', ...args]),
};
const canvas = { width: 300, height: 150, getContext: () => context2d };
const video = { videoWidth: 0, videoHeight: 0 };
context.canvas = canvas;
context.video = video;
vm.runInContext('globalThis.overlay = new PoseOverlay(canvas, video)', context);
const update = (
  arms, face = null, region = null, pressed = false,
  hornProbe = null, hornFit = null, recording = false,
) => {
  context.armsValue = arms;
  context.faceValue = face;
  context.regionValue = region;
  context.pressedValue = pressed;
  context.hornProbeValue = hornProbe;
  context.hornFitValue = hornFit;
  context.recordingValue = recording;
  vm.runInContext(
    'overlay.update(armsValue, faceValue, regionValue, pressedValue, ' +
    'hornProbeValue, hornFitValue, recordingValue)',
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
// EXACTLY the video region the press tracker samples — the box IS the
// tracker's own valveBlockRect, rounding, edge clamping, and too-small
// rejection included — filled while the block reads pressed.
const blockRegion = {
  center: { x: 0.1, y: 0.1, z: 0 }, // video (0.4, 0.4)
  press: { x: 0, y: -1 },
  span: 0.2,
  alongSpans: 1.1,
};
const sampledRect = region => {
  context.rectRegion = region;
  return vm.runInContext('valveBlockRect(rectRegion, 640, 360)', context);
};
calls.length = 0;
update([arm], face, blockRegion, true);
const goldBoxes = boxes('strokeRect', GOLD);
assert.equal(goldBoxes.length, 1, 'The valve block draws one gold box');
const expectedRect = sampledRect(blockRegion);
assert.ok(goldBoxes[0][2] === expectedRect.left &&
  goldBoxes[0][3] === expectedRect.top &&
  goldBoxes[0][4] === expectedRect.width &&
  goldBoxes[0][5] === expectedRect.height,
  'The gold box IS the sampled rect — the same valveBlockRect the tracker reads');
assert.equal(boxes('fillRect', GOLD).length, 1,
  'A pressed block fills its box');
calls.length = 0;
update([arm], face, blockRegion, false);
assert.equal(boxes('fillRect', GOLD).length, 0,
  'A released block leaves its box unfilled');
// Near the frame edge the sampled rect SHIFTS fully inside (the tracker
// reads a full-size region there) — the drawn box shifts with it.
const edgeRegion = {
  ...blockRegion,
  center: { x: 0.5 - 10 / 640, y: 0.1, z: 0 }, // video center x = 10
};
calls.length = 0;
update([arm], face, edgeRegion, false);
const edgeBox = boxes('strokeRect', GOLD)[0];
const edgeRect = sampledRect(edgeRegion);
assert.equal(edgeRect.left, 0, 'The sampled rect shift-clamps to the frame edge');
assert.ok(edgeBox[2] === edgeRect.left && edgeBox[4] === edgeRect.width,
  'The drawn box follows the shift-clamped sample, full size preserved');
// A region too small to sample draws NO box: the tracker reads nothing
// there, and a confident box over an unsampled spot would mislead.
calls.length = 0;
update([arm], face, { ...blockRegion, span: 0.02 }, true);
assert.equal(boxes('strokeRect', GOLD).length, 0,
  'A region the tracker rejects as too small draws no box');
assert.equal(boxes('fillRect', GOLD).length, 0,
  'No sampled region, no pressed fill either');

// The DETECTED INSTRUMENT: a gold CONE from the MOUTH to the BELL — the
// axis line drawn as far as the detector saw it (the probe's geometric aim
// rotated by the fit's tracked angle), plus two cone edges from the mouth
// apex to the bell rim's ends: the far end at the nominal bell width while
// no bell was measured.
const hornProbe = {
  mouth: { x: 0.2, y: 0.3, z: 0 },  // video (0.3, 0.2) → (192, 72)
  aim: { x: -1, y: 0 },             // pixel aim (640, 0): image-right
  span: 0.2,
  lengthSpans: 4.4,
};
const CONE_SPANS = vm.runInContext('HORN_CONE_WIDTH_SPANS', context);
calls.length = 0;
update([arm], face, null, false, hornProbe,
  { seen: true, angleOffset: 0, lengthSpans: 2 });
const hornEnds = calls.filter(call =>
  call[0] === 'lineTo' && String(call[1]).includes('0.8'));
assert.equal(hornEnds.length, 3,
  'A seen horn draws the axis line and the two cone edges');
const hornStarts = calls.filter(call =>
  call[0] === 'moveTo' && String(call[1]).includes('0.8'));
assert.equal(hornStarts.length, 3, 'The axis and both cone edges leave the mouth');
for (const start of hornStarts) {
  assert.ok(Math.abs(start[2] - 192) < 1e-9 && Math.abs(start[3] - 72) < 1e-9,
    'Every instrument line starts at the mouth — the cone apex is the lips');
}
const reachEnd = [192 + 2 * 0.2 * 360, 72];
assert.ok(hornEnds.some(end =>
  Math.abs(end[2] - reachEnd[0]) < 1e-9 && Math.abs(end[3] - reachEnd[1]) < 1e-9),
  'The axis reaches the detected length along the aim — mouth to bell');
const coneHalf = (CONE_SPANS / 2) * 72;
assert.ok(
  hornEnds.some(end => Math.abs(end[2] - reachEnd[0]) < 1e-9 &&
    Math.abs(end[3] - (72 + coneHalf)) < 1e-9) &&
  hornEnds.some(end => Math.abs(end[2] - reachEnd[0]) < 1e-9 &&
    Math.abs(end[3] - (72 - coneHalf)) < 1e-9),
  'With no measured bell the cone closes at the far end, nominal bell width');
calls.length = 0;
update([arm], face, null, false, hornProbe,
  { seen: true, angleOffset: Math.PI / 2, lengthSpans: 2 });
const swung = calls.find(call =>
  call[0] === 'lineTo' && String(call[1]).includes('0.8'));
assert.ok(Math.abs(swung[2] - 192) < 1e-6 &&
  Math.abs(swung[3] - (72 + 2 * 0.2 * 360)) < 1e-6,
  "The fit's angle rotates the drawn line onto the detected instrument");
calls.length = 0;
update([arm], face, null, false, hornProbe,
  { seen: false, angleOffset: 0, lengthSpans: 2 });
assert.equal(calls.filter(call =>
  (call[0] === 'stroke' || call[0] === 'strokeRect') &&
  String(call[1]).includes('0.8')).length, 0,
  'An unseen horn line draws nothing — no line, no bell patch');

// THE BELL SEARCH PATCH: one gold outlined box at the trumpet's FIXED
// length along the detected line — exactly the end patch the detector
// hunts for the bell's ellipse in (the slices straddle the fixed length,
// the bell's one possible place, not the detected reach) — the
// across-slices' reach along the line by the bell profile's reach across
// it, oriented along the detected line, turning with the fit's angle.
const BELL_SLICES = vm.runInContext('LINE_BELL_SLICES', context);
const BELL_SLICE_SPANS = vm.runInContext('LINE_BELL_SLICE_SPANS', context);
const BELL_ACROSS_SPANS = vm.runInContext('LINE_BELL_ACROSS_SPANS', context);
calls.length = 0;
update([arm], face, null, false, hornProbe,
  { seen: true, angleOffset: 0, lengthSpans: 2 });
const patchBoxes = calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes('0.8'));
assert.equal(patchBoxes.length, 1,
  'A seen horn line outlines one bell search patch');
const alongHalf = ((BELL_SLICES - 1) / 2) * BELL_SLICE_SPANS * 72;
const acrossHalf = (BELL_ACROSS_SPANS / 2) * 72;
assert.ok(Math.abs(patchBoxes[0][2] + alongHalf) < 1e-9 &&
  Math.abs(patchBoxes[0][3] + acrossHalf) < 1e-9 &&
  Math.abs(patchBoxes[0][4] - 2 * alongHalf) < 1e-9 &&
  Math.abs(patchBoxes[0][5] - 2 * acrossHalf) < 1e-9,
  'The patch box covers the bell slices along the line and the bell profile across it');
const patchMove = calls.find(call => call[0] === 'translate');
assert.ok(Math.abs(patchMove[2] - (192 + 4.4 * 72)) < 1e-9 &&
  Math.abs(patchMove[3] - 72) < 1e-9,
  "The patch sits at the trumpet's fixed length along the line — where " +
  'the bell slices sample — not at the detected reach');
assert.ok(Math.abs(calls.find(call => call[0] === 'rotate')[2]) < 1e-9,
  'An unrotated fit leaves the patch along the aim');
assert.ok(calls.some(call => call[0] === 'save') &&
  calls.some(call => call[0] === 'restore'),
  'The patch transform is saved and restored');
calls.length = 0;
update([arm], face, null, false, hornProbe,
  { seen: true, angleOffset: Math.PI / 2, lengthSpans: 2 });
assert.ok(Math.abs(calls.find(call => call[0] === 'rotate')[2] - Math.PI / 2) < 1e-6,
  "The patch turns with the fit's angle onto the detected line");

// THE DETECTED BELL: a gold ellipse ring at the measured bell — centered
// on the band's center across the line AT THE MEASURED bellAlongSpans
// (deliberately different from the fit's lengthSpans here, so an overlay
// regressing to the axis end fails), its radius half the measured width,
// squashed along the line — drawn only while the bell was seen.
const SQUASH = vm.runInContext('HORN_BELL_SQUASH', context);
calls.length = 0;
update([arm], face, null, false, hornProbe, {
  seen: true, angleOffset: 0, lengthSpans: 2,
  bellSeen: true, bellAlongSpans: 2.4, bellOffsetSpans: 0.5, bellWidthSpans: 0.6,
});
const bells = calls.filter(call =>
  call[0] === 'ellipse' && String(call[1]).includes('0.8'));
assert.equal(bells.length, 1, 'A seen bell draws one ellipse ring');
assert.ok(Math.abs(bells[0][2] - (192 + 2.4 * 72)) < 1e-9 &&
  Math.abs(bells[0][3] - (72 + 0.5 * 72)) < 1e-9 &&
  Math.abs(bells[0][4] - 0.3 * 72 * SQUASH) < 1e-9 &&
  Math.abs(bells[0][5] - 0.3 * 72) < 1e-9,
  'The ring sits at the MEASURED bell distance, not the axis end, ' +
  'with the measured radius');
// ...and the cone converges on the MEASURED bell: its edges end on the
// measured rim (center offset across the line, half the measured width),
// not at the axis end.
const measuredEnds = calls.filter(call =>
  call[0] === 'lineTo' && String(call[1]).includes('0.8'));
assert.ok(
  measuredEnds.some(end => Math.abs(end[2] - (192 + 2.4 * 72)) < 1e-9 &&
    Math.abs(end[3] - (72 + 0.5 * 72 + 0.3 * 72)) < 1e-9) &&
  measuredEnds.some(end => Math.abs(end[2] - (192 + 2.4 * 72)) < 1e-9 &&
    Math.abs(end[3] - (72 + 0.5 * 72 - 0.3 * 72)) < 1e-9),
  'With a measured bell the cone closes on the measured rim');
// The ring TURNS with the fit: at a 90° fit the bell sits along the
// rotated line and the ellipse's rotation argument follows.
calls.length = 0;
update([arm], face, null, false, hornProbe, {
  seen: true, angleOffset: Math.PI / 2, lengthSpans: 2,
  bellSeen: true, bellAlongSpans: 2.4, bellOffsetSpans: 0.5, bellWidthSpans: 0.6,
});
const turnedBell = calls.find(call => call[0] === 'ellipse');
assert.ok(Math.abs(turnedBell[2] - (192 - 0.5 * 72)) < 1e-6 &&
  Math.abs(turnedBell[3] - (72 + 2.4 * 72)) < 1e-6,
  'The measured bell rides the rotated line');
assert.ok(Math.abs(turnedBell[6] - Math.PI / 2) < 1e-6,
  "The ellipse turns with the fit's angle");
calls.length = 0;
update([arm], face, null, false, hornProbe,
  { seen: true, angleOffset: 0, lengthSpans: 2 });
assert.equal(calls.filter(call => call[0] === 'ellipse').length, 0,
  'No seen bell, no ring');

// THE DETECTED TUBES: the fit's measured parallel bundle — each tube a
// fainter gold segment from its start to its end along the line, at its
// measured offsets across it (+offset maps to (−dirY, dirX), the bell
// rim's own convention). A fit without tubes, or an unseen line, draws no
// tube segments. The fit carries a measured bell too, so the patch and
// ring drawn AFTER the tubes pin the style/width restore.
calls.length = 0;
update([arm], face, null, false, hornProbe, {
  seen: true, angleOffset: 0, lengthSpans: 2,
  bellSeen: true, bellAlongSpans: 2.4, bellOffsetSpans: 0.5, bellWidthSpans: 0.6,
  tubes: [
    { startSpans: 0.9, startOffsetSpans: 0, endSpans: 2, endOffsetSpans: 0 },
    { startSpans: 1.35, startOffsetSpans: 0.4,
      endSpans: 1.8, endOffsetSpans: 0.45 },
  ],
});
const tubeMoves = calls.filter(call =>
  call[0] === 'moveTo' && String(call[1]).includes('0.65'));
const tubeEnds = calls.filter(call =>
  call[0] === 'lineTo' && String(call[1]).includes('0.65'));
assert.equal(tubeMoves.length, 2, 'Two tubes draw two fainter gold segments');
assert.equal(tubeEnds.length, 2, 'Each tube segment has one far end');
assert.ok(tubeMoves.some(move =>
  Math.abs(move[2] - (192 + 0.9 * 72)) < 1e-9 &&
  Math.abs(move[3] - 72) < 1e-9) &&
  tubeEnds.some(end =>
    Math.abs(end[2] - (192 + 2 * 72)) < 1e-9 && Math.abs(end[3] - 72) < 1e-9),
  'The leadpipe tube runs on the axis from its start to its end');
assert.ok(tubeMoves.some(move =>
  Math.abs(move[2] - (192 + 1.35 * 72)) < 1e-9 &&
  Math.abs(move[3] - (72 + 0.4 * 72)) < 1e-9) &&
  tubeEnds.some(end =>
    Math.abs(end[2] - (192 + 1.8 * 72)) < 1e-9 &&
    Math.abs(end[3] - (72 + 0.45 * 72)) < 1e-9),
  'A companion tube draws at its own measured offsets across the line');
// The RESTORE after the tubes is load-bearing: the bell search patch and
// the measured bell's ring draw after the tube segments and must carry the
// full-strength horn style and the full stroke width, not the tubes'.
assert.equal(calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes('0.8')).length, 1,
  'The bell search patch keeps the horn style after the tubes drew');
assert.equal(calls.filter(call =>
  call[0] === 'ellipse' && String(call[1]).includes('0.8')).length, 1,
  'The measured bell ring keeps the horn style after the tubes drew');
const STROKE_FRACTION = vm.runInContext('STROKE_FRACTION', context);
assert.ok(Math.abs(context2d.lineWidth - Math.max(2, 640 * STROKE_FRACTION)) < 1e-9,
  'The full stroke width is restored after the fainter tube segments');
calls.length = 0;
update([arm], face, null, false, hornProbe, {
  seen: true, angleOffset: Math.PI / 2, lengthSpans: 2,
  tubes: [{ startSpans: 1, startOffsetSpans: 0.4,
    endSpans: 2, endOffsetSpans: 0.4 }],
});
const turnedTube = calls.find(call =>
  call[0] === 'moveTo' && String(call[1]).includes('0.65'));
assert.ok(turnedTube && Math.abs(turnedTube[2] - (192 - 0.4 * 72)) < 1e-6 &&
  Math.abs(turnedTube[3] - (72 + 72)) < 1e-6,
  "The tube segments turn with the fit's angle");
calls.length = 0;
update([arm], face, null, false, hornProbe,
  { seen: true, angleOffset: 0, lengthSpans: 2 });
assert.equal(calls.filter(call => String(call[1]).includes('0.65')).length, 0,
  'A fit without tubes draws no tube segments');
calls.length = 0;
update([arm], face, null, false, hornProbe, {
  seen: false, angleOffset: 0, lengthSpans: 2,
  tubes: [{ startSpans: 1, startOffsetSpans: 0,
    endSpans: 2, endOffsetSpans: 0 }],
});
assert.equal(calls.filter(call => String(call[1]).includes('0.65')).length, 0,
  'An unseen line draws no tube segments either');

// The CAPTURE CROP: while capture recording is on, one dashed gold box
// drawn exactly where the capture tool crops its images — the SAME
// captureRect the saved PNGs use, on BOTH of its paths: the palm fallback
// (here: the box ABOVE the in-view LEFT test palm, the ruler from the
// face's ears) and the detected horn line's valve-caps window (which wins
// while a line is seen), so the preview box is the saved image.
const seenArm = { ...arm, wristSeen: true };
context.captureArms = [seenArm];
context.captureFace = fullFace;
const expectedCrop = vm.runInContext(
  'captureRect(captureArms, captureFace, null, null, 640, 360)', context);
assert.ok(expectedCrop, 'The capture crop exists for the test arm and face');
calls.length = 0;
update([seenArm], fullFace, blockRegion, false, null, null, true);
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
// With a SEEN horn line the crop moves to the line's valve-caps window —
// the overlay must hand the probe and fit through to captureRect, or the
// preview box and the saved image would silently diverge.
const captureFit = { seen: true, angleOffset: 0.2, lengthSpans: 2 };
context.captureProbe = hornProbe;
context.captureFit = captureFit;
const expectedLineCrop = vm.runInContext(
  'captureRect(captureArms, captureFace, captureProbe, captureFit, 640, 360)',
  context);
assert.ok(expectedLineCrop, 'The horn-line crop exists for the test probe');
assert.notEqual(JSON.stringify(expectedLineCrop), JSON.stringify(expectedCrop),
  'The line window differs from the palm fallback, so the paths are told apart');
calls.length = 0;
update([seenArm], fullFace, blockRegion, false, hornProbe, captureFit, true);
const lineBoxes = calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes('0.7'));
assert.equal(lineBoxes.length, 1, 'Recording with a seen line draws one crop box');
assert.ok(
  Math.abs(lineBoxes[0][2] - expectedLineCrop.left) < 1e-9 &&
  Math.abs(lineBoxes[0][3] - expectedLineCrop.top) < 1e-9 &&
  Math.abs(lineBoxes[0][4] - expectedLineCrop.width) < 1e-9 &&
  Math.abs(lineBoxes[0][5] - expectedLineCrop.height) < 1e-9,
  "The preview box rides the detected line's window exactly like the saved crop");
calls.length = 0;
update([seenArm], fullFace, blockRegion, false, null, null, false);
assert.equal(calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes('0.7')).length, 0,
  'Not recording draws no capture box');
calls.length = 0;
update([{ ...seenArm, wristSeen: false }], fullFace, blockRegion,
  false, null, null, true);
assert.equal(calls.filter(call =>
  call[0] === 'strokeRect' && String(call[1]).includes('0.7')).length, 0,
  'A left wrist riding the forearm memory is not in view: no capture box');

// Nothing tracked: the canvas is cleared and no box is drawn.
calls.length = 0;
update([], null);
assert.ok(calls.some(call => call[0] === 'clearRect'), 'Nothing tracked clears the overlay');
assert.equal(boxes('strokeRect', CYAN).length, 0, 'Nothing tracked draws no body box');
assert.equal(boxes('strokeRect', GOLD).length, 0, 'No regions draw no valve boxes');

console.log('Pose overlay checks passed: the detection-area box drawn on the video around ' +
  'all tracked arm joints and face keypoints, reaching above the face for the top of the ' +
  'head, padded, clamped to the frame, one gold box at ' +
  'the sampled valve block (filled while pressed), the detected instrument drawn as ' +
  'a CONE from the mouth (axis along the horn line rotated by the fit, detected ' +
  'length, two edges closing on the measured bell or the nominal bell width, hidden ' +
  'while unseen) with the BELL SEARCH PATCH outlined at the trumpet\'s fixed length (the ' +
  'exact end patch ' +
  'the detector hunts the bell\'s ellipse in, turning with the fit) and the detected ' +
  'bell\'s ellipse ring (only while the bell is seen), the detected TUBES as fainter ' +
  'gold segments at their measured offsets across the line (turning with the fit, ' +
  'none without tubes or while unseen), a dashed gold box at the ' +
  'capture crop only while recording ' +
  '(identical to the saved captureRect), cleared when nothing is ' +
  'tracked, and idle without video dimensions.');
