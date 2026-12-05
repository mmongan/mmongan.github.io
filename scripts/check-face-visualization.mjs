// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the traced face: pure line work, no dots — the drawn
// face is the tracked CONTOURS themselves (face oval, both eye outlines,
// the lips rings) plus a nose bridge between the tracked eye centres and
// the tracked nose tip with a base bar, every vertex equal to its tracked
// contour point so the face lies ON the camera image; the line systems are
// built from the contours' ring sizes (rebuilt when the sizes change),
// shown with a face and hidden without one, without contours, or on a
// degenerate ear span. NullEngine and synthetic FacePose frames — no
// webcam, no models.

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

const root = scene.transformNodes.find(node => node.name === 'faceDetection');
assert.ok(root, 'The face has its root node');
assert.ok(!root.isEnabled(), 'It starts hidden');
assert.ok(!scene.meshes.some(mesh => mesh.name.startsWith('face')),
  'The line systems are built lazily from the first contours');

const update = (value, aspect = 1) => {
  context.faceValue = value;
  vm.runInContext(`face.update(faceValue, ${aspect})`, context);
};
const findMesh = name => scene.meshes.find(mesh => mesh.name === name);
const world = point => [point.x * VIEW_HEIGHT, point.y * VIEW_HEIGHT];

// A ring of synthetic contour points around a centre.
const ring = (cx, cy, radius, count) =>
  Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return {
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
      z: 0,
    };
  });
const contours = {
  oval: ring(0, 0.2, 0.12, 8),
  rightEye: ring(-0.04, 0.22, 0.02, 4),
  leftEye: ring(0.04, 0.22, 0.02, 4),
  lips: [ring(0, 0.14, 0.03, 4), ring(0, 0.14, 0.015, 4)],
};
const facePose = {
  keypoints: [
    { x: -0.04, y: 0.22, z: 0 }, // right eye (iris centre)
    { x: 0.04, y: 0.22, z: 0 },  // left eye
    { x: 0, y: 0.19, z: 0 },     // nose tip
    { x: 0, y: 0.14, z: 0 },     // mouth
    { x: -0.1, y: 0.2, z: 0 },   // right ear
    { x: 0.1, y: 0.2, z: 0 },    // left ear
  ],
  contours,
  mouth: { x: 0, y: 0.14, z: 0 },
  timestampMs: 0,
};

update(facePose);
assert.ok(root.isEnabled(), 'A face with contours shows the traced face');
const features = findMesh('faceFeatures');
const mouthLine = findMesh('faceMouth');
assert.ok(features && mouthLine,
  'The traced face has its feature and lips line systems');
assert.ok(!scene.meshes.some(mesh => mesh.name.startsWith('faceKeypoint')) &&
  !scene.meshes.some(mesh => mesh.name === 'faceMouthAnchor'),
  'No dots: the face is pure line work');

// THE DRAWN FACE IS THE TRACKED CONTOURS: every ring vertex equals its
// contour point (closed back onto the first), so the face lies ON the
// image. Features vertex layout: oval (9), right eye (5), left eye (5),
// nose bridge (2), nose base (2).
const positions = features.getVerticesData(VertexBuffer.PositionKind);
assert.equal(positions.length / 3, 9 + 5 + 5 + 2 + 2,
  'The feature topology follows the contour ring sizes');
const assertRing = (vertices, firstPoint, contourRing, label) => {
  for (let index = 0; index <= contourRing.length; index++) {
    const expected = world(contourRing[index % contourRing.length]);
    const at = (firstPoint + index) * 3;
    assert.ok(Math.abs(vertices[at] - expected[0]) < 1e-6 &&
      Math.abs(vertices[at + 1] - expected[1]) < 1e-6,
      `${label} traces its tracked contour ring, closed`);
  }
};
assertRing(positions, 0, contours.oval, 'The face oval');
assertRing(positions, 9, contours.rightEye, 'The right eye');
assertRing(positions, 14, contours.leftEye, 'The left eye');
// The nose: bridge from between the tracked eye centres to the tracked
// nose tip, base bar across the tip along the ear line (span 1.4 world).
const bridgeAt = (9 + 5 + 5) * 3;
assert.ok(Math.abs(positions[bridgeAt]) < 1e-6 &&
  Math.abs(positions[bridgeAt + 1] - 0.22 * VIEW_HEIGHT) < 1e-6,
  'The nose bridge starts between the tracked eye centres');
assert.ok(Math.abs(positions[bridgeAt + 3]) < 1e-6 &&
  Math.abs(positions[bridgeAt + 4] - 0.19 * VIEW_HEIGHT) < 1e-6,
  'The nose bridge ends on the tracked nose tip');
const NOSE_BASE = vm.runInContext('NOSE_BASE', context);
const baseAt = bridgeAt + 6;
const baseHalf = 0.2 * VIEW_HEIGHT * NOSE_BASE;
assert.ok(Math.abs(positions[baseAt] - -baseHalf) < 1e-6 &&
  Math.abs(positions[baseAt + 1] - 0.19 * VIEW_HEIGHT) < 1e-6 &&
  Math.abs(positions[baseAt + 3] - baseHalf) < 1e-6,
  'The nose base bar spans the tip along the ear line, ear-span sized');
// The lips: both rings traced and closed in the coral system.
const lips = mouthLine.getVerticesData(VertexBuffer.PositionKind);
assert.equal(lips.length / 3, 5 + 5, 'The lips topology follows both rings');
assertRing(lips, 0, contours.lips[0], 'The outer lip');
assertRing(lips, 5, contours.lips[1], 'The inner lip');

// The face FOLLOWS the tracked contours: moved contours move the vertices
// to exactly the new tracked positions (no seats, no clamps, no lag here).
const shifted = {
  ...facePose,
  contours: {
    ...contours,
    lips: [ring(0.02, 0.13, 0.03, 4), ring(0.02, 0.13, 0.015, 4)],
  },
};
update(shifted);
const movedLips = findMesh('faceMouth').getVerticesData(VertexBuffer.PositionKind);
assertRing(movedLips, 0, shifted.contours.lips[0], 'The moved outer lip');

// Changed ring sizes REBUILD the systems to the new topology.
update({
  ...facePose,
  contours: { ...contours, oval: ring(0, 0.2, 0.12, 12) },
});
const rebuilt = findMesh('faceFeatures').getVerticesData(VertexBuffer.PositionKind);
assert.equal(rebuilt.length / 3, 13 + 5 + 5 + 2 + 2,
  'A changed oval ring size rebuilds the feature topology');

// Hidden without a face, without contours, and on a degenerate ear span.
update(null);
assert.ok(!root.isEnabled(), 'No face, no features');
update({ ...facePose, contours: { ...contours, oval: [] } });
assert.ok(!root.isEnabled(), 'A missing contour hides the face');
update({
  ...facePose,
  keypoints: facePose.keypoints.map((point, index) =>
    index >= 4 ? { x: 0, y: 0.2, z: 0 } : point),
});
assert.ok(!root.isEnabled(), 'A degenerate ear span hides the face');

scene.dispose();
engine.dispose();
console.log('Face visualization checks passed: the drawn face IS the tracked contours — ' +
  'face oval, both eye outlines, and the lips rings traced vertex-for-vertex (closed), ' +
  'plus a nose bridge from the tracked eye centres to the tracked nose tip with an ' +
  'ear-span-sized base bar — line systems built from the contour ring sizes and ' +
  'rebuilt when they change, following moved contours exactly, shown with a face and ' +
  'hidden without one, without contours, or on a degenerate ear span.');
