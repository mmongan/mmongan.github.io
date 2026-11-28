// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the scene-space hand model: MediaPipe-to-scene
// coordinate conversion (one mirror, y flipped up), timestamp-keyed
// smoothing with gap reset, and pinch hysteresis driven by synthetic
// HandPose frames — no webcam, no network, no Babylon.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of ['../src/tracking/handPose.ts', '../src/tracking/gestures.ts']) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// Conversion: image coordinates are y-down and unmirrored; scene space is
// y-up and mirrored, so a landmark near the image's left edge lands on the
// viewer's right, and depth passes through untouched.
const scenePoint = get('toScenePoint')({ x: 0.1, y: 0.3, z: -0.05 });
assert.ok(Math.abs(scenePoint.x - 0.4) < 1e-12, 'The selfie mirror happens exactly once');
assert.ok(Math.abs(scenePoint.y - 0.2) < 1e-12, 'Scene y points up');
assert.equal(scenePoint.z, -0.05, 'Relative depth passes through');

const pose = get('toScenePose')('Left', [{ x: 0.5, y: 0.5, z: 0 }], 10);
assert.equal(pose.handedness, 'left', 'Handedness labels map to lowercase hands');
assert.equal(get('toScenePose')('Right', [], 0).handedness, 'right');
assert.equal(get('HAND_CONNECTIONS').length, 21, 'The skeleton has 21 connections');

// Smoothing is a function of frame timestamps alone: a 100 ms gap with a
// 60 ms time constant blends by exactly 1 - e^(-100/60), and the same frames
// smooth the same way every run.
const makePose = (x, timestampMs, handedness = 'right') => ({
  handedness,
  landmarks: [{ x, y: 0, z: 0 }],
  timestampMs,
});
const smoother = new (get('HandSmoother'))(60, 500);
assert.equal(smoother.smooth(makePose(0, 0)).landmarks[0].x, 0,
  'The first frame passes through unsmoothed');
const blended = smoother.smooth(makePose(1, 100)).landmarks[0].x;
assert.ok(Math.abs(blended - (1 - Math.exp(-100 / 60))) < 1e-12,
  'Smoothing blends by the timestamp gap, not the wall clock');
const afterGap = smoother.smooth(makePose(0, 100 + 600)).landmarks[0].x;
assert.equal(afterGap, 0, 'A gap past the reset window snaps instead of gliding');
const left = smoother.smooth(makePose(1, 710, 'left')).landmarks[0].x;
assert.equal(left, 1, 'Each hand smooths independently');

// Pinch hysteresis: entering takes a tighter ratio than leaving, so a hand
// hovering between the thresholds holds its state; a lost hand ends its
// pinch.
const events = [];
const detector = new (get('PinchDetector'))({
  onPinchStart: handedness => events.push(`start-${handedness}`),
  onPinchEnd: handedness => events.push(`end-${handedness}`),
}, 0.35, 0.55);
const pinchPose = (ratio) => {
  const landmarks = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  landmarks[9] = { x: 0, y: 0.1, z: 0 };            // middle knuckle: palm = 0.1
  landmarks[8] = { x: 0, y: ratio * 0.1, z: 0 };    // index tip vs thumb at origin
  return { handedness: 'right', landmarks, timestampMs: 0 };
};
detector.update(pinchPose(0.6));
detector.update(pinchPose(0.4));
assert.deepEqual(events, [], 'Between thresholds, nothing fires');
detector.update(pinchPose(0.3));
assert.deepEqual(events, ['start-right'], 'Crossing the enter ratio starts the pinch');
detector.update(pinchPose(0.45));
assert.ok(detector.isPinching('right'), 'Inside hysteresis, the pinch holds');
detector.update(pinchPose(0.6));
assert.deepEqual(events, ['start-right', 'end-right'], 'Crossing the exit ratio ends it');
detector.update(pinchPose(0.2));
detector.lost('right');
assert.deepEqual(events.slice(2), ['start-right', 'end-right'],
  'A hand leaving tracking ends its pinch');

console.log('Hand pose checks passed: mirrored y-up conversion, handedness mapping, ' +
  'timestamp-keyed smoothing with gap reset and per-hand state, and pinch ' +
  'enter/exit hysteresis with lost-hand release.');
