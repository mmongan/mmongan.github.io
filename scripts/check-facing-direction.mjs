// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the facing-direction estimator — the one smoothed
// direction from the mouth toward the valve stem block, fused from the
// FOLLOWED TUBE (the truth when locked), the HAND WITNESS (the fused
// grips raised onto the valve block), and the FACE NORMAL (the prior the
// measurements CALIBRATE: they teach the quasi-static angle bias of the
// horn against the face, so occlusion holds the bias and the frame keeps
// turning with the head). The delivered direction is smoothed with a
// continuously adaptive blend — slow against jitter, fast through a real
// turn.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(readFileSync(
  new URL('../src/tracking/facingDirection.ts', import.meta.url), 'utf8'),
{ mode: 'transform' });
const module = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const {
  FacingDirectionEstimator,
  adaptiveDirectionBlend,
} = module;

const base = {
  normal: { x: 0, y: -0.8 },
  pipe: null,
  witness: null,
  mouthX: 0,
  mouthY: 0,
  earSpan: 0.2,
  witnessRaiseEarSpans: 0.8,
  minWitnessEarSpans: 0.5,
  directionBlend: 0.2,
  biasBlend: 0.1,
  maxBiasRadians: Math.PI / 4,
  minForeshortening: 0.5,
};
const angleOf = direction => Math.atan2(direction.y, direction.x);
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

// THE ADAPTIVE BLEND IS CONTINUOUS: small jitter keeps the slow base
// blend, a hard turn opens toward the fast ceiling, and the ramp between
// them is monotonic — no threshold for a hovering delta to flicker over.
assert.ok(adaptiveDirectionBlend(
  { x: 0, y: -1 }, { x: 1, y: 0 }, 0.2) >= 0.55,
  'A 90-degree face turn gets a fast-facing blend');
assert.ok(adaptiveDirectionBlend(
  { x: 0, y: -1 }, { x: 0.1, y: -1 }, 0.2) < 0.55,
  'Small face jitter keeps the slow stable blend');
const turn = angle => ({ x: Math.sin(angle), y: -Math.cos(angle) });
let previousBlend = 0;
for (let degrees = 0; degrees <= 90; degrees += 5) {
  const blend = adaptiveDirectionBlend(
    { x: 0, y: -1 }, turn((degrees * Math.PI) / 180), 0.2);
  assert.ok(blend >= previousBlend - 1e-9,
    'The adaptive blend ramps monotonically with the turn');
  previousBlend = blend;
}

// THE PRIOR ALONE: with only a face normal the direction is its planar
// unit, at prior confidence.
const estimator = new FacingDirectionEstimator();
let result = estimator.update(base);
assert.ok(result.direction);
assert.ok(Math.abs(result.direction.x) < 1e-6 && result.direction.y < -0.99,
  'The face normal alone orients the facing');
assert.ok(Math.abs(result.confidence - 0.5) < 1e-6,
  'The prior alone carries prior confidence');
assert.equal(result.bias, null, 'Nothing has taught a bias yet');
assert.ok(Math.abs(result.foreshortening - 0.8) < 1e-6,
  'The foreshortening reads the planar magnitude');

// THE FOLLOWED TUBE IS THE TRUTH: a locked pipe sets the target
// immediately at measurement confidence, and TEACHES THE BIAS against
// the prior.
const pipeAngle = -Math.PI / 2 + 0.3;
result = estimator.update({
  ...base,
  pipe: { dirX: Math.cos(pipeAngle), dirY: Math.sin(pipeAngle),
    coasted: false },
});
assert.ok(result.targetDirection &&
  Math.abs(wrap(angleOf(result.targetDirection) - pipeAngle)) < 1e-9,
  'A locked tube sets the target on the measured pipe');
assert.ok(Math.abs(result.confidence - 0.95) < 1e-6,
  'A fresh tube fit carries the highest confidence');
assert.ok(result.bias !== null && Math.abs(result.bias - 0.3) < 1e-9,
  'The first measurement snaps the bias against the prior');
result = estimator.update({
  ...base,
  pipe: { dirX: Math.cos(pipeAngle), dirY: Math.sin(pipeAngle),
    coasted: true },
});
assert.ok(Math.abs(result.confidence - 0.85) < 1e-6,
  'A coasted tube is trusted slightly less');

// THE BIAS HOLDS THROUGH OCCLUSION: the tube gone, the target is the
// prior ROTATED BY THE LEARNED BIAS — and a head turn during occlusion
// swings it with the face, the bias riding along.
result = estimator.update(base);
assert.ok(result.targetDirection &&
  Math.abs(wrap(angleOf(result.targetDirection) -
    (-Math.PI / 2 + 0.3))) < 1e-9,
  'Without measurements the prior wears the learned bias');
result = estimator.update({ ...base, normal: { x: 0.4, y: -0.6 } });
assert.ok(result.targetDirection &&
  Math.abs(wrap(angleOf(result.targetDirection) -
    (angleOf({ x: 0.4, y: -0.6 }) + 0.3))) < 1e-9,
  'A head turn during occlusion swings the biased target with the face');

