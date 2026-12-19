// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the scene-space body model: MediaPipe-to-scene
// coordinate conversion (one mirror, y flipped up), the timestamp-keyed
// point and arm smoothers with gap reset and per-side state,
// the FACE NORMAL (the nose tip's displacement off its in-plane seat:
// frontal faces point at the camera, displacement tilts it, the clamp
// keeps it unit, aspect corrected, degenerate faces rejected, the whole
// direction pitched down toward face-down by the fixed angle),
// the AIM HAND (the closest most confident visible hand: coasted, zero,
// and unscored hands never qualify, distance decides, confidence breaks a
// tie), the FACE FRAME
// (eyes-and-nose-anchored coordinates, the perpendicular signed toward the
// nose, degenerate eyes or an on-line nose rejected), the
// CALCULATED mouth (the nose's drop below the eye line scaled by the
// canonical factor — the mouth never requires a mouth measurement),
// and arm occlusion coasting (bounded anchored dead-reckoning over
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

// The FACE FRAME and HEAD SEATS: the frame comes from the EYES and the
// NOSE alone — origin at the eye midpoint, axis along the eye line, the
// perpendicular SIGNED TOWARD THE NOSE, scaled by the eye span — so a
// point's seat survives the head translating, rotating, and scaling.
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

// THE LIP CALIBRATION: the mouth corners teach the subject's own lip seat
// while visible (gated to look like lips: past the nose, within a sane
// multiple of its drop), the delivered mouth is PLACED through the
// learned seat from the eyes and the nose — the nominal nose drop until
// anything is learned — and the seat rides rotation and scale.
const cal = new (get('MouthCalibration'))();
const seatBlend = get('MOUTH_SEAT_BLEND');
let placed = cal.place(frameA, noseA);
assert.ok(Math.abs(placed.x - nominalA.x) < 1e-12 &&
  Math.abs(placed.y - nominalA.y) < 1e-12,
  'Before anything is learned the mouth is the nominal nose drop');
// Measured lips at (0.02, -0.16): seat along -0.1, above 0.8 (the nose
// sits at 0.5) — learned with a first-sample snap.
cal.learn(frameA, { x: 0.02, y: -0.16, z: 0 }, noseA);
placed = cal.place(frameA, noseA);
assert.ok(Math.abs(placed.x - 0.02) < 1e-12 &&
  Math.abs(placed.y + 0.16) < 1e-12,
  'The first measured lips snap the learned seat onto them');
const placedB = cal.place(frameB, { x: 0.25, y: 0.3, z: 0.5 });
assert.ok(Math.abs(placedB.x + 0.02) < 1e-12 &&
  Math.abs(placedB.y - 0.26) < 1e-12 && placedB.z === 0.5,
  'The learned lip seat rides a rotated, scaled frame, keeping the given z');
// A second measurement moves the seat only by the slow blend.
cal.learn(frameA, { x: -0.02, y: -0.2, z: 0 }, noseA);
placed = cal.place(frameA, noseA);
assert.ok(Math.abs(placed.x - -(-0.1 + 0.2 * seatBlend) * 0.2) < 1e-12 &&
  Math.abs(placed.y - -(0.8 + 0.2 * seatBlend) * 0.2) < 1e-12,
  'Later measurements blend slowly: a brief false reading barely moves ' +
  'the seat');
// Measurements that cannot be lips are ignored: above the nose, or
// absurdly far down the face.
const taughtSpot = { x: placed.x, y: placed.y };
cal.learn(frameA, { x: 0, y: -0.05, z: 0 }, noseA);
cal.learn(frameA, { x: 0, y: -0.4, z: 0 }, noseA);
placed = cal.place(frameA, noseA);
assert.ok(Math.abs(placed.x - taughtSpot.x) < 1e-12 &&
  Math.abs(placed.y - taughtSpot.y) < 1e-12,
  'A measurement above the nose or past the sane band never teaches');
cal.forget();
placed = cal.place(frameA, noseA);
assert.ok(Math.abs(placed.y - nominalA.y) < 1e-12,
  'forget() returns the mouth to the nominal nose drop');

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

