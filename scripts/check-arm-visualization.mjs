// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the arm visualization: visuals exist for BOTH sides
// (which arms appear is the caller's policy — the app passes every
// remembered arm); the whole figure is PURE LINE WORK — no joint spheres
// anywhere, NO WRIST JOINT (the arm line runs elbow→palm and no drawn
// line touches the wrist), and NO hand or finger drawing at all (the app
// tracks no hands); given the instrument line, each arm EXTENDS past the
// palm along the forearm to its CLOSEST PASSING of it — the crossing when
// ahead within a grip's reach, clamped to that reach when farther, and
// collapsed when the crossing is behind the palm or the arm runs along
// the line; a coasted arm ghosts its lines; an arm absent from the frame
// hides. NullEngine and synthetic ArmPose frames — no webcam, no models.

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

const context = vm.createContext({
  Color3, Vector3, CreateLineSystem, TransformNode, scene,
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

// NO WRIST JOINT: the arm line bends at the elbow and ends at the palm,
// and NO drawn line endpoint sits at the wrist (world = scene × 7 here).
const hasVertexAt = (x, y) => {
  const positions = bones.getVerticesData(VertexBuffer.PositionKind);
  for (let index = 0; index < positions.length; index += 3) {
    if (Math.abs(positions[index] - x) < 1e-5 &&
        Math.abs(positions[index + 1] - y) < 1e-5) {
      return true;
    }
  }
  return false;
};
assert.ok(hasVertexAt(-0.2 * 7, -0.1 * 7), 'The arm line bends at the elbow');
assert.ok(hasVertexAt(0, 0.05 * 7), 'The arm line ends at the palm');
assert.ok(!hasVertexAt(-0.05 * 7, 0),
  'NO WRIST JOINT: no drawn line touches the wrist');

// THE EXTENSION to the instrument line's closest passing. The fixture
// forearm runs elbow (-1.4, -0.7) → palm (0, 0.35) in world: unit
// (0.8, 0.6), length 1.75, so the grip's reach caps at 2.625.
// A face-down instrument line at x = 0.8 crosses one forearm length out:
// the arm extends exactly to the crossing, world (0.8, 0.95).
context.aim = { x: 0.8, y: 5, dirX: 0, dirY: -1 };
vm.runInContext('arms.update(frame, 1, aim)', context);
assert.ok(hasVertexAt(0.8, 0.95),
  'The arm extends past the palm to its crossing with the instrument line');
// A line crossing beyond the grip's reach clamps the extension to the
// reach — the closest the arm can get: world (2.1, 1.925).
context.aim = { x: 4, y: 5, dirX: 0, dirY: -1 };
vm.runInContext('arms.update(frame, 1, aim)', context);
assert.ok(hasVertexAt(2.1, 1.925) && !hasVertexAt(4, 3.35),
  'A crossing beyond the reach clamps the extension to its closest passing');
// A crossing BEHIND the palm never extends: the closest passing is the
// palm itself.
context.aim = { x: -0.8, y: 5, dirX: 0, dirY: -1 };
vm.runInContext('arms.update(frame, 1, aim)', context);
assert.ok(!hasVertexAt(-0.8, -0.25),
  'A crossing behind the palm draws no extension');
// An arm running along the line has no stable closest passing: collapsed.
context.aim = { x: 0.8, y: 5, dirX: 0.8, dirY: 0.6 };
vm.runInContext('arms.update(frame, 1, aim)', context);
assert.ok(!hasVertexAt(2.1, 1.925),
  'An arm along the instrument line draws no extension');
// And with no instrument line at all, the arm still ends at the palm.
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(!hasVertexAt(0.8, 0.95) && hasVertexAt(0, 0.35),
  'No instrument line, no extension: the arm ends at the palm');

// Switching the frame to the right arm switches the visual.
context.frame = [arm('right')];
vm.runInContext('arms.update(frame, 1)', context);
assert.ok(!leftRoot.isEnabled() && rightRoot.isEnabled(),
  'The drawn arm follows the frame, side by side');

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
  'poses passed, pure line work with no joint spheres and NO WRIST JOINT (a ' +
  'shoulder→elbow→palm line, no hand or finger drawing), each arm extended ' +
  'past the palm to its closest passing of the instrument line (the ' +
  'crossing when ahead within the grip\'s reach, clamped when farther, ' +
  'collapsed when behind or along the line, or without a line), coasted ' +
  'ghosting, hidden when absent, and world depth held behind the nearest plane.');
