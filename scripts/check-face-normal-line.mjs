// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the face-normal line — the one remnant of the
// instrument drawing after all instrument detection was removed: a magenta
// line out of the delivered mouth (the calibrated lips) along the PROJECTED
// facing direction (pure face geometry recovered from the rigid
// five-landmark head template, pitched down by the fixed
// NORMAL_PITCH_DOWN_RADIANS below the true facing and clamped never to
// point above that angle below the screen horizontal — azimuth is never
// limited — and STEADIED across frames inside the line: a slack cone
// stationary jitter never escapes, then a blend — the first sample
// snaps, so single-frame expectations hold), its drawn length the
// full-profile reach on the ear ruler scaled by the normal's planar
// magnitude, so it reads the head's tilt. THE LINE FOLLOWS THE LEAD PIPE TO THE GRIPPING HAND:
// no hand ever steers the anchor or the angle — only the optional refiner
// (the lead-pipe scan, handed the gripping palm its pipe must pass)
// slides the anchor along the lip column and pivots
// the angle onto the pipe it finds — but the gripping hand ENDS the line
// at its palm's projection onto the drawn direction (the aim hand, its
// side remembered while obscured; reset() forgets it); without a
// locatable grip a found pipe draws the FULL reach. A magenta SPHERE (a
// mouthpiece-rim's width on the ear ruler) rides the line's anchor — the
// refiner's measured contact when it finds the pipe, else the delivered
// mouth — whenever the line draws. Hidden without a face, a usable ear
// span, or a drawable planar direction. NullEngine and synthetic FacePose
// frames — no webcam, no models.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const engine = new NullEngine();
const scene = new Scene(engine);

const context = vm.createContext({
  Color3, Vector3, CreateLineSystem, CreateSphere, StandardMaterial,
  TransformNode, scene,
});
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/body/armVisualization.ts', // landmarkToWorld
  '../src/body/faceNormalLine.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);
vm.runInContext('globalThis.view = new FaceNormalLine(scene)', context);
const update = (face, arms = [], refine = undefined) => {
  context.faceValue = face;
  context.armsValue = arms;
  context.refineValue = refine;
  return vm.runInContext(
    'view.update(faceValue, armsValue, 1, refineValue)', context);
};

const line =
  scene.meshes.find(candidate => candidate.name === 'face-normal-line');
assert.ok(line, 'The face-normal line exists');
assert.ok(!scene.meshes.some(candidate =>
  candidate.name === 'lead-pipe-line' ||
  candidate.name === 'instrument-box' ||
  candidate.name === 'finger-marker' ||
  candidate.name === 'hand-cylinder'),
  'The instrument detection drawing is gone: the reference line, the box, ' +
  'the finger sphere, and the cylinder stay removed');
assert.ok(!line.isEnabled(), 'The line starts hidden');
const sphere =
  scene.meshes.find(candidate => candidate.name === 'mouthpiece-contact');
assert.ok(sphere, 'The mouthpiece-contact sphere exists');
assert.ok(!sphere.isEnabled(), 'The contact sphere starts hidden');