// THE MOTION-ENERGY GATE freezes the coast clock: a still slice of the
// miss ages neither the window nor the drift, so an arm obscured at rest
// stays held far past COAST_MS, and only moving time counts toward
// release. The gate is handed the arm's last TRACKED pose.
coaster.apply([makeArm(0, 3000)], 3000);
coaster.apply([makeArm(1, 3100)], 3100); // velocity 0.01 scene units/ms
const gateInputs = [];
const gated = (timestampMs, isStill) => coaster.apply([], timestampMs,
  pose => {
    gateInputs.push(pose);
    return isStill;
  });
coasted = gated(3200, false);
assert.ok(coasted.length === 1 &&
  Math.abs(coasted[0].palm.x - (1 + driftAt(100))) < 1e-12,
  'A moving miss ages and drifts exactly as an ungated one');
coasted = gated(3300, true);
assert.ok(coasted.length === 1 && coasted[0].coasted === true &&
  Math.abs(coasted[0].palm.x - (1 + driftAt(100))) < 1e-12,
  'A still slice freezes the drift where it was');
coasted = gated(3100 + 700 + 100000, true);
assert.ok(coasted.length === 1 && coasted[0].coasted === true &&
  Math.abs(coasted[0].palm.x - (1 + driftAt(100))) < 1e-12,
  'An arm obscured at rest stays held far past the coast window');
assert.ok(gateInputs.length === 3 &&
  gateInputs.every(pose => pose.palm.x === 1 && pose.coasted !== true),
  'The gate is handed the last tracked pose, never a prediction');
coasted = gated(3100 + 700 + 100000 + 601, false);
assert.equal(coasted.length, 0,
  'Only moving time counts toward release: 100 + 601 ms passes the window');

// THE FACING DIRECTION: recovered from the RIGID HEAD GEOMETRY of five
// landmarks under weak perspective — the eye pair runs parallel to the
// ear axis (both corroborate the lateral column), and the nose tip
// (forward of the ear axis and BELOW it: the anatomical drop is part of
// the template, never read as head pitch) and the eye midpoint (forward
// on the level) both stand on the perpendicular plane through the ear
// midpoint, so the fused lateral axis and forward probe are scaled
// rotation columns and the pose solve returns the true image scale. The
// delivered facing is the recovered probe rotated about the recovered
// ear axis so it sits exactly NORMAL_PITCH_DOWN_RADIANS below the TRUE
// (level) facing — then clamped under the NEVER-UP CEILING: that same
// angle below the screen horizontal, the horizontal pointing and unit
// length kept (a webcam above the face reads a neutral head as tilted
// up, and an above-level facing flips the drawn line). The synthetic
// heads below are true 3D poses on the module's own template and must be
// recovered EXACTLY — any yaw, pitch, and roll — through that same
// delivery.
const normalOf = get('faceNormal');
const NOSE_FORWARD = get('NOSE_FORWARD_EAR_SPANS');
const NOSE_DROP = get('NOSE_DROP_EAR_SPANS');
const EYE_SPAN = get('EYE_SPAN_EAR_SPANS');
const EYE_FORWARD = get('EYE_FORWARD_EAR_SPANS');
const PITCH = get('NORMAL_PITCH_DOWN_RADIANS');
assert.ok(Math.abs(PITCH - 15 * Math.PI / 180) < 1e-12,
  'The built-in downward pitch is 15 degrees: a horn hangs well below ' +
  'the true facing');
assert.ok(NOSE_DROP > 0.15 && NOSE_DROP < 0.4,
  'The template hangs the nose tip well below the ear axis: a level head ' +
  'shows the tip under the tragion line, and reading that anatomical ' +
  'drop as head pitch was the old downward bias');
