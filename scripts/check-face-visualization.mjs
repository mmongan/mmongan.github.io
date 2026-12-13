// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the drawn face: pure line work from the POSE
// MODEL'S five face keypoints alone (the face mesh and its traced contours
// were removed with the face landmarker) — a nose bridge from between the
// tracked eye centres down to the tracked nose tip, with an ear-span-sized
// base bar across the tip along the ear line; one fixed-topology line
// system created once and reposed per frame, shown with a face and hidden
// without one or on a degenerate ear span. NullEngine and synthetic
// FacePose frames — no webcam, no models.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';

const engine = new NullEngine();
const scene = new Scene(engine);
const VIEW_HEIGHT = 7;

const context = vm.createContext({
  Color3, Vector3, CreateLineSystem, scene,
  FACE_KEYPOINT_COUNT: 6,
  FACE_RIGHT_EYE: 0,
  FACE_LEFT_EYE: 1,
  FACE_NOSE: 2,
  FACE_MOUTH: 3,
  FACE_RIGHT_EAR: 4,
  FACE_LEFT_EAR: 5,
  landmarkToWorld: (point, aspect, out) =>
    out.set(point.x * VIEW_HEIGHT * aspect, point.y * VIEW_HEIGHT,
      Math.max(point.z * VIEW_HEIGHT * aspect, -VIEW_HEIGHT / 2)),
});
const source = readFileSync(
  new URL('../src/body/faceVisualization.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
vm.runInContext('globalThis.face = new FaceVisualization(scene)', context);

const features = scene.meshes.find(mesh => mesh.name === 'faceFeatures');
assert.ok(features, 'The face glyph line system exists');
assert.ok(!features.isEnabled(), 'It starts hidden');
assert.ok(!scene.meshes.some(mesh => mesh.name === 'faceMouth'),
  'The traced lips went with the face mesh: no coral line system');
assert.ok(!scene.meshes.some(mesh => mesh.name.startsWith('faceKeypoint')),
  'No dots: the face is pure line work');

const update = (value, aspect = 1) => {
  context.faceValue = value;
  vm.runInContext(`face.update(faceValue, ${aspect})`, context);
};

const facePose = {
  keypoints: [
    { x: -0.04, y: 0.22, z: 0 }, // right eye
    { x: 0.04, y: 0.22, z: 0 },  // left eye
    { x: 0, y: 0.19, z: 0 },     // nose tip
    { x: 0, y: 0.14, z: 0 },     // mouth (calculated)
    { x: -0.1, y: 0.2, z: 0 },   // right ear
    { x: 0.1, y: 0.2, z: 0 },    // left ear
  ],
  mouth: { x: 0, y: 0.14, z: 0 },
  timestampMs: 0,
};

update(facePose);
assert.ok(features.isEnabled(), 'A tracked face shows the glyph');
// Topology: the bridge (2 points) and the base bar (2 points), fixed.
const positions = features.getVerticesData(VertexBuffer.PositionKind);
assert.equal(positions.length / 3, 2 + 2,
  'The glyph is the bridge and the base bar, nothing else');
// The bridge runs from between the tracked eye centres to the nose tip.
assert.ok(Math.abs(positions[0]) < 1e-6 &&
  Math.abs(positions[1] - 0.22 * VIEW_HEIGHT) < 1e-6,
  'The nose bridge starts between the tracked eye centres');
assert.ok(Math.abs(positions[3]) < 1e-6 &&
  Math.abs(positions[4] - 0.19 * VIEW_HEIGHT) < 1e-6,
  'The nose bridge ends on the tracked nose tip');
// The base bar crosses the tip along the ear line, ear-span sized.
const NOSE_BASE = vm.runInContext('NOSE_BASE', context);
const baseHalf = 0.2 * VIEW_HEIGHT * NOSE_BASE;
assert.ok(Math.abs(positions[6] - -baseHalf) < 1e-6 &&
  Math.abs(positions[7] - 0.19 * VIEW_HEIGHT) < 1e-6 &&
  Math.abs(positions[9] - baseHalf) < 1e-6 &&
  Math.abs(positions[10] - 0.19 * VIEW_HEIGHT) < 1e-6,
  'The nose base bar spans the tip along the ear line, ear-span sized');

// The glyph FOLLOWS the tracked keypoints: a moved nose moves the drawing.
update({
  ...facePose,
  keypoints: facePose.keypoints.map((point, index) =>
    index === 2 ? { x: 0.02, y: 0.18, z: 0 } : point),
});
const moved = features.getVerticesData(VertexBuffer.PositionKind);
assert.ok(Math.abs(moved[3] - 0.02 * VIEW_HEIGHT) < 1e-6 &&
  Math.abs(moved[4] - 0.18 * VIEW_HEIGHT) < 1e-6,
  'The bridge follows the moved nose tip exactly');

// Hidden without a face and on a degenerate ear span.
update(null);
assert.ok(!features.isEnabled(), 'No face, no glyph');
update({
  ...facePose,
  keypoints: facePose.keypoints.map((point, index) =>
    index >= 4 ? { x: 0, y: 0.2, z: 0 } : point),
});
assert.ok(!features.isEnabled(), 'A degenerate ear span hides the glyph');

scene.dispose();
engine.dispose();
console.log('Face visualization checks passed: the face glyph is drawn from the pose ' +
  "model's keypoints alone — a nose bridge from between the tracked eye centres " +
  'to the tracked nose tip with an ear-span-sized base bar — one fixed-topology ' +
  'line system, pure line work with no contours and no dots, following the ' +
  'tracked points exactly, shown with a face and hidden without one or on a ' +
  'degenerate ear span.');
