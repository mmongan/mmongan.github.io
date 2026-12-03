// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the arm skeleton: bone lengths (upper arm, forearm,
// hand) are learned slowly per side and every pose is refit onto them —
// the shoulder anchors the chain, joints keep their tracked DIRECTIONS and
// take the learned LENGTHS — so landmark jitter cannot stretch or shrink
// the limbs, while real direction changes pass through immediately.
// Synthetic poses — no webcam, no models, no Babylon.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
const source = readFileSync(
  new URL('../src/tracking/armSkeleton.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);

const BLEND = vm.runInContext('LENGTH_BLEND', context);
const skeleton = vm.runInContext('new ArmSkeleton()', context);
const pose = (elbowX, wristY, side = 'left', wristX = elbowX) => ({
  side,
  shoulder: { x: 0, y: 0, z: 0 },
  elbow: { x: elbowX, y: 0, z: 0 },
  wrist: { x: wristX, y: wristY, z: 0 },
  palm: { x: wristX, y: wristY - 0.05, z: 0 },
  thumb: { x: wristX + 0.02, y: wristY - 0.08, z: 0 },
  index: { x: wristX, y: wristY - 0.09, z: 0 },
  pinky: { x: wristX - 0.02, y: wristY - 0.08, z: 0 },
  timestampMs: 0,
});

// The first tracked pose teaches the skeleton its bone lengths and passes
// through unchanged: upper arm 0.3, forearm 0.2, hand 0.05.
let fit = skeleton.constrain(pose(0.3, -0.2));
assert.ok(Math.abs(fit.elbow.x - 0.3) < 1e-12 && Math.abs(fit.wrist.y - -0.2) < 1e-12 &&
  Math.abs(fit.palm.y - -0.25) < 1e-12,
  'The first pose adopts its own bone lengths and passes through');

// Jitter stretching the upper arm 20% is pinned to the learned length: the
// elbow moves only as far as the slow length blend allows, and the chain
// below follows the corrected anchor.
fit = skeleton.constrain(pose(0.36, -0.2));
const learnedUpper = 0.3 + (0.36 - 0.3) * BLEND;
assert.ok(Math.abs(fit.elbow.x - learnedUpper) < 1e-12,
  'A stretched upper arm is refit to the learned bone length');
assert.ok(Math.abs(fit.wrist.x - learnedUpper) < 1e-12 &&
  Math.abs(fit.wrist.y - -0.2) < 1e-12,
  'The forearm rides the corrected elbow');
assert.ok(Math.abs(fit.palm.y - -0.25) < 1e-12, 'The hand rides the corrected wrist');
assert.ok(Math.abs(fit.index.x - fit.wrist.x) < 1e-12 &&
  Math.abs(fit.index.y - (fit.wrist.y - 0.09)) < 1e-12,
  'The fingers translate with the corrected wrist, unconstrained in length');

// A REAL direction change passes through immediately: the forearm swings
// from down to forward, and the refit wrist swings with it at bone length.
fit = skeleton.constrain(pose(0.3, 0, 'left', 0.5));
assert.ok(Math.abs(fit.wrist.y) < 1e-12 &&
  Math.abs(fit.wrist.x - (fit.elbow.x + 0.2)) < 1e-3,
  'Direction changes are followed at once, at the learned bone length');

// Sides learn independently.
fit = skeleton.constrain(pose(0.4, -0.3, 'right'));
assert.ok(Math.abs(fit.elbow.x - 0.4) < 1e-12,
  'Each side adopts its own bone lengths');

// A degenerate segment (shoulder collapsed onto the elbow) neither teaches
// nor breaks the refit: the raw point passes through, no NaN anywhere.
const collapsed = skeleton.constrain({
  side: 'left',
  shoulder: { x: 0.1, y: 0, z: 0 },
  elbow: { x: 0.1, y: 0, z: 0 },
  wrist: { x: 0.1, y: -0.2, z: 0 },
  palm: { x: 0.1, y: -0.25, z: 0 },
  thumb: { x: 0.12, y: -0.28, z: 0 },
  index: { x: 0.1, y: -0.29, z: 0 },
  pinky: { x: 0.08, y: -0.28, z: 0 },
  timestampMs: 0,
});
assert.ok(Math.abs(collapsed.elbow.x - 0.1) < 1e-12 &&
  Number.isFinite(collapsed.palm.y),
  'A collapsed segment passes the raw point through');
fit = skeleton.constrain(pose(0.36, -0.2));
assert.ok(fit.elbow.x < 0.32,
  'The learned length survives a degenerate frame');

// forget() starts fresh: the next pose is adopted as-is.
skeleton.forget();
fit = skeleton.constrain(pose(0.36, -0.2));
assert.ok(Math.abs(fit.elbow.x - 0.36) < 1e-12,
  'After forgetting, the next pose teaches new bone lengths');

console.log('Arm skeleton checks passed: bone lengths learned slowly per side, jitter ' +
  'refit onto the learned bones with the shoulder anchoring the chain, direction changes ' +
  'followed immediately, degenerate segments passed through, and forget() starting fresh.');
