// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the scene-space body model: MediaPipe-to-scene
// coordinate conversion (one mirror, y flipped up), the timestamp-keyed
// point and arm smoothers with gap reset and per-side state, the MOST
// CONFIDENT SEEN HAND (coasted, zero, and unscored hands never qualify),
// the FACE FRAME
// (eyes-and-nose-anchored coordinates, the perpendicular signed toward the
// nose, degenerate eyes or an on-line nose rejected) and its seat memory
// (seats that survive the head moving, turning, and scaling — the
// mouthpiece guard's memory, with has() for the never-learned case), the
// CALCULATED mouth (the nose's drop below the eye line scaled by the
// canonical factor — the mouth never requires a mouth measurement), the
// undirected contour ring walk (shared-endpoint arcs merge into one closed
// ring), and arm occlusion coasting (bounded anchored dead-reckoning over
// elbow, wrist and palm, window expiry, velocity rebasing) driven by
// synthetic frames — no webcam, no models, no Babylon.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of ['../src/tracking/bodyPose.ts', '../src/tracking/armCoasting.ts']) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// Conversion: image coordinates are y-down and unmirrored; scene space is
// y-up and mirrored, so a landmark near the image's left edge lands on the
// viewer's right, and it is its own inverse.
const scenePoint = get('toScenePoint')({ x: 0.1, y: 0.3, z: -0.05 });
assert.ok(Math.abs(scenePoint.x - 0.4) < 1e-12, 'The selfie mirror happens exactly once');
assert.ok(Math.abs(scenePoint.y - 0.2) < 1e-12, 'Scene y points up');
assert.equal(scenePoint.z, -0.05, 'Depth passes through');
assert.ok(Math.abs(get('toScenePoint')(scenePoint).x - 0.1) < 1e-12,
  'toScenePoint is its own inverse');

// The point smoother blends by frame-timestamp gaps, never the wall clock.
const pointSmoother = new (get('PointSmoother'))(80, 500);
assert.equal(pointSmoother.smooth({ x: 0, y: 0, z: 0 }, 0).x, 0,
  'The first point passes through unsmoothed');
assert.ok(Math.abs(pointSmoother.smooth({ x: 1, y: 0, z: 0 }, 80).x - (1 - Math.exp(-1))) < 1e-12,
  'Smoothing blends by the timestamp gap');
assert.equal(pointSmoother.smooth({ x: 0, y: 0, z: 0 }, 80 + 600).x, 0,
  'A gap past the reset window snaps instead of gliding');

// The arm smoother blends every arm point, per side.
const makeArm = (x, timestampMs, side = 'right') => ({
  side,
  shoulder: { x, y: -0.1, z: 0 },
  elbow: { x, y: 0, z: 0 },
  wrist: { x, y: 0.1, z: 0 },
  palm: { x, y: 0.2, z: 0 },
  timestampMs,
});
const armSmoother = new (get('ArmSmoother'))(60, 500);
assert.equal(armSmoother.smooth(makeArm(0, 0)).palm.x, 0,
  'The first arm frame passes through unsmoothed');
const blended = armSmoother.smooth(makeArm(1, 100));
const alpha = 1 - Math.exp(-100 / 60);
assert.ok(Math.abs(blended.shoulder.x - alpha) < 1e-12 &&
  Math.abs(blended.elbow.x - alpha) < 1e-12 &&
  Math.abs(blended.wrist.x - alpha) < 1e-12 && Math.abs(blended.palm.x - alpha) < 1e-12,
  'Every arm point smooths by the timestamp gap');
assert.ok(Math.abs(blended.wrist.y - 0.1) < 1e-12, 'Unchanged axes stay put');
assert.equal(armSmoother.smooth(makeArm(1, 100 + 10, 'left')).palm.x, 1,
  'Each side smooths independently');

// THE MOST CONFIDENT HAND THAT CAN BE SEEN: the highest handConfidence
// among poses that were actually seen — never a coasted prediction
// (however confident its stale score) and never a zero- or un-scored hand.
const pickHand = get('mostConfidentHand');
const hand = (side, handConfidence, coasted = false) => {
  const pose = { ...makeArm(0, 0, side) };
  if (handConfidence !== undefined) pose.handConfidence = handConfidence;
  if (coasted) pose.coasted = true;
  return pose;
};
assert.equal(pickHand([]), null, 'No poses, no hand');
assert.equal(pickHand([hand('left', 0.9), hand('right', 0.6)]).side, 'left',
  'The higher-confidence hand wins');
assert.equal(pickHand([hand('left', 0.6), hand('right', 0.9)]).side, 'right',
  'The ranking follows the confidence, not the side');
assert.equal(pickHand([hand('left', 0.99, true), hand('right', 0.5)]).side, 'right',
  'A coasted prediction never outranks a fresh hand');
