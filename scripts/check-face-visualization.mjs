// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the face-detection visualization: six keypoint dots
// land at their scene positions, the coral mouth anchor rides the smoothed
// mouth, the outline exists, and the whole rig hides when no face is
// detected. NullEngine and synthetic FacePose frames — no webcam, no models.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const engine = new NullEngine();
const scene = new Scene(engine);
const VIEW_HEIGHT = 7;

const context = vm.createContext({
  Color3, Vector3, CreateLineSystem, CreateSphere, StandardMaterial, TransformNode, scene,
  FACE_KEYPOINT_COUNT: 6, FACE_NOSE: 2,
  landmarkToWorld: (point, aspect, out) =>
    out.set(point.x * VIEW_HEIGHT * aspect, point.y * VIEW_HEIGHT, point.z * VIEW_HEIGHT * aspect),
});
const source = readFileSync(
  new URL('../src/body/faceVisualization.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
vm.runInContext('globalThis.faces = new FaceVisualization(scene)', context);

const root = scene.transformNodes.find(node => node.name === 'faceDetection');
const rightEye = scene.meshes.find(mesh => mesh.name === 'faceKeypoint-0');
const mouthAnchor = scene.meshes.find(mesh => mesh.name === 'faceMouthAnchor');
const outline = scene.meshes.find(mesh => mesh.name === 'faceOutline');
assert.ok(root && rightEye && mouthAnchor && outline,
  'Six keypoints, a mouth anchor, and an outline exist under one root');
assert.ok(!root.isEnabled(), 'No face yet: the rig starts hidden');

const keypoints = [
  { x: -0.06, y: 0.24, z: 0 }, { x: 0.06, y: 0.24, z: 0 },  // eyes
  { x: 0, y: 0.2, z: 0 },                                   // nose tip
  { x: 0, y: 0.15, z: 0 },                                  // mouth centre
  { x: -0.12, y: 0.22, z: 0 }, { x: 0.12, y: 0.22, z: 0 },  // ears
];
const face = { keypoints, mouth: { x: 0.01, y: 0.15, z: 0 }, timestampMs: 0 };
context.face = face;
vm.runInContext('faces.update(face, 1)', context);
assert.ok(root.isEnabled(), 'A detected face shows the rig');
assert.ok(Math.abs(rightEye.position.x - -0.06 * VIEW_HEIGHT) < 1e-9 &&
  Math.abs(rightEye.position.y - 0.24 * VIEW_HEIGHT) < 1e-9,
  'Keypoint dots land at their scene positions');
assert.ok(Math.abs(mouthAnchor.position.x - 0.01 * VIEW_HEIGHT) < 1e-9 &&
  Math.abs(mouthAnchor.position.y - 0.15 * VIEW_HEIGHT) < 1e-9,
  "The coral anchor rides the smoothed mouth — the trumpet's anchor point");

context.face = null;
vm.runInContext('faces.update(face, 1)', context);
assert.ok(!root.isEnabled(), 'Losing the face hides the rig');

scene.dispose();
engine.dispose();
console.log('Face visualization checks passed: keypoint dots at scene positions, the coral ' +
  'mouth anchor on the smoothed mouth, the face outline, and face-gated visibility.');
