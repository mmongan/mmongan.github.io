// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the valve crop — the small live inset that captures
// the VALVE/FINGER STATES in a cropped image: a square of the camera frame
// HOLDING THE VALVES, located by the tracked landmarks alone. THE VALVE
// BLOCK IS RIGID TO THE MOUTHPIECE PRESSED ON THE LIPS, so the valves and
// the fingers on them sit at a FIXED DISTANCE FROM THE MOUTH no matter
// which way the horn points: the seat is placed VALVE_SEAT_EAR_SPANS from
// the delivered mouth along the FACING DIRECTION — nothing about it is
// learned, and it rides the mouth and the direction exactly. THE ARMS
// REFINE THE FACING DIRECTION: the witnesses — the valve candidates,
// fused by confidence (measured hand edges, the right down-weighted) — measure the pipe's
// image direction out of the mouth and the crop learns the ANGLE BIAS
// against the drawn line (snap then slow blend, clamped to a quarter
// turn, held through occlusion); without a line the witnessed direction
// orients the frame alone, and the direction is smoothed by its own slow
// blend. NO ARM IS EVER FOLLOWED: the hands can only TURN the frame about
// the mouth, never drag it along the pipe. THE FINGERS ARE CAPTURED AT
// ANY ANGLE: the square is CENTRED ON THE SEAT, so the window moves
// with the horn to keep all three valves in view and the WINDOW CENTRE
// IS THE SEAT — the lane anchor the valve reader and the offline clip
// analysis assume. Sized on the EAR RULER,
// clamped into the frame, MIRRORED like the preview, and cleared without
// a face, an ear ruler, or video dimensions.
// Stubbed canvas and video — no webcam, no DOM.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

// A fake 2d context recording its calls, a fake canvas with a class list,
// and a fake video with fixed dimensions (square: aspect 1).
const calls = [];
const context2d = {
  setTransform: (...args) => calls.push(['setTransform', ...args]),
  drawImage: (...args) => calls.push(['drawImage', ...args]),
  clearRect: (...args) => calls.push(['clearRect', ...args]),
  fillRect: (...args) => calls.push(['fillRect', ...args]),
  fillText: (...args) => calls.push(['fillText', ...args]),
  beginPath: () => calls.push(['beginPath']),
  moveTo: (...args) => calls.push(['moveTo', ...args]),
  lineTo: (...args) => calls.push(['lineTo', ...args]),
  arc: (...args) => calls.push(['arc', ...args]),
  fill: () => calls.push(['fill', context2d.fillStyle]),
  save: () => calls.push(['save']),
  restore: () => calls.push(['restore']),
  strokeRect: (...args) => calls.push(['strokeRect', ...args]),
  fillRect: (...args) => calls.push(['fillRect', ...args]),
  getImageData: (x, y, width, height) => ({
    data: new Uint8ClampedArray(width * height * 4).fill(180),
  }),
  stroke() { calls.push(['stroke', this.strokeStyle, this.lineWidth]); },
};
const classes = new Set();
const canvas = {
  width: 0,
  height: 0,
  classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
  getContext: kind => (kind === '2d' ? context2d : null),
};
const video = { videoWidth: 480, videoHeight: 480 };

const context = vm.createContext({ canvasValue: canvas, videoValue: video });
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/tracking/valveReader.ts',
  '../src/ui/valveCrop.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);
vm.runInContext('globalThis.crop = new ValveCrop(canvasValue, videoValue)',
  context);
const update = (
  face, arms = [], aspect = 1, aim = null, reader = null, pipe = null,
) => {
  context.faceValue = face;
  context.armsValue = arms;
  context.aimValue = aim;
  context.readerValue = reader;
  context.pipeValue = pipe;
  vm.runInContext(
    `crop.update(faceValue, armsValue, ${aspect}, aimValue, readerValue, pipeValue)`, context);
};
const clearCrop = () => vm.runInContext('crop.clear()', context);

