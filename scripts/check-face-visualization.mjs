// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the stylized face: pure line work, no dots — a head
// ellipse through the ears, eye circles, a nose bridge and base, and a
// coral smile arc through the mouth centre — shown with a face, hidden
// without one or on a degenerate ear span. NullEngine and synthetic
// FacePose frames — no webcam, no models.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';

const engine = new NullEngine();
const scene = new Scene(engine);
const VIEW_HEIGHT = 7;

const context = vm.createContext({
  Color3, Vector3, CreateLineSystem, TransformNode, scene,
  FACE_KEYPOINT_COUNT: 6,
  FACE_NOSE: 2,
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

const root = scene.transformNodes.find(node => node.name === 'faceDetection');
const features = scene.meshes.find(mesh => mesh.name === 'faceFeatures');
const mouthLine = scene.meshes.find(mesh => mesh.name === 'faceMouth');
assert.ok(root && features && mouthLine,
  'The stylized face has its feature and mouth line systems');
assert.ok(!root.isEnabled(), 'It starts hidden');
assert.ok(!scene.meshes.some(mesh => mesh.name.startsWith('faceKeypoint')) &&
  !scene.meshes.some(mesh => mesh.name === 'faceMouthAnchor'),
  'No dots: the face is pure line work');

const update = (value, aspect = 1) => {
  context.faceValue = value;
  vm.runInContext(`face.update(faceValue, ${aspect})`, context);
};
// Eyes, nose, mouth, ears — ear span 0.2 normalized → 1.4 world.
const facePose = {
  keypoints: [
    { x: -0.04, y: 0.22, z: 0 }, // right eye
    { x: 0.04, y: 0.22, z: 0 },  // left eye
    { x: 0, y: 0.19, z: 0 },     // nose
    { x: 0, y: 0.14, z: 0 },     // mouth
    { x: -0.1, y: 0.2, z: 0 },   // right ear
    { x: 0.1, y: 0.2, z: 0 },    // left ear
  ],
  mouth: { x: 0, y: 0.14, z: 0 },
  timestampMs: 0,
};

update(facePose);
assert.ok(root.isEnabled(), 'A face shows the stylized features');
// The head ellipse spans HEAD_WIDTH of the 1.4-unit ear span either side of
// the ear midpoint (x = 0): the widest feature vertices sit there.
const positions = features.getVerticesData(VertexBuffer.PositionKind);
let maxX = -Infinity;
let minX = Infinity;
for (let index = 0; index < positions.length; index += 3) {
  maxX = Math.max(maxX, positions[index]);
  minX = Math.min(minX, positions[index]);
}
const HEAD_WIDTH = vm.runInContext('HEAD_WIDTH', context);
assert.ok(Math.abs(maxX - 1.4 * HEAD_WIDTH) < 1e-6 &&
  Math.abs(minX - -1.4 * HEAD_WIDTH) < 1e-6,
  'The head ellipse tracks the ear span');
// The smile's centre vertex sits exactly on the mouth centre.
const smile = mouthLine.getVerticesData(VertexBuffer.PositionKind);
const middle = (smile.length / 3 - 1) / 2 * 3;
assert.ok(Math.abs(smile[middle]) < 1e-6 &&
  Math.abs(smile[middle + 1] - 0.14 * VIEW_HEIGHT) < 1e-6,
  'The smile arc passes through the mouth centre');

// Hidden without a face, and on a degenerate ear span.
update(null);
assert.ok(!root.isEnabled(), 'No face, no features');
update({
  ...facePose,
  keypoints: facePose.keypoints.map((point, index) =>
    index >= 4 ? { x: 0, y: 0.2, z: 0 } : point),
});
assert.ok(!root.isEnabled(), 'A degenerate ear span hides the face');

scene.dispose();
engine.dispose();
console.log('Face visualization checks passed: stylized pure-line features — head ellipse ' +
  'on the ear span, eye circles, nose bridge and base, and the smile arc through the ' +
  'mouth — shown with a face and hidden without one or on a degenerate ear span.');
