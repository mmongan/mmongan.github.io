// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the hand cylinder: one gold cylinder whose axis
// STARTS at the tracked mouth and runs THROUGH the palm of the MOST
// CONFIDENT HAND THAT CAN BE SEEN (highest handConfidence, never a coasted
// prediction or a zero-confidence memory-ridden wrist), LARGE ENOUGH TO
// CONTAIN a 24-inch × 3-inch-radius instrument measured by the ear ruler
// (the length floor and the radius in ear spans), the length stretching to
// the through factor past a hand reaching farther than the floor; hidden
// without a face, without a seen hand, or on a degenerate ear span.
// NullEngine and synthetic ArmPose/FacePose frames — no webcam, no models.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const engine = new NullEngine();
const scene = new Scene(engine);

const context = vm.createContext({
  Color3, Quaternion, Vector3, CreateCylinder, CreateLineSystem,
  StandardMaterial, TransformNode, scene,
});
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/body/armVisualization.ts', // landmarkToWorld
  '../src/body/handCylinder.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);
vm.runInContext('globalThis.cylinder = new HandCylinder(scene)', context);
const update = (face, arms, tube = null) => {
  context.faceValue = face;
  context.armsValue = arms;
  context.tubeValue = tube;
  vm.runInContext('cylinder.update(faceValue, armsValue, 1, tubeValue)', context);
};

const mesh = scene.meshes.find(candidate => candidate.name === 'hand-cylinder');
assert.ok(mesh, 'The cylinder mesh exists');
assert.ok(!mesh.isEnabled(), 'The cylinder starts hidden');

// A face whose mouth sits at scene (0, 0.3) with a 0.2-wide ear span
// (world: mouth (0, 2.1, 0), ear span 1.4 at aspect 1, world = scene × 7).
const keypoints = [];
keypoints[get('FACE_RIGHT_EYE')] = { x: -0.05, y: 0.32, z: 0 };
keypoints[get('FACE_LEFT_EYE')] = { x: 0.05, y: 0.32, z: 0 };
keypoints[get('FACE_NOSE')] = { x: 0, y: 0.31, z: 0 };
keypoints[get('FACE_MOUTH')] = { x: 0, y: 0.3, z: 0 };
keypoints[get('FACE_RIGHT_EAR')] = { x: -0.1, y: 0.3, z: 0 };
keypoints[get('FACE_LEFT_EAR')] = { x: 0.1, y: 0.3, z: 0 };
const face = {
  keypoints,
  contours: { oval: [], rightEye: [], leftEye: [], lips: [] },
  mouth: { x: 0, y: 0.3, z: 0 },
  timestampMs: 0,
};
const arm = (side, palmX, palmY, handConfidence, coasted = false) => {
  const pose = {
    side,
    shoulder: { x: palmX, y: palmY + 0.3, z: 0 },
    elbow: { x: palmX, y: palmY + 0.2, z: 0 },
    wrist: { x: palmX, y: palmY + 0.05, z: 0 },
    palm: { x: palmX, y: palmY, z: 0 },
    timestampMs: 0,
  };
  if (handConfidence !== undefined) pose.handConfidence = handConfidence;
  if (coasted) pose.coasted = true;
  return pose;
};

const FACTOR = get('THROUGH_HAND_FACTOR');
const LENGTH_SPANS = get('INSTRUMENT_LENGTH_EAR_SPANS');
const RADIUS_SPANS = get('INSTRUMENT_RADIUS_EAR_SPANS');
assert.ok(FACTOR > 1, 'The through factor reaches PAST the hand');
// The ear ruler reads inches: a 24-inch instrument with a 3-inch radius,
// at about 5.5 inches per ear span.
assert.ok(Math.abs(LENGTH_SPANS / 24 - RADIUS_SPANS / 3) < 1e-9,
  'The length and radius use ONE inch ruler (24 in and 3 in alike)');
const earSpan = 0.2 * 7;
const instrumentLength = earSpan * LENGTH_SPANS;