assert.equal(pickHand([hand('left', 0.99, true)]), null,
  'A coasted prediction alone is no seen hand');
assert.equal(pickHand([hand('left', 0)]), null,
  'A zero-confidence hand (memory-ridden wrist) is no seen hand');
assert.equal(pickHand([hand('left', undefined)]), null,
  'An unscored pose is no seen hand');

// The FACE FRAME and SEAT MEMORY: the frame comes from the EYES and the
// NOSE alone — origin at the eye midpoint, axis along the eye line, the
// perpendicular SIGNED TOWARD THE NOSE, scaled by the eye span — so a
// point's seat survives the head translating, rotating, and scaling, and a
// mouth remembered while the hands were away can be placed back under a
// mouthpiece wherever the head has moved.
const makeFrame = get('faceFrame');
const noseA = { x: 0, y: -0.1, z: 0 };
assert.equal(makeFrame({ x: 0.2, y: 0.1, z: 0 }, { x: 0.2, y: 0.1, z: 0 }, noseA),
  null, 'A degenerate eye span gives no face frame');
assert.equal(makeFrame({ x: -0.1, y: 0, z: 0 }, { x: 0.1, y: 0, z: 0 },
  { x: 0.05, y: 0, z: 0 }),
  null, 'A nose on the eye line cannot orient the frame');
const frameA = makeFrame({ x: -0.1, y: 0, z: 0 }, { x: 0.1, y: 0, z: 0 }, noseA);
assert.ok(get('toHeadSeat')(frameA, noseA).above > 0,
  "The frame's +above points toward the nose (face-down)");
const mouthA = { x: 0.02, y: -0.06, z: 0 };
const seatA = get('toHeadSeat')(frameA, mouthA);
assert.ok(Math.abs(seatA.along + 0.1) < 1e-12 && Math.abs(seatA.above - 0.3) < 1e-12,
  'The seat measures along the eye line and across it, in eye spans');
const back = get('fromHeadSeat')(frameA, seatA, 0);
assert.ok(Math.abs(back.x - mouthA.x) < 1e-12 && Math.abs(back.y - mouthA.y) < 1e-12,
  'fromHeadSeat inverts toHeadSeat in the same frame');
// The head turns 90° and doubles its span: the same seat lands where the
// rotated, scaled head carries it (the nose keeps the frame oriented).
const frameB = makeFrame({ x: 0.3, y: 0.1, z: 0 }, { x: 0.3, y: 0.5, z: 0 },
  { x: 0.25, y: 0.3, z: 0 });
assert.ok(get('toHeadSeat')(frameB, { x: 0.25, y: 0.3, z: 0 }).above > 0,
  '+above rides the rotated frame toward the nose');
const carried = get('fromHeadSeat')(frameB, seatA, 0.5);
assert.ok(Math.abs(carried.x - 0.18) < 1e-12 && Math.abs(carried.y - 0.26) < 1e-12 &&
  carried.z === 0.5,
  'A seat rides the face frame through rotation and scale, keeping the given z');
const seatMemory = new (get('HeadSeatMemory'))(0.5);
assert.equal(seatMemory.place('mouth', frameA, mouthA), mouthA,
  'A never-learned seat passes the live point through');
assert.equal(seatMemory.learn('mouth', frameA, mouthA), mouthA,
  'Learning passes the live point through');
const placed = seatMemory.place('mouth', frameB, { x: 0, y: 0, z: 0.5 });
assert.ok(Math.abs(placed.x - 0.18) < 1e-12 && Math.abs(placed.y - 0.26) < 1e-12,
  'An occluded point is placed at its remembered seat in the CURRENT frame');
seatMemory.learn('mouth', frameA, { x: 0.06, y: -0.06, z: 0 });
const blendedSeat = seatMemory.place('mouth', frameA, { x: 0, y: 0, z: 0 });
assert.ok(Math.abs(blendedSeat.x - 0.04) < 1e-12 &&
  Math.abs(blendedSeat.y + 0.06) < 1e-12,
  'Learning blends the seat (EMA), not a snap to the newest measurement');
seatMemory.forget();
assert.equal(seatMemory.place('mouth', frameA, mouthA), mouthA,
  'forget() clears every remembered seat');
// has(): whether a seat was ever learned — the cue to fall back on a better
// prior than the live point (the nominal mouth) while the point is covered.
assert.equal(seatMemory.has('mouth'), false,
  'A forgotten memory reports no learned seat');
seatMemory.learn('mouth', frameA, mouthA);
assert.ok(seatMemory.has('mouth'), 'A learned seat is reported');
assert.equal(seatMemory.has('lips-0-0'), false,
  'Keys never learned stay unreported');
seatMemory.forget();

