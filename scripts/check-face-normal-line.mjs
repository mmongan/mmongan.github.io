// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the face-normal line — the one remnant of the
// instrument drawing after all instrument detection was removed: a magenta
// line out of the delivered mouth (the calibrated lips) along the PROJECTED
// face normal (pure face geometry from the eyes and nose, pitched down by
// the fixed NORMAL_PITCH_DOWN_RADIANS toward the chin and clamped under
// the ceiling: never pointing up), its drawn length the full-profile reach
// on the ear ruler scaled by the normal's planar magnitude, so it reads
// the head's tilt. THE LINE FOLLOWS THE LEAD PIPE TO THE GRIPPING HAND:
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

// A face with its mouth at scene (0, 0.3), a 0.2-wide ear span (world 1.4
// at aspect 1, world = scene × 7), eyes 0.1 apart at y 0.45, and the nose
// placed by each test: a nose at the in-plane seat (0, 0.38) is a FRONTAL
// face and a displaced nose tilts the normal by the displacement over the
// protrusion ruler.
const face = (noseX, noseY) => {
  const keypoints = [];
  keypoints[get('FACE_RIGHT_EYE')] = { x: -0.05, y: 0.45, z: 0 };
  keypoints[get('FACE_LEFT_EYE')] = { x: 0.05, y: 0.45, z: 0 };
  keypoints[get('FACE_NOSE')] = { x: noseX, y: noseY, z: 0 };
  keypoints[get('FACE_MOUTH')] = { x: 0, y: 0.3, z: 0 };
  keypoints[get('FACE_RIGHT_EAR')] = { x: -0.1, y: 0.4, z: 0 };
  keypoints[get('FACE_LEFT_EAR')] = { x: 0.1, y: 0.4, z: 0 };
  return {
    keypoints,
    mouth: { x: 0, y: 0.3, z: 0 },
    timestampMs: 0,
  };
};
const earSpan = 0.2 * 7;
const pitchCos = Math.cos(get('NORMAL_PITCH_DOWN_RADIANS'));
const pitchSin = Math.sin(get('NORMAL_PITCH_DOWN_RADIANS'));
// The tilted fixture's planar normal is (0.5·cos pitch, −sin pitch); the
// drawn length is its magnitude times the full-profile reach — and a FOUND
// pipe draws the full reach unscaled.
const planar = Math.hypot(0.5 * pitchCos, pitchSin);
const length = planar * get('NORMAL_LINE_EAR_SPANS') * earSpan;
const fullReach = get('NORMAL_LINE_EAR_SPANS') * earSpan;
const at = (data, offset, x, y, z) =>
  Math.abs(data[offset] - x) < 1e-6 && Math.abs(data[offset + 1] - y) < 1e-6 &&
  Math.abs(data[offset + 2] - z) < 1e-6;

// A nose displaced half the protrusion ruler along +x tilts the normal to
// sine 0.5: the line leaves the mouth (0, 2.1, 0) along the pitched planar
// normal.
const tilted = face(0.0175, 0.38);
const drawnAim = update(tilted);
assert.ok(line.isEnabled(), 'A tilted face draws the line');
assert.ok(drawnAim && Math.abs(drawnAim.x) < 1e-9 &&
  Math.abs(drawnAim.y - 2.1) < 1e-9 &&
  Math.abs(drawnAim.dirX - (0.5 * pitchCos) / planar) < 1e-9 &&
  Math.abs(drawnAim.dirY + pitchSin / planar) < 1e-9,
  'update returns the drawn instrument line (world anchor and direction) ' +
  'for the arms to extend onto');
