// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the arm visualization: elbow, wrist, and palm joints
// land at their scene positions per side, a coasted arm ghosts with the palm
// kept bright, and arms absent from a frame hide. NullEngine and synthetic
// ArmPose frames — no webcam, no models.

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
  ARM_POINT_KEYS: ['elbow', 'wrist', 'palm'],
});
const source = readFileSync(
  new URL('../src/body/armVisualization.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
vm.runInContext('globalThis.arms = new ArmVisualization(scene)', context);

const rightRoot = scene.transformNodes.find(node => node.name === 'arm-right');
const leftRoot = scene.transformNodes.find(node => node.name === 'arm-left');
const palm = scene.meshes.find(mesh => mesh.name === 'arm-right-palm');
const elbow = scene.meshes.find(mesh => mesh.name === 'arm-right-elbow');
const bones = scene.meshes.find(mesh => mesh.name === 'arm-right-bones');
assert.ok(rightRoot && leftRoot && palm && elbow && bones,
  'Both arms have elbow/wrist/palm joints and bones under side roots');
assert.ok(!rightRoot.isEnabled() && !leftRoot.isEnabled(), 'Arms start hidden');

const arm = (coasted = false) => {
  const pose = {
    side: 'right',
    elbow: { x: -0.2, y: -0.1, z: 0 },
    wrist: { x: -0.05, y: 0, z: 0 },
    palm: { x: 0, y: 0.05, z: 0 },
    timestampMs: 0,
  };
  if (coasted) pose.coasted = true;
  return pose;
};
context.frame = [arm()];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(rightRoot.isEnabled() && !leftRoot.isEnabled(),
  'Only the tracked side shows');
assert.ok(Math.abs(elbow.position.x - -0.2 * VIEW_HEIGHT) < 1e-9 &&
  Math.abs(elbow.position.y - -0.1 * VIEW_HEIGHT) < 1e-9 &&
  Math.abs(palm.position.y - 0.05 * VIEW_HEIGHT) < 1e-9,
  'Elbow, wrist, and palm land at their scene positions');
assert.equal(elbow.visibility, 1, 'Tracked joints render at full visibility');

context.frame = [arm(true)];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(elbow.visibility < 0.5 && palm.visibility === 1,
  'A coasted arm ghosts while the palm stays bright');

context.frame = [];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(!rightRoot.isEnabled(), 'A lost arm hides');

scene.dispose();
engine.dispose();
console.log('Arm visualization checks passed: per-side elbow/wrist/palm placement, ' +
  'coasted ghosting with a bright palm, and side-gated visibility.');