assert.equal(canvas.width, get('VALVE_CROP_PIXELS'));
assert.equal(canvas.height, get('VALVE_CROP_PIXELS'));
assert.ok(!classes.has('live'), 'The inset starts hidden');
// A face with its mouth at scene (0, 0.3) and a 0.2-wide ear span (at
// aspect 1) — the same fixture shape the face-normal check uses. The
// nose is turned to full profile (0.035 = the nose protrusion on the
// 0.1 eye span), so the reach is not foreshortened. The
// mouth maps to (240, 96) in video pixels. The seat is 168 px away
// (1.75 ear spans); the window is 192 px wide (2.0 ear spans).
const face = (earHalfSpan = 0.1, noseX = 0.035) => {
  const keypoints = [];
  keypoints[get('FACE_RIGHT_EYE')] = { x: -0.05, y: 0.45, z: 0 };
  keypoints[get('FACE_LEFT_EYE')] = { x: 0.05, y: 0.45, z: 0 };
  keypoints[get('FACE_NOSE')] = { x: noseX, y: 0.38, z: 0 };
  keypoints[get('FACE_MOUTH')] = { x: 0, y: 0.3, z: 0 };
  keypoints[get('FACE_RIGHT_EAR')] = { x: -earHalfSpan, y: 0.4, z: 0 };
  keypoints[get('FACE_LEFT_EAR')] = { x: earHalfSpan, y: 0.4, z: 0 };
  return { keypoints, mouth: { x: 0, y: 0.3, z: 0 }, timestampMs: 0 };
};
// The hands' landmarks hang below the valves: the fused witness is raised
// screen-up by the grip raise (0.2 ear span in the fixture) before it
// steers. The common witness palm at scene (0.3, -0.1) therefore reads the
// mouth-relative (0.3, -0.4 + raise) — 51 degrees off a straight-down aim,
// so the learned bias clamps at its quarter-turn limit of 45 degrees.
const raise = get('VALVE_GRIP_RAISE_EAR_SPANS') * 0.2;
const unit = (x, y) => { const n = Math.hypot(x, y); return { x: x / n, y: y / n }; };
const witnessBias = Math.min(
  Math.atan2(-0.4 + raise, 0.3) - Math.atan2(-1, 0), Math.PI / 4);
const witnessed = { x: Math.sin(witnessBias), y: -Math.cos(witnessBias) };
const turned = {
  x: 0.28 * Math.cos(witnessBias) + 0.96 * Math.sin(witnessBias),
  y: 0.28 * Math.sin(witnessBias) - 0.96 * Math.cos(witnessBias),
};
const fused = unit(0.1, -0.3 + raise);
const seatLeft = dirX => 240 - 168 * dirX - 96;
const seatTop = dirY => 96 - 168 * dirY - 96 - 24;
// In the default fixture the observed grip coincides with the skeleton palm.
const arm = (palm, {
  side = 'left', handConfidence = 0.9, coasted = false, elbow = palm,
  wristSeen = true, valveGrip = { ...palm, weight: handConfidence },
} = {}) => {
  const pose = {
    side, shoulder: elbow, elbow, wrist: palm, palm,
    timestampMs: 0, handConfidence, wristSeen, valveGrip,
  };
  if (coasted) pose.coasted = true;
  return pose;
};
const near = (a, b) => Math.abs(a - b) < 1e-6;
const close = (a, b) => Math.abs(a - b) < 0.5;
const lastDraw = () => calls.filter(call => call[0] === 'drawImage').at(-1);
const drawCount = () => calls.filter(call => call[0] === 'drawImage').length;

// The facing direction most live tests pass: straight face-down, so the
// fixed reach hangs straight below the mouth and expectations read
// directly. A witness straight below the mouth reads a zero bias.
const aimDown = { x: 0, y: 0, dirX: 0, dirY: -1 };

// No face: nothing locates a crop.
update(null, [], 1, aimDown);
assert.ok(!classes.has('live') && drawCount() === 0,
  'No face: the inset stays hidden and nothing is drawn');

// NO FACING DIRECTION, NO FRAME: with neither a drawn line nor a
// confident witness the frame has no orientation and the inset hides —
// and a hand that fails the valve-candidate gates (coasted, doubtful,
// memory-ridden, steadying the mouthpiece, or beyond the horn's reach)
// orients nothing.
update(face(), [], 1, null);
assert.ok(!classes.has('live') && drawCount() === 0,
  'No line and no witness: nothing orients the frame');
update(face(), [arm({ x: 0.3, y: -0.1, z: 0 }, { coasted: true })], 1, null);
assert.ok(!classes.has('live') && drawCount() === 0,
  'A coasted hand orients nothing');
update(face(), [arm({ x: 0.3, y: -0.1, z: 0 }, { handConfidence: 0 })], 1,
  null);