const cross3 = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const mix3 = (a, b, ca, cb) => ({
  x: a.x * ca + b.x * cb,
  y: a.y * ca + b.y * cb,
  z: a.z * ca + b.z * cb,
});
// A true 3D head on the module's template: the facing F and the ear axis
// E composed yaw (about the vertical), then pitch (about E — positive
// tilts up), then roll (about F), the anatomical head-down D closing the
// frame; the ears sit at centre ± span/2 along E, the nose
// span·NOSE_FORWARD along F and span·NOSE_DROP along D, and the eyes
// ± span·EYE_SPAN/2 along E at span·EYE_FORWARD along F — projected
// orthographically (z dropped, the aspect divided back out of raw
// scene x).
const headAxes = ({ yaw = 0, pitch = 0, roll = 0 }) => {
  let F = { x: Math.sin(yaw), y: 0, z: -Math.cos(yaw) };
  let E = { x: Math.cos(yaw), y: 0, z: Math.sin(yaw) };
  F = mix3(F, cross3(E, F), Math.cos(pitch), Math.sin(pitch));
  E = mix3(E, cross3(F, E), Math.cos(roll), Math.sin(roll));
  return { F, E };
};
const headFace = (pose, {
  span = 0.2, centre = { x: 0, y: 0.4 }, aspect = 1,
  swapSides = false, eyes = true,
} = {}) => {
  const { F, E } = headAxes(pose);
  const D = cross3(F, E);
  const project = (x, y) => ({ x: x / aspect, y, z: 0 });
  const point = (lateral, forward, drop) => project(
    centre.x + (E.x * lateral + F.x * forward + D.x * drop) * span,
    centre.y + (E.y * lateral + F.y * forward + D.y * drop) * span);
  const keypoints = [];
  const earR = point(-0.5, 0, 0);
  const earL = point(0.5, 0, 0);
  keypoints[get('FACE_RIGHT_EAR')] = swapSides ? earL : earR;
  keypoints[get('FACE_LEFT_EAR')] = swapSides ? earR : earL;
  keypoints[get('FACE_NOSE')] = point(0, NOSE_FORWARD, NOSE_DROP);
  if (eyes) {
    const eyeR = point(-EYE_SPAN / 2, EYE_FORWARD, 0);
    const eyeL = point(EYE_SPAN / 2, EYE_FORWARD, 0);
    keypoints[get('FACE_RIGHT_EYE')] = swapSides ? eyeL : eyeR;
    keypoints[get('FACE_LEFT_EYE')] = swapSides ? eyeR : eyeL;
  }
  keypoints[get('FACE_MOUTH')] = project(centre.x, centre.y - 0.1);
  return { keypoints, mouth: keypoints[get('FACE_MOUTH')], timestampMs: 0 };
};
// The truth the module must recover: the facing pitched toward the chin
// about the ear axis, the head-down sense oriented to project downward
// on screen — then held under the never-up ceiling, the horizontal
// pointing and unit length kept.
const expectedNormal = pose => {
  const { F, E } = headAxes(pose);
  let down = cross3(E, F);
  if (down.y > 0) down = { x: -down.x, y: -down.y, z: -down.z };
  const n = mix3(F, down, Math.cos(PITCH), Math.sin(PITCH));
  const ceilingY = -Math.sin(PITCH);
  if (n.y <= ceilingY) return n;
  const level = Math.hypot(n.x, n.z);
  const reach = Math.cos(PITCH);
  return level > 1e-9
    ? { x: (n.x / level) * reach, y: ceilingY, z: (n.z / level) * reach }
    : { x: 0, y: ceilingY, z: -reach };
};
const normalNear = (normal, want, tolerance = 1e-9) => Boolean(normal) &&
  Math.abs(normal.x - want.x) < tolerance &&
  Math.abs(normal.y - want.y) < tolerance &&
  Math.abs(normal.z - want.z) < tolerance &&
  Math.abs(Math.hypot(normal.x, normal.y, normal.z) - 1) < 1e-9;

let normal = normalOf(headFace({}), 1);
assert.ok(normalNear(normal,
  { x: 0, y: -Math.sin(PITCH), z: -Math.cos(PITCH) }),
  'A frontal face points at the camera less the built-in pitch: the ' +
  'planar part keeps the small face-down stub');
for (const pose of [
  { yaw: 0.5 },
  { yaw: -0.5 },
  { pitch: -0.35 },
  { pitch: 0.2 },
  { yaw: 0.6, pitch: -0.25 },
  { yaw: -0.6, pitch: -0.25, roll: 0.4 },
  { yaw: 0.3, pitch: 0.15, roll: -0.3 },
]) {
  normal = normalOf(headFace(pose), 1);
  assert.ok(normalNear(normal, expectedNormal(pose)),
    `A true head pose is recovered exactly: ${JSON.stringify(pose)}`);
}
// THE NEVER-UP CEILING: a head read as strongly tilted up (a webcam above
// the face does this to a neutral head) still delivers a facing exactly
// the built-in pitch below the screen horizontal, its horizontal pointing
// and unit length kept — the drawn line and the valve window never aim
// above level.
for (const pose of [{ pitch: 0.6 }, { yaw: 0.4, pitch: 0.5 }]) {
  normal = normalOf(headFace(pose), 1);
  assert.ok(normalNear(normal, expectedNormal(pose)) &&
    Math.abs(normal.y + Math.sin(PITCH)) < 1e-9,
    `An up-tilted head clamps under the ceiling: ${JSON.stringify(pose)}`);
}
// FULL PROFILE: the ear pair and the eye pair both collapse in the image
// (the lateral axis runs along the camera) — and the facing survives at
// full planar magnitude: the forward probes are fully in the image.
normal = normalOf(headFace({ yaw: Math.PI / 2 }), 1);
assert.ok(normalNear(normal, expectedNormal({ yaw: Math.PI / 2 })) &&
  Math.abs(Math.hypot(normal.x, normal.y) - 1) < 1e-9,
  'A full profile keeps its facing at full foreshortening');
