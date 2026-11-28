// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the scene-space body model: MediaPipe-to-scene
// coordinate conversion (one mirror, y flipped up), the timestamp-keyed
// point and arm smoothers with gap reset and per-side state, and arm
// occlusion coasting (bounded anchored dead-reckoning over elbow, wrist and
// palm, window expiry, velocity rebasing) driven by synthetic frames — no
// webcam, no models, no Babylon.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of ['../src/tracking/bodyPose.ts', '../src/tracking/armCoasting.ts']) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// Conversion: image coordinates are y-down and unmirrored; scene space is
// y-up and mirrored, so a landmark near the image's left edge lands on the
// viewer's right, and it is its own inverse.
const scenePoint = get('toScenePoint')({ x: 0.1, y: 0.3, z: -0.05 });
assert.ok(Math.abs(scenePoint.x - 0.4) < 1e-12, 'The selfie mirror happens exactly once');
assert.ok(Math.abs(scenePoint.y - 0.2) < 1e-12, 'Scene y points up');
assert.equal(scenePoint.z, -0.05, 'Depth passes through');
assert.ok(Math.abs(get('toScenePoint')(scenePoint).x - 0.1) < 1e-12,
  'toScenePoint is its own inverse');

// The point smoother blends by frame-timestamp gaps, never the wall clock.
const pointSmoother = new (get('PointSmoother'))(80, 500);
assert.equal(pointSmoother.smooth({ x: 0, y: 0, z: 0 }, 0).x, 0,
  'The first point passes through unsmoothed');
assert.ok(Math.abs(pointSmoother.smooth({ x: 1, y: 0, z: 0 }, 80).x - (1 - Math.exp(-1))) < 1e-12,
  'Smoothing blends by the timestamp gap');
assert.equal(pointSmoother.smooth({ x: 0, y: 0, z: 0 }, 80 + 600).x, 0,
  'A gap past the reset window snaps instead of gliding');

// The arm smoother blends all three points, per side.
const makeArm = (x, timestampMs, side = 'right') => ({
  side,
  elbow: { x, y: 0, z: 0 },
  wrist: { x, y: 0.1, z: 0 },
  palm: { x, y: 0.2, z: 0 },
  timestampMs,
});
const armSmoother = new (get('ArmSmoother'))(60, 500);
assert.equal(armSmoother.smooth(makeArm(0, 0)).palm.x, 0,
  'The first arm frame passes through unsmoothed');
const blended = armSmoother.smooth(makeArm(1, 100));
const alpha = 1 - Math.exp(-100 / 60);
assert.ok(Math.abs(blended.elbow.x - alpha) < 1e-12 &&
  Math.abs(blended.wrist.x - alpha) < 1e-12 && Math.abs(blended.palm.x - alpha) < 1e-12,
  'Elbow, wrist, and palm smooth together by the timestamp gap');
assert.ok(Math.abs(blended.wrist.y - 0.1) < 1e-12, 'Unchanged axes stay put');
assert.equal(armSmoother.smooth(makeArm(1, 100 + 10, 'left')).palm.x, 1,
  'Each side smooths independently');

// Occlusion coasting: a lost arm keeps a predicted pose — palm, wrist, and
// elbow dead-reckon from the last tracked velocity with exponential decay —
// marked coasted, until the window expires or the arm reappears.
const coaster = new (get('ArmCoaster'))();
assert.equal(coaster.apply([], 0).length, 0, 'Nothing coasts before an arm is seen');
coaster.apply([makeArm(0, 0)], 0);
let coasted = coaster.apply([makeArm(1, 100)], 100);
assert.ok(coasted.length === 1 && !coasted[0].coasted, 'Tracked frames pass through unmarked');
coasted = coaster.apply([], 200);
assert.equal(coasted.length, 1);
assert.equal(coasted[0].coasted, true, 'An obscured arm keeps a predicted pose');
const driftAt = gapMs => 0.01 * 150 * (1 - Math.exp(-gapMs / 150));
assert.ok(Math.abs(coasted[0].palm.x - (1 + driftAt(100))) < 1e-12 &&
  Math.abs(coasted[0].elbow.x - (1 + driftAt(100))) < 1e-12,
  'The palm (and the rest of the arm) dead-reckons with decaying velocity');
coasted = coaster.apply([], 400);
assert.ok(Math.abs(coasted[0].palm.x - (1 + driftAt(300))) < 1e-12,
  'Predictions come fresh from the tracked anchor, not frame-to-frame drift');
assert.ok(coasted[0].palm.x < 1 + 0.01 * 150,
  'Total coast drift is bounded by velocity times the decay constant');
assert.equal(coaster.apply([], 100 + 701).length, 0,
  'Past the coast window the obscured arm is released');
coaster.apply([makeArm(0, 2000)], 2000);
coasted = coaster.apply([], 2100);
assert.equal(coasted[0].palm.x, 0,
  'An arm reappearing after a long gap coasts in place: stale velocity is not trusted');
coasted = coaster.apply([makeArm(0.5, 2200)], 2200);
assert.ok(!coasted[0].coasted && coasted[0].palm.x === 0.5,
  'A reappearing arm returns to plain tracked frames');

console.log('Body pose checks passed: mirrored y-up self-inverse conversion, the ' +
  'timestamp-keyed point and arm smoothers with gap reset and per-side state, and arm ' +
  'occlusion coasting with bounded anchored dead-reckoning, window expiry, and velocity ' +
  'rebasing.');