assert.ok(!classes.has('live') && drawCount() === 0,
  'A zero-confidence hand orients nothing');
update(face(), [arm({ x: 0.3, y: -0.1, z: 0 }, { wristSeen: false })], 1,
  null);
assert.ok(!classes.has('live') && drawCount() === 0,
  'A memory-ridden wrist orients nothing');
update(face(), [arm({ x: 0.12, y: 0.2, z: 0 })], 1, null);
assert.ok(!classes.has('live') && drawCount() === 0,
  'A hand steadying the mouthpiece orients nothing');
update(face(), [arm({ x: 0.3, y: -0.35, z: 0 })], 1, null);
assert.ok(!classes.has('live') && drawCount() === 0,
  'A palm beyond the horn\'s reach orients nothing');

// THE DRAWN LINE ALONE SHOWS THE CAPTURE: with a face and the aim line
// the seat is fully determined — the fixed reach down the facing
// direction, no hand needed. Straight down: seat at video (240, 264),
// with the same square side, MIRRORED into the 160-px inset.
update(face(), [], 1, aimDown);
assert.ok(classes.has('live'), 'A drawn line alone shows the inset');
let draw = lastDraw();
assert.ok(draw && draw[1] === video &&
  near(draw[2], seatLeft(0)) && near(draw[3], seatTop(-1)) &&
  near(draw[4], 192) && near(draw[5], 192) &&
  draw[6] === 0 && draw[7] === 0 &&
  draw[8] === get('VALVE_CROP_PIXELS') && draw[9] === get('VALVE_CROP_PIXELS'),
  'The seat sits the fixed reach from the mouth down the aim');
const drawIndex = calls.findIndex(call => call === draw);
const before = calls[drawIndex - 1];
const after = calls[drawIndex + 1];
assert.ok(before && before[0] === 'setTransform' &&
  before[1] === -1 && before[2] === 0 && before[3] === 0 &&
  before[4] === 1 && before[5] === get('VALVE_CROP_PIXELS') && before[6] === 0,
  'The crop is mirrored like the preview');
assert.ok(after && after[0] === 'setTransform' &&
  after[1] === 1 && after[4] === 1 && after[5] === 0,
  'The transform is restored after the draw');

// THE DISTANCE IS FIXED NO MATTER THE DIRECTION: a different steady aim
// places the seat on the same ring around the mouth.
clearCrop();
for (let i = 0; i < 60; i += 1) {
  update(face(), [], 1, { x: 0, y: 0, dirX: 0.6, dirY: -0.8 });
}
draw = lastDraw();
assert.ok(close(draw[2], seatLeft(0.6)) && close(draw[3], seatTop(-0.8)),
  'The seat rides the facing direction at the fixed distance');

// The direction is SMOOTHED: one frame after a hard turn of the aim the
// frame has swung only the blend's first step, not the whole way.
clearCrop();
update(face(), [], 1, aimDown);
update(face(), [], 1, { x: 0, y: 0, dirX: 1, dirY: 0 });
draw = lastDraw();
assert.ok(close(draw[2], seatLeft(1 / Math.sqrt(17))) &&
  close(draw[3], seatTop(-4 / Math.sqrt(17))),
  'A hard aim turn swings the frame only by the first smoothing step');

// NO ARM IS EVER FOLLOWED — A HAND NEVER CHANGES THE DISTANCE: a
// confident witness straight below the mouth agrees with the aim (zero
// bias) and the crop stays exactly on the fixed ring, however far the
// palm itself sits (here 2.5 ear spans out, well past the seat).
clearCrop();
update(face(), [arm({ x: 0, y: -0.2, z: 0 })], 1, aimDown);
draw = lastDraw();
assert.ok(near(draw[2], seatLeft(0)) && near(draw[3], seatTop(-1)),
  'A witness along the aim never drags the seat along the pipe');

// THE ARMS REFINE THE DIRECTION: a witness off the aim's axis teaches
// the ANGLE BIAS (a first measurement snaps) and the frame turns onto
// the witnessed pipe — the left palm at scene (0.3, -0.1), raised to the
// valves, reads past the 45-degree bias limit, so the seat lands at the
// fixed reach along the clamped direction — NOT at the hand.
clearCrop();
update(face(), [arm({ x: 0.3, y: -0.1, z: 0 })], 1, aimDown);
draw = lastDraw();
assert.ok(near(draw[2], seatLeft(witnessed.x)) && near(draw[3], seatTop(witnessed.y)),
  'A witnessed angle turns the frame onto the pipe, not onto the hand');