// THE BIAS LEARNS SLOWLY AFTER THE SNAP, and clamps at its limit.
const estimator2 = new FacingDirectionEstimator();
estimator2.update({
  ...base,
  pipe: { dirX: Math.cos(pipeAngle), dirY: Math.sin(pipeAngle),
    coasted: false },
});
let second = estimator2.update({
  ...base,
  pipe: { dirX: Math.cos(pipeAngle + 0.2), dirY: Math.sin(pipeAngle + 0.2),
    coasted: false },
});
assert.ok(second.bias !== null &&
  Math.abs(second.bias - (0.3 + 0.2 * base.biasBlend)) < 1e-9,
  'After the snap the bias blends slowly toward each measurement');
const estimator3 = new FacingDirectionEstimator();
const wild = estimator3.update({
  ...base,
  pipe: { dirX: 1, dirY: 0, coasted: false },
});
assert.ok(wild.bias !== null &&
  Math.abs(wild.bias - base.maxBiasRadians) < 1e-9,
  'The bias clamps at its limit');

// THE HAND WITNESS: with no tube, the fused grip raised onto the valve
// block sets the target from the mouth — and a witness still on the lips
// (closer than the minimum after the raise) teaches nothing: the prior
// stands.
const estimator4 = new FacingDirectionEstimator();
result = estimator4.update({
  ...base,
  witness: { x: 0.3, y: -0.4, confidence: 0.9 },
});
const raised = { x: 0.3, y: -0.4 + base.witnessRaiseEarSpans * base.earSpan };
assert.ok(result.targetDirection &&
  Math.abs(wrap(angleOf(result.targetDirection) - angleOf(raised))) < 1e-9,
  'The raised witness sets the target from the mouth');
assert.ok(Math.abs(result.confidence - (0.55 + 0.3 * 0.9)) < 1e-6,
  'A witness carries its fused confidence');
assert.ok(result.bias !== null,
  'A witness teaches the bias like any measurement');
const estimator5 = new FacingDirectionEstimator();
result = estimator5.update({
  ...base,
  witness: { x: 0.02, y: -0.14, confidence: 0.9 },
});
assert.ok(result.targetDirection &&
  Math.abs(result.targetDirection.x) < 1e-6 &&
  result.targetDirection.y < -0.99,
  'A witness raised onto the lips has no usable angle: the prior stands');
assert.equal(result.bias, null, 'An unusable witness teaches no bias');

// THE TUBE OUTRANKS THE WITNESS when both are present.
const estimator6 = new FacingDirectionEstimator();
result = estimator6.update({
  ...base,
  pipe: { dirX: Math.cos(pipeAngle), dirY: Math.sin(pipeAngle),
    coasted: false },
  witness: { x: -0.3, y: -0.4, confidence: 0.9 },
});
assert.ok(result.targetDirection &&
  Math.abs(wrap(angleOf(result.targetDirection) - pipeAngle)) < 1e-9,
  'The followed tube outranks the hand witness');

// THE DIRECTION IS SMOOTHED: one frame after a hard turn of the target
// the direction has swung only partway — and a frame with nothing at all
// holds the smoothed direction at held confidence.
const estimator7 = new FacingDirectionEstimator();
estimator7.update(base);
result = estimator7.update({ ...base, normal: { x: 0.8, y: 0 } });
assert.ok(result.direction &&
  result.direction.x > 0 && result.direction.y < 0 &&
  result.direction.x < 0.99,
  'A hard turn swings the smoothed direction only partway in one frame');
result = estimator7.update({ ...base, normal: null });
assert.ok(result.direction,
  'A frame with no sources holds the smoothed direction');
assert.ok(Math.abs(result.confidence - 0.3) < 1e-6,
  'A held direction carries held confidence');

// THE FORESHORTENING floors and glides.
const estimator8 = new FacingDirectionEstimator();
result = estimator8.update({ ...base, normal: { x: 0, y: -0.1 } });
assert.ok(Math.abs(result.foreshortening - base.minForeshortening) < 1e-6,
  'A frontal face floors the foreshortening');
result = estimator8.update({ ...base, normal: { x: 0, y: -0.9 } });
assert.ok(result.foreshortening > base.minForeshortening &&
  result.foreshortening < 0.9,
  'The foreshortening glides toward the planar magnitude');

// reset() forgets the direction, the bias, and the foreshortening.
estimator.reset();
const cleared = estimator.update({ ...base, normal: null });
assert.equal(cleared.direction, null);
assert.equal(cleared.bias, null);

console.log('Facing-direction checks passed: the followed tube is the ' +
  'truth when locked (a coasted one trusted slightly less, and it ' +
  'outranks the witness), the raised hand witness orients the frame ' +
  'without a tube (one still on the lips teaches nothing), every ' +
  'measurement teaches the quasi-static angle bias against the face ' +
  'normal (snap, then a slow clamped blend) so occlusion holds the bias ' +
  'and a head turn swings the biased target with the face, the ' +
  'delivered direction smooths through a continuously adaptive blend ' +
  '(slow against jitter, fast through a real turn, monotonic between), ' +
  'the foreshortening floors and glides on the planar magnitude, a ' +
  'sourceless frame holds the direction at held confidence, and reset() ' +
  'forgets everything.');
