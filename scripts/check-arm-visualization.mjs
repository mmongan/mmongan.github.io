// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the arm visualization: visuals exist for BOTH sides
// (which arms appear is the caller's policy — the app passes every
// remembered arm); the whole figure is PURE LINE WORK — no joint spheres
// anywhere; a full 21-landmark hand renders; a coasted arm ghosts its
// lines; an arm absent from the frame hides. NullEngine and synthetic
// ArmPose frames — no webcam, no models.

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

const engine = new NullEngine();
const scene = new Scene(engine);

const context = vm.createContext({
  Color3, Vector3, CreateLineSystem, TransformNode, scene,
  ARM_POINT_KEYS: ['shoulder', 'elbow', 'wrist', 'palm', 'thumb', 'index', 'pinky'],
});
const source = readFileSync(
  new URL('../src/body/armVisualization.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
vm.runInContext('globalThis.arms = new ArmVisualization(scene)', context);

const leftRoot = scene.transformNodes.find(node => node.name === 'arm-left');
const rightRoot = scene.transformNodes.find(node => node.name === 'arm-right');
const bones = scene.meshes.find(mesh => mesh.name === 'arm-left-bones');
assert.ok(leftRoot && bones, 'The left arm has its bone lines under its root');
assert.equal(
  scene.meshes.filter(mesh => mesh.name.startsWith('arm-left')).length, 1,
  'The arm is pure line work: the bones mesh is its only mesh, no spheres');
assert.ok(rightRoot, 'The right arm has a visual too — the caller picks what shows');
assert.ok(!leftRoot.isEnabled() && !rightRoot.isEnabled(), 'Both arms start hidden');

const arm = (side, coasted = false) => {
  const pose = {
    side,
    shoulder: { x: -0.3, y: -0.2, z: 0 },
    elbow: { x: -0.2, y: -0.1, z: 0 },
    wrist: { x: -0.05, y: 0, z: 0 },
    palm: { x: 0, y: 0.05, z: 0 },
    thumb: { x: 0.02, y: 0.08, z: 0 },
    index: { x: 0, y: 0.09, z: 0 },
    pinky: { x: -0.02, y: 0.08, z: 0 },
    timestampMs: 0,
  };
  if (coasted) pose.coasted = true;
  return pose;
};

// Only the poses passed are drawn: one arm in the frame shows one arm.
context.frame = [arm('left')];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(leftRoot.isEnabled() && !rightRoot.isEnabled(),
  'Only the arm in the frame shows');
assert.equal(bones.alpha, 1, 'Tracked arms render their lines at full alpha');

// Switching the frame to the right arm switches the visual.
context.frame = [arm('right')];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(!leftRoot.isEnabled() && rightRoot.isEnabled(),
  'The drawn arm follows the frame, side by side');

// A pose carrying the full 21-landmark tracked hand renders its skeleton.
context.frame = [{
  ...arm('left'),
  hand: Array.from({ length: 21 }, (_, i) => ({ x: i * 0.01, y: 0.05, z: 0 })),
}];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(leftRoot.isEnabled(), 'A full tracked hand renders without error');

context.frame = [arm('left', true)];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(bones.alpha < 0.5, 'A coasted arm ghosts its lines');

context.frame = [];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(!leftRoot.isEnabled() && !rightRoot.isEnabled(),
  'An empty frame hides both arms');

// landmarkToWorld holds every tracked point behind the nearest plane:
// depth toward the camera passes through until NEAREST_Z, then clamps, so
// nothing balloons into the render camera or clips its near plane.
context.out = new Vector3();
vm.runInContext('landmarkToWorld({ x: 0.1, y: 0.2, z: -0.1 }, 2, out)', context);
assert.ok(Math.abs(context.out.x - 0.1 * 14) < 1e-9 &&
  Math.abs(context.out.y - 0.2 * 7) < 1e-9 &&
  Math.abs(context.out.z - -1.4) < 1e-9,
  'A moderate depth maps through untouched');
vm.runInContext('landmarkToWorld({ x: 0.1, y: 0.2, z: -0.9 }, 2, out)', context);
const nearest = vm.runInContext('NEAREST_Z', context);
assert.ok(Math.abs(context.out.z - nearest) < 1e-9 && nearest < 0,
  'Depth toward the camera clamps at the nearest plane');
assert.ok(Math.abs(context.out.x - 0.1 * 14) < 1e-9,
  'The clamp leaves the image position alone');

scene.dispose();
engine.dispose();
console.log('Arm visualization checks passed: visuals for both sides drawn only for the ' +
  'poses passed, pure line work with no joint spheres, full-hand rendering, coasted ' +
  'ghosting, hidden when absent, and world depth held behind the nearest plane.');