// THE BIAS HOLDS THROUGH OCCLUSION: lose the hands — a wandering
// coasted arm and bare frames alike change NOTHING.
for (let i = 0; i < 5; i += 1) {
  update(face(), [arm({ x: 0.1, y: -0.4, z: 0 }, { coasted: true })], 1,
    aimDown);
}
draw = lastDraw();
assert.ok(classes.has('live') &&
  near(draw[2], seatLeft(witnessed.x)) && near(draw[3], seatTop(witnessed.y)),
  'A wandering coasted arm never moves the frame');
for (let i = 0; i < 5; i += 1) {
  update(face(), [], 1, aimDown);
}
draw = lastDraw();
assert.ok(near(draw[2], seatLeft(witnessed.x)) && near(draw[3], seatTop(witnessed.y)),
  'With no arms at all the bias-corrected frame holds');
// A HEAD TURN DURING OCCLUSION swings the frame with the face, the bias
// riding along: the aim turns to unit (0.28, -0.96) and the direction
// converges onto its bias-corrected rotation (the window clamped at the
// frame's left edge) — the seat at
// the same fixed reach.
for (let i = 0; i < 60; i += 1) {
  update(face(), [], 1, { x: 0, y: 0, dirX: 0.28, dirY: -0.96 });
}
draw = lastDraw();
assert.ok(close(draw[2], Math.max(0, seatLeft(turned.x))) &&
  close(draw[3], seatTop(turned.y)),
  'A head turn swings the frame with the bias-corrected direction');

// THE WITNESSES FUSE BY CONFIDENCE, both hands counting equally (the
// valves sit between the cradling and the fingering hand): left palm
// (0.3, -0.1) and right palm (-0.1, 0.1), both at 0.9, fuse to the
// mouth-relative (0.1, -0.3), raised by the grip raise, and with NO drawn line the
// fused witness orients the frame alone — the seat at the fixed reach
// along the fused unit direction.
clearCrop();
update(face(), [
  arm({ x: 0.3, y: -0.1, z: 0 }),
  arm({ x: -0.1, y: 0.1, z: 0 }, { side: 'right' }),
], 1, null);
const fusedSrcX = seatLeft(fused.x);
const fusedTop = seatTop(fused.y);
draw = lastDraw();
assert.ok(classes.has('live') &&
  near(draw[2], fusedSrcX) && near(draw[3], fusedTop),
  'The fused witnesses orient the frame without a drawn line');

// Bent wrist in profile, in a non-square video. The ears overlap and the
// extrapolated palm is at the mouth, but the observed fingers sit under
// the valve block 168 px away, which rides the grip raise (76.8 px on this
// 96-px ruler) above them. Check the actual source rectangle, not a HUD flag.
clearCrop();
video.videoWidth = 640;
const profile = face(0);
for (const i of [get('FACE_LEFT_EAR'), get('FACE_RIGHT_EAR')]) {
  profile.keypoints[i].x = -0.15;
}
profile.keypoints[get('FACE_NOSE')].y = 0.4;
// The ruler reads nose-to-ear, so keep the nose put and turn the eyes.
profile.keypoints[get('FACE_NOSE')].x = 0;
profile.keypoints[get('FACE_RIGHT_EYE')].x -= 0.035;
profile.keypoints[get('FACE_LEFT_EYE')].x -= 0.035;
const fingers = [
  { x: 0.3125, y: 0.46, z: 0, visibility: 0.9 },
  { x: 0.3725, y: 0.5, z: 0, visibility: 0.9 },
];
const bent = arm(profile.mouth, { side: 'right',
  valveGrip: get('observedValveGrip')(...fingers) });
const drawsBeforeProfile = drawCount();
update(profile, [bent], 4 / 3, null);
draw = lastDraw();
assert.equal(drawCount(), drawsBeforeProfile + 1);
assert.ok(close(draw[2] + draw[4] / 2, 174.14) &&
  close(draw[3] + draw[5] / 2, 155.35) && near(draw[4], 192),
  'The actual grip sets the direction; the side of the head preserves crop scale');