assert.equal(
  normalOf(headFace({ yaw: 0.6, pitch: -0.25 }, { eyes: false }), 1), null,
  'A missing eye landmark has no facing: null');
assert.ok(normalNear(
  normalOf(headFace({ yaw: 0.5, pitch: -0.2 }, { swapSides: true }), 1),
  expectedNormal({ yaw: 0.5, pitch: -0.2 })),
  'The side order (both pairs swapped together) cannot matter');
assert.ok(normalNear(
  normalOf(headFace({ yaw: 0.5, pitch: -0.2 }, { aspect: 2 }), 2),
  expectedNormal({ yaw: 0.5, pitch: -0.2 })),
  'The recovery is aspect-corrected: a wider video, the same head');
assert.ok(normalNear(
  normalOf(headFace({ yaw: 0.5, pitch: -0.2 },
    { span: 0.08, centre: { x: 0.2, y: 0.1 } }), 1),
  expectedNormal({ yaw: 0.5, pitch: -0.2 })),
  'The recovery is scale- and translation-invariant: only the landmark ' +
  'shape counts');
const collapsedPoint = { x: 0.1, y: 0.4, z: 0 };
const collapsedKeypoints = [];
collapsedKeypoints[get('FACE_RIGHT_EAR')] = collapsedPoint;
collapsedKeypoints[get('FACE_LEFT_EAR')] = collapsedPoint;
collapsedKeypoints[get('FACE_RIGHT_EYE')] = collapsedPoint;
collapsedKeypoints[get('FACE_LEFT_EYE')] = collapsedPoint;
collapsedKeypoints[get('FACE_NOSE')] = collapsedPoint;
assert.equal(normalOf({
  keypoints: collapsedKeypoints, mouth: collapsedPoint, timestampMs: 0,
}, 1), null, 'A face collapsed to a point has no facing: null');
assert.equal(normalOf({
  keypoints: [], mouth: collapsedPoint, timestampMs: 0,
}, 1), null, 'Missing landmarks: null');

// THE ARM INTERSECTION: the crossing of the two extended forearm lines,
// from ArmPose scene points alone.
const armIntersectionOf = get('armIntersectionPoint');
const armsAtIntersection = [
  {
    side: 'left',
    shoulder: { x: -0.5, y: -0.3, z: 0 },
    elbow: { x: -0.4, y: -0.2, z: 0 },
    palm: { x: 0.4, y: 0.2, z: 0 },
    wristSeen: true,
    timestampMs: 0,
  },
  {
    side: 'right',
    shoulder: { x: 0.5, y: -0.3, z: 0 },
    elbow: { x: 0.4, y: -0.2, z: 0 },
    palm: { x: -0.4, y: 0.2, z: 0 },
    wristSeen: true,
    timestampMs: 0,
  },
];
const armCross = armIntersectionOf(armsAtIntersection);
assert.ok(armCross && Math.abs(armCross.x) < 1e-9 &&
  Math.abs(armCross.y) < 1e-9,
  'The left and right forearms meet at their intersection');

// THE AIM HAND: the gripping hand at the instrument's far end (the valve
// crop centres on it) — among hands SEEN this frame (never coasted, never
// zero or unscored confidence) that sit at least AIM_HAND_MIN_EAR_SPANS
// from the mouth on the ear ruler (about 12 inches: a hand nearer the
// face is no far end), the palm CLOSEST to the mouth in the
// aspect-corrected image plane wins; an exact distance tie breaks toward
// the higher confidence. The fixture's mouth sits at (0, 0.3) and its 0.2
// ear span puts the floor at ~0.436.
const aimOf = get('aimHand');
const aimEars = keypoints => {
  keypoints[get('FACE_RIGHT_EAR')] = { x: -0.1, y: 0.4, z: 0 };
  keypoints[get('FACE_LEFT_EAR')] = { x: 0.1, y: 0.4, z: 0 };
  return keypoints;
};
const aimFace =
  { keypoints: aimEars([]), mouth: { x: 0, y: 0.3, z: 0 }, timestampMs: 0 };