// The MOST CONFIDENT hand wins: the left palm straight below the mouth at
// confidence 0.9 beats the right at 0.6 (world: mouth (0, 2.1, 0), left
// palm (0, 0.7, 0), reach 1.4 — INSIDE the 24-inch floor, which sets the
// length).
update(face, [arm('left', 0, 0.1, 0.9), arm('right', -0.2, -0.1, 0.6)]);
assert.ok(mesh.isEnabled(), 'A face and a seen hand show the cylinder');
const reach = 1.4;
const axis = Vector3.Up().applyRotationQuaternion(mesh.rotationQuaternion);
assert.ok(Math.abs(axis.x) < 1e-6 && Math.abs(axis.y + 1) < 1e-6 &&
  Math.abs(axis.z) < 1e-6,
  "The cylinder's axis points from the mouth toward the MOST confident palm");
assert.ok(reach * FACTOR < instrumentLength - 1e-6,
  'This fixture really exercises the floor: the hand sits well inside it');
assert.ok(Math.abs(mesh.scaling.y - instrumentLength) < 1e-6,
  'A near hand still gets the full 24-inch instrument length (the floor)');
const start = mesh.position.subtract(axis.scale(mesh.scaling.y / 2));
assert.ok(Math.abs(start.x) < 1e-6 && Math.abs(start.y - 2.1) < 1e-6,
  'The cylinder STARTS at the mouth');
const atPalm = start.add(axis.scale(reach));
assert.ok(Math.abs(atPalm.x) < 1e-6 && Math.abs(atPalm.y - 0.7) < 1e-6,
  "The axis passes THROUGH the chosen hand's palm");
assert.ok(Math.abs(mesh.scaling.x - earSpan * RADIUS_SPANS * 2) < 1e-6 &&
  Math.abs(mesh.scaling.z - earSpan * RADIUS_SPANS * 2) < 1e-6,
  'The radius is the 3-inch instrument radius in ear spans');

// A hand reaching FARTHER than the floor stretches the length: the palm
// (0, -0.7, 0 world, reach 2.8) sits at about A THIRD of the grown length.
update(face, [arm('left', 0, -0.1, 0.9)]);
const farReach = 2.8;
assert.ok(farReach * FACTOR > instrumentLength + 1e-6,
  'This fixture really exercises the stretch: the hand reaches past the floor');
assert.ok(Math.abs(mesh.scaling.y - farReach * FACTOR) < 1e-6,
  'A far hand grows the length by the through factor');
assert.ok(Math.abs(farReach / mesh.scaling.y - 1 / 3) < 0.05,
  'The hand sits at approximately 1/3 of the length');
assert.ok(mesh.scaling.y >= instrumentLength - 1e-6,
  'The stretched cylinder still contains the 24-inch instrument');

// THE DETECTED TUBE rotates the aim, pivoting at the mouth: with the palm
// straight below the mouth (pure axis (0, −1, 0)), a seen fit at +0.3 rad
// turns the axis by exactly that planar rotation — and an unseen fit
// leaves the pure mouth→palm aim untouched, whatever angle it carries.
update(face, [arm('left', 0, 0.1, 0.9)],
  { seen: true, angle: 0.3, lengthSpans: 3 });
const tubeAxis = Vector3.Up().applyRotationQuaternion(mesh.rotationQuaternion);
assert.ok(Math.abs(tubeAxis.x - Math.sin(0.3)) < 1e-6 &&
  Math.abs(tubeAxis.y + Math.cos(0.3)) < 1e-6 && Math.abs(tubeAxis.z) < 1e-6,
  "A seen tube fit rotates the cylinder's axis onto the detected tube");
const tubeStart = mesh.position.subtract(tubeAxis.scale(mesh.scaling.y / 2));
assert.ok(Math.abs(tubeStart.x) < 1e-6 && Math.abs(tubeStart.y - 2.1) < 1e-6,
  'The tube rotation pivots at the mouth: the cylinder still starts there');
