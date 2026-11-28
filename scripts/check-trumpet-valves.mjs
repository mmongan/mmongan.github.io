// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the trumpet rig: it aligns ONLY to the real trumpet
// detected in the camera image — no body-posed fallback — with the
// mouthpiece rim exactly on the detected mouth, the valve block and finger
// positions at the real horn's proportions along the mouth-to-bell line,
// facing either way, in any in-plane orientation (valve travel perpendicular
// to the pipe), the bell sized from the detected circle, and the body
// wearing the detected finish. NullEngine and synthetic estimates — no
// webcam, no models, no network.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const engine = new NullEngine();
const scene = new Scene(engine);
const VIEW_HEIGHT = 7;

const context = vm.createContext({
  Color3, Quaternion, Vector3, CreateCylinder, StandardMaterial, TransformNode, scene,
  VIEW_HEIGHT,
  landmarkToWorld: (point, aspect, out) =>
    out.set(point.x * VIEW_HEIGHT * aspect, point.y * VIEW_HEIGHT, point.z * VIEW_HEIGHT * aspect),
});
const source = readFileSync(new URL('../src/body/trumpetValves.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
vm.runInContext('globalThis.valves = new TrumpetValves(scene)', context);

const update = (horn = null, mouth = null) => {
  context.horn = horn;
  context.mouth = mouth;
  vm.runInContext('valves.update(1, horn, mouth)', context);
};
const makeHorn = (mouth, axis, overrides = {}) => ({
  bellCenter: { x: mouth.x + axis.x * 0.8, y: mouth.y + axis.y * 0.8, z: 0 },
  axis,
  bellRadius: 0.12,
  mouthToRim: 0.9,
  mouth,
  metal: 'brass',
  facing: axis.x >= 0 ? 'right' : 'left',
  held: false,
  anchor: 'mouth',
  timestampMs: 0,
  ...overrides,
});

const root = scene.transformNodes.find(node => node.name === 'trumpetValves');
const casing1 = scene.meshes.find(mesh => mesh.name === 'trumpetValveCasing-1');
const casing2 = scene.meshes.find(mesh => mesh.name === 'trumpetValveCasing-2');
const casing3 = scene.meshes.find(mesh => mesh.name === 'trumpetValveCasing-3');
const button1 = scene.meshes.find(mesh => mesh.name === 'trumpetValveButton-1');
const flare = scene.meshes.find(mesh => mesh.name === 'trumpetBellFlare');
const mouthpiece = scene.meshes.find(mesh => mesh.name === 'trumpetMouthpiece');
const pipe = scene.meshes.find(mesh => mesh.name === 'trumpetPipe');
assert.ok(root && casing1 && casing2 && casing3 && button1 && flare && mouthpiece && pipe,
  'Three pistons and the horn body exist under one root');

// Image-only alignment: without a detected horn the rig stays hidden.
update();
assert.ok(!root.isEnabled(),
  'Only the detected real trumpet aligns the rig — nothing else shows it');

// A right-facing horn: everything is image-derived.
const unit = (0.9 * VIEW_HEIGHT) / 20.8;
const mouthRight = { x: -0.4, y: 0.1, z: 0 }; // world (-2.8, 0.7)
update(makeHorn(mouthRight, { x: 1, y: 0 }), mouthRight);
assert.ok(root.isEnabled(), 'A detected horn shows the rig');
const blockX = -2.8 + 10.6 * unit;
assert.ok(Math.abs(casing1.position.y - 0.7) < 1e-9 &&
  Math.abs(casing2.position.y - 0.7) < 1e-9 && Math.abs(casing3.position.y - 0.7) < 1e-9,
  'The valves sit on the mouth-to-bell line found in the image');
assert.ok(Math.abs(casing1.position.x - (blockX - unit)) < 1e-6 &&
  Math.abs(casing2.position.x - blockX) < 1e-6 &&
  Math.abs(casing3.position.x - (blockX + unit)) < 1e-6,
  "The valve positions land at the real horn's proportions along the line");
assert.ok(Math.abs(button1.position.x - (blockX - unit)) < 1e-6 &&
  Math.abs(button1.position.y - (0.7 + 0.25 + 0.26 + 0.035)) < 1e-6,
  'The finger positions come from the horn alignment, resting a full travel up');
assert.ok(Math.abs(mouthpiece.position.x - mouthpiece.scaling.y / 2 - -2.8) < 1e-6,
  'The mouthpiece rim touches the detected mouth');
assert.ok(Math.abs(flare.position.x + flare.scaling.y / 2 - (-2.8 + 0.9 * VIEW_HEIGHT)) < 1e-6,
  'The bell rim lands at the measured mouth-to-rim span');
assert.ok(Math.abs(flare.scaling.x - 2 * 0.12 * VIEW_HEIGHT) < 1e-9,
  'The bell circle found in the image sets the bell size');

// Facing left: valve 1 stays by the mouthpiece and the rim stays on the
// mouth with the bell on the other side.
const mouthLeft = { x: 0.4, y: 0.1, z: 0 }; // world (2.8, 0.7)
update(makeHorn(mouthLeft, { x: -1, y: 0 }), mouthLeft);
assert.ok(Math.abs(casing1.position.x - 2.8) < Math.abs(casing3.position.x - 2.8),
  'Valve 1 stays by the mouthpiece whichever way the horn faces');
assert.ok(Math.abs(mouthpiece.position.x + mouthpiece.scaling.y / 2 - 2.8) < 1e-6,
  'The mouthpiece still touches the mouth when the horn faces left');
assert.ok(Math.abs(flare.position.x - flare.scaling.y / 2 - (2.8 - 0.9 * VIEW_HEIGHT)) < 1e-6,
  'The bell rim lands the measured span to the left');

// All orientations: a vertical horn (bell straight up) keeps the valves on
// the pipe with travel perpendicular to it.
const mouthLow = { x: 0, y: -0.2, z: 0 }; // world (0, -1.4)
update(makeHorn(mouthLow, { x: 0, y: 1 }), mouthLow);
const blockY = -1.4 + 10.6 * unit;
assert.ok(Math.abs(casing1.position.x) < 1e-9 && Math.abs(casing3.position.x) < 1e-9 &&
  Math.abs(casing1.position.y - (blockY - unit)) < 1e-6 &&
  Math.abs(casing3.position.y - (blockY + unit)) < 1e-6,
  'A vertical horn keeps the valves spaced along the vertical pipe');
assert.ok(Math.abs(Math.abs(button1.position.x) - (0.25 + 0.26 + 0.035)) < 1e-6 &&
  Math.abs(button1.position.y - (blockY - unit)) < 1e-6,
  'Valve travel runs perpendicular to the pipe at any orientation');
assert.ok(Math.abs(mouthpiece.position.y - mouthpiece.scaling.y / 2 - -1.4) < 1e-6,
  'The mouthpiece rides the mouth for a vertical horn too');

// A palm-anchored horn (face lost, or held away from the lips) seats on its
// own detected mouthpiece end — the live lips do not drag it.
update(makeHorn(mouthRight, { x: 1, y: 0 }, { anchor: 'palm', held: true }),
  { x: 0.2, y: -0.3, z: 0 });
assert.ok(Math.abs(mouthpiece.position.x - mouthpiece.scaling.y / 2 - -2.8) < 1e-6 &&
  Math.abs(mouthpiece.position.y - 0.7) < 1e-6,
  'A palm-anchored horn seats on its detected mouthpiece end, not the live lips');

// The body wears the detected finish.
assert.ok(flare.material.diffuseColor.r > flare.material.diffuseColor.b,
  'A brass horn renders warm lacquered brass');
update(makeHorn(mouthRight, { x: 1, y: 0 }, { metal: 'silver' }), mouthRight);
assert.ok(flare.material.diffuseColor.b >= flare.material.diffuseColor.r,
  'A silver horn renders silver plate');
update(makeHorn(mouthRight, { x: 1, y: 0 }), mouthRight);
assert.ok(flare.material.diffuseColor.r > flare.material.diffuseColor.b,
  'Brass returns with a brass detection');

// Losing the detection hides the rig again.
update();
assert.ok(!root.isEnabled(), 'Losing the detection hides the horn');

scene.dispose();
engine.dispose();
console.log('Trumpet valve checks passed: image-only alignment, valves and finger ' +
  "positions at the real horn's proportions on the mouth-to-bell line, the mouthpiece " +
  'rim on the detected mouth, both facings, vertical orientation with perpendicular ' +
  'valve travel, measured bell size and span, and brass/silver finish from the detected ' +
  'metal.');