assert.ok(Math.abs(get('AIM_HAND_MIN_EAR_SPANS') - 12 / 5.5) < 1e-12,
  'The aim-hand floor is 12 inches on the 5.5-inch ear ruler');
const handArm = (side, palm, handConfidence, coasted = false) => {
  const pose = { ...makeArm(palm.x, 0, side), palm };
  if (handConfidence !== undefined) pose.handConfidence = handConfidence;
  if (coasted) pose.coasted = true;
  return pose;
};
assert.equal(aimOf(aimFace, [], 1), null, 'No arms, no aim hand');
assert.equal(aimOf(aimFace,
  [handArm('left', { x: 0.5, y: 0.3, z: 0 }, 0.5),
    handArm('right', { x: 0.8, y: 0.3, z: 0 }, 0.9)], 1).side, 'left',
  'The closest seen hand wins, even over a higher-scoring farther one');
assert.equal(aimOf(aimFace,
  [handArm('left', { x: 0.5, y: 0.3, z: 0 }, 0.9, true),
    handArm('right', { x: 0.8, y: 0.3, z: 0 }, 0.4)], 1).side, 'right',
  'A coasted prediction saw nothing: the farther seen hand wins');
assert.equal(aimOf(aimFace, [handArm('left', { x: 0.5, y: 0.3, z: 0 }, 0)], 1),
  null, 'A zero-confidence hand (memory-ridden wrist) is not visible');
assert.equal(aimOf(aimFace,
  [handArm('left', { x: 0.5, y: 0.3, z: 0 }, undefined)], 1), null,
  'An unscored pose is not a visible hand');
assert.equal(aimOf(aimFace,
  [handArm('left', { x: 0.5, y: 0.3, z: 0 }, 0.4),
    handArm('right', { x: -0.5, y: 0.3, z: 0 }, 0.8)], 1).side, 'right',
  'An exact distance tie breaks toward the higher confidence');
// THE FOOT FLOOR: a palm within ~12 inches of the mouth (0.2 < 0.436 on
// this fixture) never qualifies, however confident — and never blocks a
// farther qualifying hand.
assert.equal(aimOf(aimFace,
  [handArm('left', { x: 0.2, y: 0.3, z: 0 }, 0.9)], 1), null,
  'A hand within a foot of the face never aims the normal');
assert.equal(aimOf(aimFace,
  [handArm('left', { x: 0.2, y: 0.3, z: 0 }, 0.9),
    handArm('right', { x: 0.6, y: 0.3, z: 0 }, 0.4)], 1).side, 'right',
  'A too-close hand does not block a farther qualifying one');
assert.equal(aimOf(
  { keypoints: [], mouth: { x: 0, y: 0.3, z: 0 }, timestampMs: 0 },
  [handArm('left', { x: 0.5, y: 0.3, z: 0 }, 0.9)], 1), null,
  'No ears, no ruler to measure the floor with: no aim hand');
const mergedEars = aimEars([]);
mergedEars[get('FACE_LEFT_EAR')] = mergedEars[get('FACE_RIGHT_EAR')];
assert.equal(aimOf(
  { keypoints: mergedEars, mouth: { x: 0, y: 0.3, z: 0 }, timestampMs: 0 },
  [handArm('left', { x: 0.5, y: 0.3, z: 0 }, 0.9)], 1), null,
  'A degenerate ear span has no ruler: no aim hand');
// Aspect correction: ears at raw ±0.05 keep the corrected ear ruler at
// 0.2; at 2:1 the x gap doubles, so the vertically offset palm (0.45
// away either way) beats the horizontally offset one (0.3 → 0.6).
const wideAimKeypoints = [];
wideAimKeypoints[get('FACE_RIGHT_EAR')] = { x: -0.05, y: 0.4, z: 0 };
wideAimKeypoints[get('FACE_LEFT_EAR')] = { x: 0.05, y: 0.4, z: 0 };
const wideAimFace =
  { keypoints: wideAimKeypoints, mouth: { x: 0, y: 0.3, z: 0 }, timestampMs: 0 };