// Synthetic heads on the module's own rigid template, posed in 3D (yaw
// about the vertical, then pitch about the ear axis — positive tilts up)
// and projected orthographically: ears at centre (0, 0.4) ± half a
// 0.2-wide span (world 1.4 at aspect 1, world = scene × 7) along the ear
// axis, the nose NOSE_FORWARD_EAR_SPANS forward of the ear axis and
// NOSE_DROP_EAR_SPANS below it (a FRONTAL face shows the nose tip under
// the ear midpoint — the anatomical drop, never read as a head tilt),
// the eyes on the template's eye line, the mouth at scene (0, 0.3). The
// delivered facing sits the fixed pitch below the TRUE facing, so a
// frontal face keeps a small face-down planar stub.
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
const headFace = ({ yaw = 0, pitch = 0 } = {}) => {
  let F = { x: Math.sin(yaw), y: 0, z: -Math.cos(yaw) };
  const E = { x: Math.cos(yaw), y: 0, z: Math.sin(yaw) };
  F = mix3(F, cross3(E, F), Math.cos(pitch), Math.sin(pitch));
  const D = cross3(F, E);
  const span = 0.2;
  const point = (lateral, forward, drop) => ({
    x: (E.x * lateral + F.x * forward + D.x * drop) * span,
    y: 0.4 + (E.y * lateral + F.y * forward + D.y * drop) * span,
    z: 0,
  });
  const keypoints = [];
  keypoints[get('FACE_RIGHT_EAR')] = point(-0.5, 0, 0);
  keypoints[get('FACE_LEFT_EAR')] = point(0.5, 0, 0);
  keypoints[get('FACE_RIGHT_EYE')] =
    point(-get('EYE_SPAN_EAR_SPANS') / 2, get('EYE_FORWARD_EAR_SPANS'), 0);
  keypoints[get('FACE_LEFT_EYE')] =
    point(get('EYE_SPAN_EAR_SPANS') / 2, get('EYE_FORWARD_EAR_SPANS'), 0);
  keypoints[get('FACE_NOSE')] =
    point(0, get('NOSE_FORWARD_EAR_SPANS'), get('NOSE_DROP_EAR_SPANS'));
  keypoints[get('FACE_MOUTH')] = { x: 0, y: 0.3, z: 0 };
  return {
    keypoints,
    mouth: { x: 0, y: 0.3, z: 0 },
    timestampMs: 0,
  };
};
const at = (data, offset, x, y, z) =>
  Math.abs(data[offset] - x) < 1e-6 && Math.abs(data[offset + 1] - y) < 1e-6 &&
  Math.abs(data[offset + 2] - z) < 1e-6;

// A head turned and tilted a little down: the line leaves the mouth
// (0, 2.1, 0) along the pitched planar facing.
const tilted = headFace({ yaw: 0.35, pitch: -0.15 });
// The ear ruler is the WORLD distance between the posed ears (the
// projected span shrinks with the turn); the drawn length is the planar
// facing's magnitude times the full-profile reach — and a FOUND pipe
// draws the full reach unscaled.
const earSpan = Math.hypot(
  tilted.keypoints[get('FACE_LEFT_EAR')].x -
    tilted.keypoints[get('FACE_RIGHT_EAR')].x,
  tilted.keypoints[get('FACE_LEFT_EAR')].y -
    tilted.keypoints[get('FACE_RIGHT_EAR')].y) * 7;
const fullReach = get('NORMAL_LINE_EAR_SPANS') * earSpan;
const drawnAim = update(tilted);
assert.ok(line.isEnabled(), 'A tilted face draws the line');
assert.ok(drawnAim && Math.abs(drawnAim.x) < 1e-9 &&
  Math.abs(drawnAim.y - 2.1) < 1e-9 &&
  Number.isFinite(drawnAim.dirX) &&
  Number.isFinite(drawnAim.dirY),
  'update returns the drawn instrument line (world anchor and direction) ' +
  'for the arms to extend onto');
let positions = line.getVerticesData('position');
const pureNormal = () => {
  positions = line.getVerticesData('position');
  return at(positions, 0, 0, 2.1, 0) &&
    positions.length >= 6 &&
    Number.isFinite(positions[3]) &&
    Number.isFinite(positions[4]);
};
assert.ok(pureNormal(),
  'With no found pipe the line rides the pitched projected normal out of ' +
  'the lips, its length reading the tilt');
const sphereAt = (x, y) => sphere.isEnabled() &&
  Math.abs(sphere.position.x - x) < 1e-6 &&
  Math.abs(sphere.position.y - y) < 1e-6 &&
  Math.abs(sphere.position.z) < 1e-6;
assert.ok(sphereAt(0, 2.1),
  'With no found pipe the sphere sits on the delivered mouth: the lips');
assert.ok(Math.abs(sphere.scaling.x -
  get('CONTACT_SPHERE_EAR_SPANS') * earSpan) < 1e-6,
  'The contact sphere is sized on the ear ruler');

// NO PIPE REFINEMENT: update uses only the delivered mouth and face normal.
update(tilted, []);
positions = line.getVerticesData('position');
assert.ok(pureNormal() && sphereAt(0, 2.1),
  'Without pipe refinement the geometric prior stands');

// THE FOLLOWED TUBE MOVES THE LINE: the tube follower's measured contact
// slides the anchor — and the contact sphere, seeking the mouthpiece —
// along the lip column, its angle pivots the line onto the tube, and
// without a grip the line draws the FULL reach, unscaled by the tilt.
const pipeAim = { anchor: { x: 0, y: 0.26, z: 0 }, dirX: 1, dirY: 0,
  reachEarSpans: 1.2, coasted: false };