const gripX = fingers.reduce((sum, f) => sum + f.x, 0) / 2 * video.videoWidth;
const gripY = fingers.reduce((sum, f) => sum + f.y, 0) / 2 * video.videoHeight;
const valveY = gripY - get('VALVE_GRIP_RAISE_EAR_SPANS') * draw[4] / 2;
assert.ok(gripX > draw[2] + 20 && gripX < draw[2] + draw[4] - 20 &&
  valveY > draw[3] + 20 && valveY < draw[3] + draw[5] - 20,
  'The valve block above the grip is inside the sampled window with clearance');
for (const finger of fingers) {
  const x = finger.x * video.videoWidth, y = finger.y * video.videoHeight;
  assert.ok(x > draw[2] && x < draw[2] + draw[4] &&
    y > draw[3] && y < draw[3] + draw[5],
  'Both ends of the playing grip stay inside the sampled window');
}
video.videoWidth = 480;

// THE BIAS LEARNS SLOWLY: converged straight down (a witness along the
// aim, bias zero), a wildly different witnessed angle swings the frame
// only a couple of pixels at first...
clearCrop();
update(face(), [arm({ x: 0, y: -0.2, z: 0 })], 1, aimDown);
update(face(), [arm({ x: 0.3, y: -0.1, z: 0 })], 1, aimDown);
draw = lastDraw();
assert.ok(draw[2] > 140.3 && draw[2] < 143.99,
  'A wild witnessed angle swings the frame only a little at first');
// ...and steadily held, wins in the end: the bias and the direction
// converge onto the witnessed pipe.
for (let i = 0; i < 300; i += 1) {
  update(face(), [arm({ x: 0.3, y: -0.1, z: 0 })], 1, aimDown);
}
draw = lastDraw();
assert.ok(close(draw[2], seatLeft(witnessed.x)) && close(draw[3], seatTop(witnessed.y)),
  'A steady witness converges the frame onto the measured pipe');

// THE SEAT RIDES THE MOUTH EXACTLY: the face stepping sideways carries
// the frame with it, no lag — nothing is learned, nothing glides.
clearCrop();
update(face(), [], 1, aimDown);
const moved = face();
for (const point of moved.keypoints) point.x += 0.05;
moved.mouth = { x: 0.05, y: 0.3, z: 0 };
update(moved, [], 1, aimDown);
draw = lastDraw();
assert.ok(near(draw[2], 216 - 96) && near(draw[3], seatTop(-1)),
  'The seat rides the mouth exactly, with no lag');

// THE REACH FORESHORTENS HEAD-ON: a frontal face (nose on its seat, the
// bell pointed at the camera) reads only the normal's built-in pitch, so
// the reach floors at VALVE_MIN_FORESHORTENING of the full 168 px — the
// valves 67.2 px below the mouth stay inside the window. Turning back to
// profile glides the reach out with the direction's blend.
clearCrop();
update(face(0.1, 0), [], 1, aimDown);
draw = lastDraw();
const headOnReach = 168 * get('VALVE_MIN_FORESHORTENING');
assert.ok(near(draw[2], 240 - 96) && near(draw[3], 96 + headOnReach - 96 - 24),
  'A head-on horn pulls the seat in toward the mouth');
const valvesY = 96 + headOnReach;
assert.ok(valvesY > draw[3] + 40 && valvesY < draw[3] + draw[5] - 40,
  'The foreshortened valves sit well inside the head-on window');
update(face(), [], 1, aimDown);
draw = lastDraw();
const glided = headOnReach + get('VALVE_DIRECTION_BLEND') * (168 - headOnReach);
assert.ok(near(draw[3], 96 + glided - 96 - 24),
  'Turning to profile glides the reach out, never jumps');
const blind = face();
blind.keypoints[get('FACE_NOSE')] = { x: 0, y: 0.45, z: 0 };
update(blind, [], 1, aimDown);
draw = lastDraw();
assert.ok(near(draw[3], 96 + glided - 96 - 24),
  'A frame without a face normal holds the foreshortening');

// A witness raised onto the mouth (a head-on grip: 0.206 from the mouth,
// raised to 0.064 — under half an ear span) has no usable angle and
// teaches no bias: the frame stays on the drawn line.
clearCrop();
update(face(), [arm({ x: 0.05, y: 0.1, z: 0 })], 1, aimDown);
draw = lastDraw();
assert.ok(near(draw[2], seatLeft(0)) && near(draw[3], seatTop(-1)),
  'A witness on the mouth never turns the frame');