assert.equal(aimOf(wideAimFace,
  [handArm('left', { x: 0.3, y: 0.3, z: 0 }, 0.9),
    handArm('right', { x: 0, y: 0.75, z: 0 }, 0.9)], 2).side, 'right',
  'Distances are measured in the aspect-corrected image plane');

// THE VALVE CANDIDATES: only hands SEEN CONFIDENTLY this frame ever
// qualify to teach the valve crop's FACING DIRECTION (the seat itself
// sits at a fixed distance from the mouth and is never learned) — never
// coasted, wrist actually visible, confidence at least
// VALVE_HAND_MIN_CONFIDENCE, and the palm inside the VALVE ANNULUS
// around the mouth (about 5 to 16 inches on the ear ruler: nearer is
// steadying the mouthpiece, farther cannot be gripping a held horn's
// valves). On this fixture (ear span 0.2) the annulus is [0.18, 0.58]
// scene units of the mouth. The crop fuses these witnesses itself; an
// empty set teaches nothing.
const candidatesOf = get('valveCandidates');
const valveFloor = get('VALVE_HAND_MIN_CONFIDENCE');
assert.ok(Math.abs(get('VALVE_HAND_MIN_EAR_SPANS') - 5 / 5.5) < 1e-12 &&
  Math.abs(get('VALVE_HAND_MAX_EAR_SPANS') - 16 / 5.5) < 1e-12,
  'The valve annulus is 5 to 16 inches on the 5.5-inch ear ruler');
const seenHand = (side, palm, handConfidence, extras = {}) => ({
  ...handArm(side, palm, handConfidence), wristSeen: true,
  valveGrip: { ...palm, weight: handConfidence }, ...extras,
});
const measureGrip = get('observedValveGrip');
const index = { x: 0.2, y: 0.7, z: 0, visibility: 0.9 };
const pinky = { x: 0.4, y: 0.6, z: 0, visibility: 0.6 };
const grip = measureGrip(index, pinky);
assert.ok(Math.abs(grip.x - 0.22) < 1e-9 &&
  Math.abs(grip.y + 0.16) < 1e-9 && grip.weight === 0.75,
  'Visible hand edges give their confidence-weighted centre in mirrored scene axes');
const partial = measureGrip(index, { ...pinky, visibility: 0.2 });
assert.ok(Math.abs(partial.x - 0.3) < 1e-9 && partial.weight === 0.45,
  'A hidden pinky cannot pull the witness off the index or count towards its weight');
assert.equal(measureGrip(undefined, { ...pinky, visibility: 0.2 }), undefined);
assert.equal(candidatesOf(aimFace,
  [seenHand('left', { x: 0.3, y: 0.3, z: 0 }, 1, { valveGrip: undefined })], 1).length,
  0, 'A visible wrist with no visible hand edges cannot teach the crop');
assert.deepEqual(candidatesOf(aimFace,
  [seenHand('left', { x: 0.3, y: 0.3, z: 0 }, 0.9),
    seenHand('right', { x: 0.5, y: 0.3, z: 0 }, 0.9)], 1)
  .map(arm => arm.side), ['left', 'right'],
  'Both seen hands in the annulus qualify — a playing-distance left ' +
  '(about 8 inches, inside the aim hand\'s 12-inch floor) included');
assert.deepEqual(candidatesOf(aimFace,
  [seenHand('right', { x: 0.5, y: 0.3, z: 0 }, valveFloor)], 1)
  .map(arm => arm.side), ['right'], 'The confidence floor is inclusive');
assert.deepEqual(candidatesOf(aimFace,
  [seenHand('left', { x: 0.3, y: 0.3, z: 0 }, 0.9),
    seenHand('right', { x: 0.5, y: 0.3, z: 0 }, valveFloor - 0.2)], 1)
  .map(arm => arm.side), ['left'],
  'A doubtful right hand is no candidate beside the confident left');
assert.equal(candidatesOf(aimFace,
  [seenHand('right', { x: 0.5, y: 0.3, z: 0 }, valveFloor - 0.2)], 1).length,
  0, 'A doubtful hand alone is no candidate: nothing teaches the direction');