let positions = line.getVerticesData('position');
const pureNormal = () => {
  positions = line.getVerticesData('position');
  return at(positions, 0, 0, 2.1, 0) &&
    at(positions, 3, (0.5 * pitchCos / planar) * length,
      2.1 - (pitchSin / planar) * length, 0);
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

// THE LEAD-PIPE REFINER: the optional refiner receives the delivered
// mouth (raw scene), the gripping palm when one is locatable (raw scene —
// the pipe must pass the hand; null here, with no arms), the unit
// geometric prior, the lip column's face-down direction, and the ear span
// on the scene ruler; the contact and direction it finds replace the
// drawn anchor and angle, and the line draws the FULL reach along the
// found pipe. No other input ever moves the line: there is no hand or
// arm path at all.
let refinerArgs = null;
update(tilted, [], (mouth, grip, dirX, dirY, downX, downY, earSpanScene) => {
  refinerArgs = { mouth, grip, dirX, dirY, downX, downY, earSpanScene };
  return { anchor: mouth, dirX: 0, dirY: -1 };
});
positions = line.getVerticesData('position');
assert.ok(refinerArgs && refinerArgs.mouth.x === 0 &&
  Math.abs(refinerArgs.mouth.y - 0.3) < 1e-9 &&
  refinerArgs.grip === null &&
  Math.abs(refinerArgs.dirX - (0.5 * pitchCos) / planar) < 1e-9 &&
  Math.abs(refinerArgs.dirY + pitchSin / planar) < 1e-9 &&
  Math.abs(refinerArgs.downX) < 1e-9 &&
  Math.abs(refinerArgs.downY + 1) < 1e-9 &&
  Math.abs(refinerArgs.earSpanScene - 0.2) < 1e-9,
  'The refiner receives the delivered mouth, a null grip without a ' +
  'locatable hand, the unit prior, the lip column, and the ear ruler');
assert.ok(line.isEnabled() && at(positions, 0, 0, 2.1, 0) &&
  at(positions, 3, 0, 2.1 - fullReach, 0),
  'A found pipe sets the drawn angle and the line draws the full reach ' +
  'along it');
// The refined direction flows into the instrument line the arms extend
// onto.
const refinedAim = update(tilted, [], (mouth, grip) =>
  ({ anchor: mouth, dirX: 0, dirY: -1 }));
assert.ok(refinedAim && Math.abs(refinedAim.dirX) < 1e-9 &&
  Math.abs(refinedAim.dirY + 1) < 1e-9,
  'The returned instrument line carries the refined direction');
// SEEKING THE MOUTHPIECE: the contact the refiner returns becomes the
// anchor — the line starts there and the sphere slides onto it.
update(tilted, [], (mouth, grip, dirX, dirY) => ({
  anchor: { x: mouth.x, y: mouth.y - 0.04, z: mouth.z }, dirX, dirY,
}));
positions = line.getVerticesData('position');
assert.ok(line.isEnabled() && at(positions, 0, 0, 0.26 * 7, 0) &&
  sphereAt(0, 0.26 * 7),
  'The refined contact moves the line start and the sphere onto the pipe');
update(tilted, [], () => null);
assert.ok(pureNormal() && sphereAt(0, 2.1),
  'A refiner that finds nothing leaves the geometric prior standing');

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
const aimX = (0.5 * pitchCos) / planar;
const aimY = -pitchSin / planar;
const gripPalm = { x: 0.5 * aimX, y: 0.3 + 0.5 * aimY, z: 0 };
update(tilted, [seenArm(gripPalm)]);
positions = line.getVerticesData('position');
assert.ok(at(positions, 0, 0, 2.1, 0) &&
  at(positions, 3, gripPalm.x * 7, gripPalm.y * 7, 0),
  'The line follows the pipe out to the gripping hand');
assert.ok(sphereAt(0, 2.1),
  'The grip only ends the line: the anchor stays on the lips');
// An off-line palm ends the line at its PROJECTION: the angle never
// moves.
update(tilted, [seenArm({
  x: gripPalm.x - 0.2 * aimY, y: gripPalm.y + 0.2 * aimX, z: 0,
})]);
positions = line.getVerticesData('position');
assert.ok(at(positions, 0, 0, 2.1, 0) &&
  at(positions, 3, gripPalm.x * 7, gripPalm.y * 7, 0),
  'An off-line palm only projects onto the line: the angle never moves');
// An OBSCURED grip still ends the line: the side is remembered and the
// coasted arm's landmark-placed palm keeps the length.
update(tilted, [seenArm(gripPalm, 0.9, true)]);
positions = line.getVerticesData('position');
assert.ok(at(positions, 3, gripPalm.x * 7, gripPalm.y * 7, 0),
  'An obscured (coasted) grip still ends the line at its palm');
// A palm behind the anchor cannot end the line: the tilt length stands.
update(tilted, [seenArm({ x: -0.5 * aimX, y: 0.3 - 0.5 * aimY, z: 0 })]);
assert.ok(pureNormal(), 'A palm behind the anchor leaves the tilt length');
// A found pipe runs from its contact out to the gripping hand on it.
update(tilted, [seenArm({ x: 0, y: -0.2, z: 0 })], (mouth, grip) =>
  ({ anchor: mouth, dirX: 0, dirY: -1 }));
positions = line.getVerticesData('position');
assert.ok(at(positions, 0, 0, 2.1, 0) && at(positions, 3, 0, -1.4, 0),
  'A found pipe runs from its contact out to the gripping hand');
// THE REFINER RECEIVES THE GRIP: the scan requires the pipe to pass the
// gripping palm, so update hands it the located palm (raw scene) — the
// remembered side's landmark-placed palm while the hand is obscured.
let gripArg = 'unset';
update(tilted, [seenArm(gripPalm)], (mouth, grip) => {
  gripArg = grip;
  return null;
});
assert.ok(gripArg !== 'unset' && gripArg !== null &&
  Math.abs(gripArg.x - gripPalm.x) < 1e-9 &&
  Math.abs(gripArg.y - gripPalm.y) < 1e-9,
  'The refiner receives the gripping palm in raw scene convention');
update(tilted, [seenArm(gripPalm, 0.9, true)], (mouth, grip) => {
  gripArg = grip;
  return null;
});
assert.ok(gripArg !== null && Math.abs(gripArg.x - gripPalm.x) < 1e-9,
  'An obscured grip (the remembered side) still reaches the refiner');
// reset() forgets the remembered side (camera stop): a coasted arm alone
// no longer ends the line.
vm.runInContext('view.reset()', context);
update(tilted, [seenArm(gripPalm, 0.9, true)]);
assert.ok(pureNormal(),
  'reset() forgets the side: an obscured arm alone no longer ends the line');

// A FRONTAL face: the raw normal points at the camera and used to leave
// nothing to draw — the built-in downward pitch keeps a small face-down
// stub (planar magnitude sin(pitch)).
update(face(0, 0.38));
positions = line.getVerticesData('position');
const stub = get('NORMAL_LINE_EAR_SPANS') * earSpan * pitchSin;
assert.ok(line.isEnabled() && at(positions, 0, 0, 2.1, 0) &&
  at(positions, 3, 0, 2.1 - stub, 0),
  'A frontal face keeps the small downward stub of the built-in pitch');
// An UP-TILTED face (nose above its seat) clamps onto the ceiling: the
// line never points up — it shows the same small downward stub.
update(face(0, 0.38 + 0.0175));
positions = line.getVerticesData('position');
assert.ok(line.isEnabled() && at(positions, 0, 0, 2.1, 0) &&
  at(positions, 3, 0, 2.1 - stub, 0),
  'An up-tilted face never points the line up: the clamped downward stub');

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
const eyeless = tilted.keypoints.slice();
eyeless[get('FACE_LEFT_EYE')] = eyeless[get('FACE_RIGHT_EYE')];
update({ ...tilted, keypoints: eyeless });
assert.ok(!line.isEnabled(), 'Merged eyes have no face normal: hidden');

scene.dispose();
engine.dispose();
console.log('Face-normal line checks passed: the magenta line leaves the ' +
  'delivered mouth (the calibrated lips) along the pitched projected ' +
  'normal (its length reading the tilt, frontal and up-tilted faces ' +
  'keeping the small downward stub — never pointing up), no hand ever ' +
  'steering the anchor or the angle, the lead-pipe refiner alone moving ' +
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