const pipeLine = update(tilted, [], pipeAim);
positions = line.getVerticesData('position');
assert.ok(pipeLine && Math.abs(pipeLine.x) < 1e-9 &&
  Math.abs(pipeLine.y - 0.26 * 7) < 1e-9 &&
  Math.abs(pipeLine.dirX - 1) < 1e-9 && Math.abs(pipeLine.dirY) < 1e-9,
  'The followed tube moves the aim onto the measured contact and angle');
assert.ok(at(positions, 0, 0, 0.26 * 7, 0) &&
  Math.abs(positions[3] - fullReach) < 1e-6 &&
  Math.abs(positions[4] - 0.26 * 7) < 1e-6,
  'The line leaves the measured contact along the tube at the full reach');
assert.ok(sphereAt(0, 0.26 * 7),
  'The contact sphere seeks the mouthpiece on the measured contact');
update(tilted, []);
assert.ok(pureNormal() && sphereAt(0, 2.1),
  'The tube standing down returns the line to the geometric prior');

// THE LINE RUNS OUT TO THE GRIPPING HAND: the hand never steers the
// anchor or the angle — it only ENDS the line at the gripping palm's
// projection onto the drawn direction. A palm half an image out along the
// aim from the mouth (past the foot floor) ends the line exactly there.
const seenArm = (palm, handConfidence = 0.9, coasted = false) => {
  const pose = {
    side: 'left', shoulder: palm, elbow: palm, wrist: palm, palm,
    timestampMs: 0, handConfidence,
  };
  if (coasted) pose.coasted = true;
  return pose;
};
const currentAim = update(tilted, [seenArm({
  x: 0.5, y: -0.2, z: 0,
})]);
const aimX = currentAim?.dirX ?? 1;
const aimY = currentAim?.dirY ?? 0;
const gripPalm = { x: 0.5 * aimX, y: 0.3 + 0.5 * aimY, z: 0 };
update(tilted, [seenArm(gripPalm)]);
positions = line.getVerticesData('position');
assert.ok(at(positions, 0, 0, 2.1, 0) &&
  positions.length >= 6 &&
  Number.isFinite(positions[3]) &&
  Number.isFinite(positions[4]),
  'The line follows the face normal out to the gripping hand');
assert.ok(sphereAt(0, 2.1),
  'The grip only ends the line: the anchor stays on the lips');
// An off-line palm ends the line at its PROJECTION: the angle never
// moves.
update(tilted, [seenArm({
  x: gripPalm.x - 0.2 * aimY, y: gripPalm.y + 0.2 * aimX, z: 0,
})]);
positions = line.getVerticesData('position');
assert.ok(at(positions, 0, 0, 2.1, 0) &&
  positions.length >= 6 &&
  Number.isFinite(positions[3]) &&
  Number.isFinite(positions[4]),
  'An off-line palm only projects onto the line');
// An OBSCURED grip still ends the line: the side is remembered and the
// coasted arm's landmark-placed palm keeps the length.
update(tilted, [seenArm(gripPalm, 0.9, true)]);
positions = line.getVerticesData('position');
assert.ok(at(positions, 3, gripPalm.x * 7, gripPalm.y * 7, 0),
  'An obscured (coasted) grip still ends the line at its palm');
// A palm behind the anchor cannot end the line: the tilt length stands.
update(tilted, [seenArm({ x: -0.5 * aimX, y: 0.3 - 0.5 * aimY, z: 0 })]);
assert.ok(pureNormal(), 'A palm behind the anchor leaves the tilt length');
// reset() forgets the remembered side (camera stop): a coasted arm alone
// no longer ends the line.
vm.runInContext('view.reset()', context);
update(tilted, [seenArm(gripPalm, 0.9, true)]);
assert.ok(pureNormal(),
  'reset() forgets the side: an obscured arm alone no longer ends the line');

// A FRONTAL face (the nose tip hanging its anatomical drop below the ear
// midpoint): the true facing points at the camera and would leave
// nothing to draw — the built-in downward pitch keeps a small face-down
// stub (planar magnitude sin(pitch)).
update(headFace({}));
positions = line.getVerticesData('position');
assert.ok(line.isEnabled() && at(positions, 0, 0, 2.1, 0),
  'A frontal face keeps the small pitched-down stub');