// The CALCULATED MOUTH: placed from the face frame and the nose tip alone —
// the nose's drop below the eye line scaled by the canonical factor, the
// along-offset preserved — so the mouth needs no mouth measurement,
// whichever way the head leans.
const nominal = get('nominalMouth');
const factor = get('NOMINAL_MOUTH_NOSE_FACTOR');
const nominalA = nominal(frameA, noseA);
// Formula-independent: strictly FARTHER from the eye line than the nose —
// a factor at or below 1 (or a sign slip) cannot pass this.
assert.ok(nominalA.y < -0.1 - 1e-6,
  'The calculated mouth lies strictly farther from the eye line than the nose');
assert.ok(Math.abs(nominalA.x) < 1e-12 &&
  Math.abs(nominalA.y - -0.1 * factor) < 1e-12,
  "The calculated mouth scales the nose's drop below the eye line");
const nominalTurned = nominal(frameA, { x: 0.04, y: -0.1, z: 0 });
assert.ok(Math.abs(nominalTurned.x - 0.04) < 1e-12 &&
  Math.abs(nominalTurned.y - -0.1 * factor) < 1e-12,
  "A turned head's off-centre nose keeps its offset along the eye line — " +
  'only the drop scales');
// An upside-down face: the nose above the eye line in scene y still means
// face-down, and the mouth extends past the nose on the nose's own side.
const frameFlipped = makeFrame({ x: -0.1, y: 0, z: 0 }, { x: 0.1, y: 0, z: 0 },
  { x: 0, y: 0.1, z: 0 });
const nominalFlipped = nominal(frameFlipped, { x: 0, y: 0.1, z: 0 });
assert.ok(Math.abs(nominalFlipped.y - 0.1 * factor) < 1e-12,
  "The mouth extends past the nose on the nose's own side, whichever way " +
  'the face leans');
// A rotated frame whose perpendicular is scene-x: a drop computed in scene
// coordinates instead of the face frame pushes the wrong way and fails.
const nominalB = nominal(frameB, { x: 0.25, y: 0.3, z: 0.5 });
assert.ok(Math.abs(nominalB.x - (0.3 - 0.05 * factor)) < 1e-12 &&
  Math.abs(nominalB.y - 0.3) < 1e-12 && nominalB.z === 0.5,
  "The calculated mouth rides a rotated, scaled frame on the FRAME's own " +
  "down direction and keeps the nose's z");
assert.ok(Math.abs(nominalB.x - 0.3) > 0.05 + 1e-6,
  'The rotated drop lands strictly past the nose, along the frame');

// The point stabilizer holds a point STILL on a slack rope: jitter inside
// the slack never moves it, larger motion drags it with the slack as lag,
// and a long gap resets instead of dragging across it.
const stabilizer = new (get('PointStabilizer'))(0.01, 0.03, 500);
assert.equal(stabilizer.stabilize({ x: 0.5, y: 0.5, z: 0 }, 0).x, 0.5,
  'The first point passes through unstabilized');
let held = stabilizer.stabilize({ x: 0.505, y: 0.496, z: 0 }, 30);
assert.ok(held.x === 0.5 && held.y === 0.5,
  'Jitter inside the slack does not move the point at all');
held = stabilizer.stabilize({ x: 0.55, y: 0.5, z: 0 }, 60);
assert.ok(Math.abs(held.x - 0.54) < 1e-12 && held.y === 0.5,
  'Real motion drags the point with exactly the slack as lag');
// The DEPTH rope is separate and wider: z noise alone cannot consume the
// planar slack, and big z jumps still drag with the depth slack as lag.
held = stabilizer.stabilize({ x: 0.54, y: 0.5, z: 0.025 }, 90);
assert.ok(held.x === 0.54 && held.z === 0,
  'Depth jitter inside its own slack neither moves z nor eats the planar slack');
held = stabilizer.stabilize({ x: 0.54, y: 0.5, z: 0.1 }, 120);
assert.ok(Math.abs(held.z - 0.07) < 1e-12,
  'Real depth motion drags z with the depth slack as lag');
held = stabilizer.stabilize({ x: 0.8, y: 0.5, z: 0 }, 120 + 600);
assert.equal(held.x, 0.8, 'A gap past the reset window snaps instead of dragging');

// CONNECTION RINGS: the face contours' ring order comes from the
// landmarker's own edge lists, walked UNDIRECTED — a feature listed as one
// cycle stays one closed ring, and a feature listed as TWO open arcs
// sharing their endpoints (each eye: upper and lower lid; each lip ring)
// merges into ONE closed ring instead of dropping an arc.
const rings = get('connectionRings');
const cycle = rings([
  { start: 1, end: 2 }, { start: 2, end: 3 },
  { start: 3, end: 4 }, { start: 4, end: 1 },
]);
assert.equal(cycle.length, 1, 'A listed cycle walks as one ring');
assert.equal(JSON.stringify(cycle[0]), JSON.stringify([1, 2, 3, 4]),
  'The cycle keeps its edge order and does not repeat the first point');