update(face, [arm('left', 0, 0.1, 0.9)],
  { seen: false, angle: 0.5, lengthSpans: 0 });
const unseenAxis = Vector3.Up().applyRotationQuaternion(mesh.rotationQuaternion);
assert.ok(Math.abs(unseenAxis.x) < 1e-6 && Math.abs(unseenAxis.y + 1) < 1e-6,
  'An unseen tube fit leaves the pure mouth→palm aim');

// Swapping which hand is most confident swings the axis onto the other
// palm (world (-1.4, -0.7, 0)) — pinned off-axis so a hardcoded vertical
// or a sticky left-hand pick would fail.
update(face, [arm('left', 0, -0.1, 0.6), arm('right', -0.2, -0.1, 0.9)]);
const flipAxis = Vector3.Up().applyRotationQuaternion(mesh.rotationQuaternion);
const flipStart = mesh.position.subtract(flipAxis.scale(mesh.scaling.y / 2));
const flipReach = Math.hypot(1.4, 2.8);
const flipPalm = flipStart.add(flipAxis.scale(flipReach));
assert.ok(Math.abs(flipStart.x) < 1e-6 && Math.abs(flipStart.y - 2.1) < 1e-6 &&
  Math.abs(flipPalm.x + 1.4) < 1e-6 && Math.abs(flipPalm.y + 0.7) < 1e-6,
  'The cylinder re-aligns onto whichever hand is most confident');

// A coasted prediction is NOT a seen hand, however confident its stale
// score: the fresh lower-confidence hand wins.
update(face, [arm('left', 0, -0.1, 0.99, true), arm('right', -0.2, -0.1, 0.5)]);
const coastAxis = Vector3.Up().applyRotationQuaternion(mesh.rotationQuaternion);
assert.ok(mesh.isEnabled() && coastAxis.x < -0.1,
  'A coasted hand never outranks a fresh one');

// No seen hand, no cylinder: only coasted poses, only zero-confidence
// hands (a memory-ridden wrist), or a pose without a score at all.
update(face, [arm('left', 0, -0.1, 0.99, true)]);
assert.ok(!mesh.isEnabled(), 'Coasted predictions alone draw no cylinder');
update(face, [arm('left', 0, -0.1, 0)]);
assert.ok(!mesh.isEnabled(), 'A zero-confidence hand cannot be seen: hidden');
update(face, [arm('left', 0, -0.1, undefined)]);
assert.ok(!mesh.isEnabled(), 'A pose without a confidence is not a seen hand');

// No face, no mouth anchor.
update(null, [arm('left', 0, -0.1, 0.9)]);
assert.ok(!mesh.isEnabled(), 'No face, no mouth anchor: hidden');

// A degenerate ear span (both ears on one point) has no ruler: hidden.
const pinchedKeypoints = [...keypoints];
pinchedKeypoints[get('FACE_LEFT_EAR')] = keypoints[get('FACE_RIGHT_EAR')];
update({ ...face, keypoints: pinchedKeypoints }, [arm('left', 0, -0.1, 0.9)]);
assert.ok(!mesh.isEnabled(), 'A degenerate ear span draws no cylinder');

// A palm ON the mouth is a degenerate axis: hidden rather than a random
// orientation.
update(face, [arm('left', 0, 0.3, 0.9)]);
assert.ok(!mesh.isEnabled(), 'A palm on the mouth gives no axis: hidden');

scene.dispose();
engine.dispose();
console.log('Hand cylinder checks passed: the cylinder starts at the mouth, runs through ' +
  'the palm of the most confident seen hand (re-aligning when the ranking flips, never ' +
  'a coasted prediction, a zero-confidence hand, or an unscored pose), rotates onto a ' +
  'seen tube fit pivoting at the mouth (an unseen fit leaves the pure aim), contains ' +
  'the 24-inch × 3-inch-radius instrument on the ear ruler (the full length for a near ' +
  'hand, stretched by the through factor past a far one), and hides without a face, a ' +
  'seen hand, a usable ear span, or a usable axis.');