// A seat near the frame edge clamps the source square into the frame:
// the whole face stepped to mouth x 0.35 puts the seat at video x 72
// and the square's left edge at -24 — clamped to 0.
clearCrop();
const shifted = face();
for (const point of shifted.keypoints) point.x += 0.35;
shifted.mouth = { x: 0.35, y: 0.3, z: 0 };
update(shifted, [], 1, aimDown);
draw = lastDraw();
assert.ok(classes.has('live') && near(draw[2], 0) && near(draw[3], seatTop(-1)),
  'An edge seat clamps the crop into the frame');

// THE FRAME BOUNDS CLAMP LAST: a mouth low in the image (scene
// (0, -0.3), video y 384) puts the seat at video y 552 and asks for a
// top edge past the frame's reach — the square clamps to the bottom
// (288).
clearCrop();
const lowMouth = face();
lowMouth.mouth = { x: 0, y: -0.3, z: 0 };
lowMouth.keypoints[get('FACE_MOUTH')] = lowMouth.mouth;
update(lowMouth, [], 1, aimDown);
draw = lastDraw();
assert.ok(classes.has('live') &&
  near(draw[2], 144) && near(draw[3], 288),
  'A low mouth clamps the square into the frame');

// A crop larger than the frame caps at the frame: a giant ear span
// draws the whole frame.
clearCrop();
update(face(0.4), [], 1, aimDown);
draw = lastDraw();
assert.ok(classes.has('live') &&
  near(draw[2], 0) && near(draw[3], 0) &&
  near(draw[4], 480) && near(draw[5], 480),
  'A crop larger than the frame caps at the frame');

// THE GATES GUARD THE BIAS: with the line drawn the crop shows, but a
// hand that fails the valve-candidate gates teaches no angle — the
// frame stays straight down the uncorrected aim (a passing witness at
// these angles would have turned it).
clearCrop();
update(face(), [arm({ x: 0.3, y: -0.1, z: 0 }, { coasted: true })], 1,
  aimDown);
draw = lastDraw();
assert.ok(near(draw[2], seatLeft(0)) && near(draw[3], seatTop(-1)),
  'A coasted hand never teaches the mounting angle');
update(face(), [arm({ x: 0.3, y: -0.1, z: 0 }, { wristSeen: false })], 1,
  aimDown);
draw = lastDraw();
assert.ok(near(draw[2], 240 - 96),
  'A memory-ridden wrist never teaches the mounting angle');
update(face(), [arm({ x: 0.12, y: 0.2, z: 0 })], 1, aimDown);
draw = lastDraw();
assert.ok(near(draw[2], 240 - 96),
  'A hand steadying the mouthpiece never teaches the mounting angle');
update(face(), [arm({ x: 0.3, y: -0.35, z: 0 })], 1, aimDown);
draw = lastDraw();
assert.ok(near(draw[2], 240 - 96),
  'A palm beyond the horn\'s reach never teaches the mounting angle');

// THE VALVE READER measures inside the same captured window: the crop
// hands it exactly the drawn source square, the facing direction, and
// the ear ruler. Estimates stay available to consumers but are not
// drawn over the inset. From mouth x 264, aim (1, 0) puts the seat at
// x 96, with the raised and clamped window at (0, 0).
clearCrop();
const scans = [];
const reader = {
  scan: (...args) => {
    scans.push(args);
    return [
      { distanceFromClosed: 0.11, fraction: 1,
        measurement: { topX: 64, topY: 40, bottomX: 48, bottomY: 40 },
        fingerTipPoint: { x: 64, y: 40 },
        orthogonalReference: {
          startX: 40, startY: 56, endX: 88, endY: 56,
        } },
      { distanceFromClosed: 0, fraction: 0 },
      { distanceFromClosed: null, fraction: null },
    ];
  },
};
const readerFace = face();
for (const point of readerFace.keypoints) point.x -= 0.05;
readerFace.mouth = readerFace.keypoints[get('FACE_MOUTH')];
const pipe = { anchor: { ...readerFace.mouth, y: readerFace.mouth.y - 0.05 },
  dirX: 1, dirY: 0, coasted: false };