assert.equal(candidatesOf(aimFace,
  [seenHand('right', { x: 0.5, y: 0.3, z: 0 }, 0.9,
    { wristSeen: false })], 1).length, 0,
  'A memory-ridden wrist is not a seen hand: no candidate');
assert.equal(candidatesOf(aimFace,
  [seenHand('right', { x: 0.5, y: 0.3, z: 0 }, 0.9,
    { coasted: true })], 1).length, 0,
  'A coasted hand saw nothing: no candidate');
assert.equal(candidatesOf(aimFace,
  [seenHand('right', { x: 0.15, y: 0.3, z: 0 }, 0.9)], 1).length, 0,
  'A hand within about five inches of the face is steadying the ' +
  'mouthpiece, not fingering valves: no candidate');
assert.equal(candidatesOf(aimFace,
  [seenHand('left', { x: 0.8, y: 0.3, z: 0 }, 0.9)], 1).length, 0,
  'A palm beyond the horn\'s reach is carrying or reaching, not ' +
  'gripping valves: no candidate');
assert.deepEqual(candidatesOf(aimFace,
  [seenHand('left', { x: 0.5, y: 0.3, z: 0 }, 0.7),
    seenHand('right', { x: 0.15, y: 0.3, z: 0 }, 0.9)], 1)
  .map(arm => arm.side), ['left'],
  'A too-close right hand never blocks a farther confident left');
assert.deepEqual(candidatesOf(aimFace,
  [seenHand('left', { x: 0.8, y: 0.3, z: 0 }, 0.9),
    seenHand('right', { x: 0.4, y: 0.3, z: 0 }, 0.7)], 1)
  .map(arm => arm.side), ['right'],
  'A too-far left hand never blocks a right hand on the valves');
assert.equal(candidatesOf(aimFace, [], 1).length, 0,
  'No hands, no candidates');
assert.equal(candidatesOf(
  { keypoints: [], mouth: { x: 0, y: 0.3, z: 0 }, timestampMs: 0 },
  [seenHand('right', { x: 0.5, y: 0.3, z: 0 }, 0.9)], 1).length, 0,
  'No ears, no ruler to measure the annulus with: no candidates');

console.log('Body pose checks passed: mirrored y-up self-inverse conversion, the ' +
  'timestamp-keyed point and arm smoothers with gap reset and per-side state, ' +
  'the facing direction (true 3D head poses recovered exactly from the ' +
  'rigid five-landmark template — the nose tip below the ear axis, the ' +
  'eye pair corroborating both columns — any yaw, pitch, and roll, full ' +
  'profile included, side order, aspect, scale, and translation ' +
  'immaterial, a collapsed face or missing landmark null — the delivered ' +
  'direction sitting the fixed 15 degrees below the true facing about ' +
  'the recovered ear axis and clamped under the never-up ceiling that ' +
  'same angle below the screen horizontal), the aim hand (the closest seen palm ' +
  'wins over a higher-scoring farther one; coasted, zero, and unscored ' +
  'hands never qualify; a hand within a foot of the face — on the ear ' +
  'ruler — never qualifies and never blocks a farther hand; no ear ruler, ' +
  'no aim hand; aspect-corrected distances; confidence breaks a ' +
  'tie), the valve candidates (only confidently seen hands inside the ' +
  'valve annulus — about 5 to 16 inches of the mouth, where a gripping ' +
  'hand can really be — qualify to teach the valve crop\'s facing ' +
  'direction; doubtful, memory-ridden, coasted, too-close, or too-far ' +
  'hands never do, and an empty set teaches nothing), the ' +
  'eyes-and-nose face frame (+above toward the nose, degenerate eyes and an ' +
  'on-line nose rejected; seats riding rotation and scale), ' +
  "the calculated mouth (the nose's drop below the eye line scaled by the " +
  "canonical factor, strictly past the nose on the FRAME's own down direction, " +
  'the along-offset preserved, riding rotation and scale, keeping z), the ' +
  'lip calibration (the measured mouth corners snap then blend slowly into ' +
  'the learned seat, implausible readings never teach, the seat rides ' +
  'rotation and scale, and forget() returns to the nominal drop), the ' +
  'slack-rope point stabilizer, ' +
  'and arm occlusion coasting with bounded anchored ' +
  'dead-reckoning, window expiry, velocity rebasing, and the ' +
  'motion-energy gate freezing the coast clock through provably still ' +
  'slices of a miss.');