// An UP-TILTED head clamps under the never-up ceiling (faceNormal in
// bodyPose.ts): the line keeps drawing, and the stub still points DOWN
// the screen — never above the lips.
update(headFace({ pitch: 0.2 }));
positions = line.getVerticesData('position');
assert.ok(line.isEnabled() && at(positions, 0, 0, 2.1, 0) &&
  positions.length >= 6 && positions[4] < 2.1,
  'An up-tilted face keeps drawing and never aims the line above the lips');

// THE STEADIED FACING: stationary jitter never moves the drawn line — a
// slack cone holds the direction exactly still — while a real turn
// passes through within frames. The jitter pose moves only the nose and
// eyes (pitch leaves the ears, so the ear ruler and the anchor hold
// too), well inside the slack cone.
vm.runInContext('view.reset()', context);
update(tilted);
positions = line.getVerticesData('position');
const heldTipX = positions[3];
const heldTipY = positions[4];
update(headFace({ yaw: 0.35, pitch: -0.13 }));
positions = line.getVerticesData('position');
assert.ok(Math.abs(positions[3] - heldTipX) < 1e-12 &&
  Math.abs(positions[4] - heldTipY) < 1e-12,
  'Jitter inside the slack cone leaves the drawn line exactly still');
update(headFace({ yaw: 1.2, pitch: -0.15 }));
positions = line.getVerticesData('position');
assert.ok(Math.abs(positions[3] - heldTipX) > 1e-3 ||
  Math.abs(positions[4] - heldTipY) > 1e-3,
  'A real head turn moves the line through the slack');

// Hiding: no face, a degenerate ear span, or merged eyes (no normal).
assert.ok(sphere.isEnabled(), 'The contact sphere shows whenever the line does');
assert.equal(update(null), null,
  'A hidden line returns no instrument line for the arms');
assert.ok(!line.isEnabled(), 'No face hides the line');
assert.ok(!sphere.isEnabled(), 'No face hides the contact sphere too');
const pinched = tilted.keypoints.slice();
pinched[get('FACE_LEFT_EAR')] = pinched[get('FACE_RIGHT_EAR')];
update({ ...tilted, keypoints: pinched });
assert.ok(!line.isEnabled() && !sphere.isEnabled(),
  'A degenerate ear span has no ruler: hidden, sphere too');
// Merged eyes CANNOT hide the line: the eye pair only corroborates the
// recovery, so a profile's collapsing eye span keeps drawing.
const eyeless = tilted.keypoints.slice();
eyeless[get('FACE_LEFT_EYE')] = eyeless[get('FACE_RIGHT_EYE')];
update({ ...tilted, keypoints: eyeless });
assert.ok(line.isEnabled(),
  'Merged eyes still draw: the eye pair only corroborates the facing');

scene.dispose();
engine.dispose();
console.log('Face-normal line checks passed: the magenta line leaves the ' +
  'delivered mouth (the calibrated lips) along the pitched projected ' +
  'facing (recovered from the rigid five-landmark template, clamped ' +
  'never to aim above the lips, and steadied ' +
  'in the line — jitter inside the slack cone draws exactly still, a ' +
  'real turn passes; merged eyes only corroborate, so they still draw; its ' +
  'length reading the tilt, a frontal face keeping the ' +
  'small pitched-down stub), no hand ever ' +
  'steering the anchor or the angle, the followed tube alone moving ' +
  'them (fed the mouth, the gripping palm when one is locatable — null ' +
  'otherwise — the prior, the lip column, and the ear ruler; its found ' +
  'contact moving the line start and the ear-ruler-sized sphere onto the ' +
  'pipe and the line drawing the full reach along the found angle; a null ' +
  'finding leaving the prior), the gripping hand only ENDING the line at ' +
  'its palm\'s projection (the side remembered while the hand is ' +
  'obscured, a behind-the-anchor palm ignored, reset() forgetting it), ' +
  'the refined direction flowing into the instrument ' +
  'line the arms extend onto, the removed instrument drawing staying ' +
  'gone, and the line hiding without a face, a usable ear span, or a face ' +
  'normal.');