update(readerFace, [], 1, { x: 0, y: 0, dirX: 1, dirY: 0 }, reader, pipe);
assert.equal(scans.length, 1, 'The reader scans once per update');
const scanArgs = scans[0];
// The stems sit VALVE_STEM_REACH_EAR_SPANS (1.12 x 0.2 = 0.224, 107.52
// px) out along the pipe from its contact: video x 264 - 107.52 =
// 156.48, 0.63 ear spans right of the window centre at x 96.
assert.ok(scanArgs[0] === video &&
  near(scanArgs[1], 0) && near(scanArgs[2], 0) &&
  near(scanArgs[3], 192) && near(scanArgs[4], 1) &&
  near(scanArgs[5], 0) && near(scanArgs[6], 0.2) &&
  scanArgs[9] === false,
  'The reader is handed exactly the captured window, direction, ear ruler, ' +
  'and face/block seat, while lead-pipe location is not used');
const estimates = vm.runInContext('crop.valveEstimates', context);
assert.ok(estimates && estimates.length === 3 && estimates[0].fraction === 1 &&
  estimates[1].fraction === 0 && estimates[2].fraction === null,
  'The estimates are exposed to consumers');
const measurementCalls = calls.slice(calls.findLastIndex(call =>
  call[0] === 'drawImage') + 1);
const markerMoves = measurementCalls.filter(call => call[0] === 'moveTo');
assert.ok(markerMoves.some(call => call[1] === 110 && call[2] === 70),
  'The bell reference remains drawn');
assert.ok(markerMoves.some(call => call[1] === 80 && call[2] === 50),
  'A valve stem remains drawn');
const markerLines = measurementCalls.filter(call => call[0] === 'lineTo');
assert.ok(markerLines.length >= 2,
  'The bell and stem evidence remain drawn');
calls.length = 0;
context.contextValue = context2d;
vm.runInContext(`crop.leftGripReadY = 72;
  crop.leftGripClearanceReadPx = 12;
  crop.skinSampleRead = { x: 64, y: 52, side: 9 };
  crop.drawValveMeasurements(contextValue)`, context);
const fingertipArcs = calls.filter(call => call[0] === 'arc');
assert.ok(fingertipArcs.length >= 4,
  'Bell and fingertip evidence are drawn as distinct amber markers');
assert.ok(fingertipArcs.some(call => call[3] === 7.5) &&
  fingertipArcs.some(call => call[3] === 5) &&
  fingertipArcs.some(call => call[3] === 5.5) &&
  fingertipArcs.some(call => call[3] === 3.5),
  'The bell has an outer/inner ring and fingertips have their own rings');
assert.equal(calls.filter(call => call[0] === 'strokeRect').length, 2,
  'The left-hand skin sample is shown as a bordered square');
const overlaysBefore = calls.filter(call => call[0] === 'fillRect').length;
assert.ok(fingertipArcs.some(call => call[3] === 3.5) &&
  52 * 192 / 128 < 72 * 192 / 128 -
    12 * 192 / 128 + 1e-9,
  'Fingertip evidence is shown above the left-hand valve-block grip');
const strokes = measurementCalls.filter(call => call[0] === 'stroke');
assert.ok(strokes.length >= 4,
  'The orthogonal tube line and stem paths each have visible drawing passes');
assert.ok(strokes.some(call => call[1] === '#ffb000') &&
  strokes.some(call => call[1] === '#00ffff'),
  'Contrasting amber bell and cyan stem lines remain visible');
const overlay = calls.filter(call => call[0] === 'fillRect')
  .slice(overlaysBefore);
assert.equal(overlay.length, 0, 'No confidence bars are drawn over the crop');
assert.equal(calls.filter(call => call[0] === 'fillText').length, 0,
  'No confidence label is drawn over the crop');
const cyanBeforeMiss = calls.filter(call =>
  call[0] === 'stroke' && call[1] === '#00ffff').length;
update(readerFace, [], 1, { x: 0, y: 0, dirX: 1, dirY: 0 },
  { scan: () => [{ distanceFromClosed: 0, fraction: 0 }] });
assert.equal(calls.filter(call =>
  call[0] === 'stroke' && call[1] === '#00ffff').length, cyanBeforeMiss,
  'A fresh camera frame replaces the highlight when only a pressed-state inference remains');
update(face(), [], 1, { x: 0, y: 0, dirX: 1, dirY: 0 });
assert.ok(vm.runInContext('crop.valveEstimates', context) === null &&
  calls.filter(call =>
    call[0] === 'stroke' && call[1] === '#00ffff').length === cyanBeforeMiss,
  'Without a reader there are no estimates or crop overlays');