// Two directed arcs forking at 10 and meeting at 13 — exactly how the
// landmarker lists an eye (both lids run corner to corner).
const eye = rings([
  { start: 10, end: 11 }, { start: 11, end: 13 },   // lower lid
  { start: 10, end: 12 }, { start: 12, end: 13 },   // upper lid
]);
assert.equal(eye.length, 1,
  'Two arcs sharing their endpoints merge into one ring — no lid is dropped');
assert.equal(eye[0].length, 4, 'The merged ring carries every arc point once');
assert.ok(eye[0].includes(11) && eye[0].includes(12),
  'Both arcs survive the merge');
const closing = [eye[0][0], eye[0][eye[0].length - 1]].sort((a, b) => a - b);
assert.ok((closing[0] === 10 && closing[1] === 11) ||
  (closing[0] === 10 && closing[1] === 12) ||
  (closing[0] === 11 && closing[1] === 13) ||
  (closing[0] === 12 && closing[1] === 13),
  'The ring closes on a real mesh edge, not a corner-to-corner chord');
// Two separate features in one list stay two rings.
assert.equal(rings([
  { start: 1, end: 2 }, { start: 2, end: 1 },
  { start: 7, end: 8 }, { start: 8, end: 7 },
]).length, 2, 'Disconnected features keep their own rings');

// Occlusion coasting: a lost arm keeps a predicted pose — palm, wrist, and
// elbow dead-reckon from the last tracked velocity with exponential decay —
// marked coasted, until the window expires or the arm reappears.
const coaster = new (get('ArmCoaster'))();
assert.equal(coaster.apply([], 0).length, 0, 'Nothing coasts before an arm is seen');
coaster.apply([makeArm(0, 0)], 0);
let coasted = coaster.apply([makeArm(1, 100)], 100);
assert.ok(coasted.length === 1 && !coasted[0].coasted, 'Tracked frames pass through unmarked');
coasted = coaster.apply([], 200);
assert.equal(coasted.length, 1);
assert.equal(coasted[0].coasted, true, 'An obscured arm keeps a predicted pose');
const driftAt = gapMs => 0.01 * 150 * (1 - Math.exp(-gapMs / 150));
assert.ok(Math.abs(coasted[0].palm.x - (1 + driftAt(100))) < 1e-12 &&
  Math.abs(coasted[0].elbow.x - (1 + driftAt(100))) < 1e-12 &&
  Math.abs(coasted[0].shoulder.x - (1 + driftAt(100))) < 1e-12,
  'The palm (and the rest of the arm) dead-reckons with decaying velocity');
coasted = coaster.apply([], 400);
assert.ok(Math.abs(coasted[0].palm.x - (1 + driftAt(300))) < 1e-12,
  'Predictions come fresh from the tracked anchor, not frame-to-frame drift');
assert.ok(coasted[0].palm.x < 1 + 0.01 * 150,
  'Total coast drift is bounded by velocity times the decay constant');
assert.equal(coaster.apply([], 100 + 701).length, 0,
  'Past the coast window the obscured arm is released');
coaster.apply([makeArm(0, 2000)], 2000);
coasted = coaster.apply([], 2100);
assert.equal(coasted[0].palm.x, 0,
  'An arm reappearing after a long gap coasts in place: stale velocity is not trusted');
coasted = coaster.apply([makeArm(0.5, 2200)], 2200);
assert.ok(!coasted[0].coasted && coasted[0].palm.x === 0.5,
  'A reappearing arm returns to plain tracked frames');

console.log('Body pose checks passed: mirrored y-up self-inverse conversion, the ' +
  'timestamp-keyed point and arm smoothers with gap reset and per-side state, the ' +
  'most confident seen hand (highest confidence wins; coasted, zero, and unscored ' +
  'hands never qualify), the ' +
  'eyes-and-nose face frame (+above toward the nose, degenerate eyes and an ' +
  'on-line nose rejected) and its seat memory (seats riding rotation and ' +
  'scale, EMA learning, placement in the current frame, seat presence, forget), ' +
  "the calculated mouth (the nose's drop below the eye line scaled by the " +
  "canonical factor, strictly past the nose on the FRAME's own down direction, " +
  'the along-offset preserved, riding rotation and scale, keeping z), the ' +
  'slack-rope point stabilizer, the undirected contour ring walk (cycles stay ' +
  'closed rings, shared-endpoint arcs merge into one ring closing on a real edge), ' +
  'and arm occlusion coasting with bounded anchored ' +
  'dead-reckoning, window expiry, and velocity rebasing.');