clearCrop();
update(face(), [], 1, { x: 0, y: 0, dirX: 1, dirY: 0 }, reader);
assert.ok(near(scans.at(-1)[7], -0.25),
  'When the crop hits the left frame edge, the reader sees the seat left of centre');
assert.equal(scans.at(-1)[9], false, 'The pose line alone never locates the stems');
update(face(), [], 1, aimDown, reader, { ...pipe, dirX: 0, dirY: -1, coasted: true });
assert.equal(scans.at(-1)[9], false,
  'A lead-pipe coast never locates or gates the stems');

// Hiding: no head ruler, a dimensionless video — and neither
// forgets the direction or the bias: the crop returns, in place, as
// soon as the ruler and the frame are back.
clearCrop();
update(face(), [arm({ x: 0.3, y: -0.1, z: 0 })], 1, aimDown);
const collapsed = face(0);
collapsed.keypoints[get('FACE_NOSE')] = collapsed.keypoints[get('FACE_LEFT_EAR')];
update(collapsed, [], 1, aimDown);
assert.ok(!classes.has('live'), 'No usable head span hides the inset');
video.videoWidth = 0;
update(face(), [], 1, aimDown);
assert.ok(!classes.has('live'), 'A dimensionless video hides the inset');
video.videoWidth = 480;
update(face(), [], 1, aimDown);
draw = lastDraw();
assert.ok(classes.has('live') &&
  near(draw[2], seatLeft(witnessed.x)) && near(draw[3], seatTop(witnessed.y)),
  'A hidden frame never forgets: the crop returns in place');

// clear() hides the inset and forgets the direction and the bias
// (camera stop): nothing shows until a direction source returns, and
// the forgotten bias no longer turns the frame.
clearCrop();
assert.ok(!classes.has('live'), 'clear() hides the inset again');
update(face(), [], 1, null);
assert.ok(!classes.has('live'),
  'After clear() nothing orients the frame until a line or a witness');
update(face(), [], 1, aimDown);
draw = lastDraw();
assert.ok(classes.has('live') &&
  near(draw[2], seatLeft(0)) && near(draw[3], seatTop(-1)),
  'After clear() the forgotten bias no longer turns the frame');
clearCrop();
const palm = { x: 0.2, y: -0.1, z: 0 };
const palmArm = arm(palm, {
  valveGrip: { x: 0.4, y: 0.2, weight: 0.9 },
});
update(readerFace, [palmArm], 1, { x: 0, y: 0, dirX: 1, dirY: 0 },
  reader, pipe);
const palmWitness = scans.at(-1)[10];
assert.ok(palmWitness &&
  near(palmWitness.left.x, 0.3) &&
  near(palmWitness.left.y, 0.6),
  'The skin patch uses the left palm centre, not the index/pinky grip midpoint');

console.log('Valve-crop checks passed: the inset crops the live frame in a ' +
  'square HOLDING THE VALVES — the seat at a FIXED DISTANCE from the ' +
  'mouth along the facing direction (the valve block is rigid to the ' +
  'mouthpiece on the lips), nothing learned and nothing lagging: it ' +
  'rides the mouth exactly and turns with the smoothed direction; THE ' +
  'ARMS ONLY REFINE THE DIRECTION (the visible hand edges — both hands ' +
  'equally, the valves sitting between them — teach ' +
  'the angle bias against the drawn line: snap, then a slow blend, held ' +
  'through occlusion; without a line the witnesses orient the frame ' +
  'alone; gated hands teach nothing); NO ARM IS EVER FOLLOWED — the ' +
  'hands can only turn the frame about the mouth, never drag it along ' +
  'the pipe; THE FINGERS ARE CAPTURED AT ANY ANGLE: the square sits ' +
  '0.25 ear spans above the seat, moving with the horn to keep all ' +
  'three valves in view, clamped and capped to the frame; ' +
  'THE STEMS ARE A FIXED DISTANCE FROM THE MOUTHPIECE: with a located ' +
  'lead pipe (fresh or coasting) the reader looks a fixed stem reach ' +
  'along it from the mouthpiece contact, and without one reads ' +
  'nothing; the reader measures inside the captured window, ' +
  'retains numeric estimates for consumers, and draws cyan lines only ' +
  'over detected stems; ' +
  'mirrored like the preview with the transform restored; hidden ' +
  'without a face, an ear ruler, video dimensions, or any direction ' +
  'ever seen — a hidden frame forgets nothing; and clear() hides it ' +
  'and forgets the direction and the bias.');
