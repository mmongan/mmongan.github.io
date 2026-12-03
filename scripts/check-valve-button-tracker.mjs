// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the pixel valve-block press detector (the whole
// block of all the valves — never single valves): a press is the region's
// brightness profile shifting ALONG the press direction against a learned
// released reference — hysteresis holds a press, upward motion never
// presses, the reference freezes while pressed and adapts only at rest,
// lighting changes read as no motion, and a frame gap re-adopts.
// Synthetic profiles — no webcam, no canvas, no Babylon.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
const source = readFileSync(
  new URL('../src/tracking/valveButtonTracker.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
const detector = vm.runInContext('new ValveTravelDetector()', context);
const BINS = vm.runInContext('PROFILE_BINS', context);

// A synthetic block: a bright bump (the fingertip row on the caps) at
// `centre`, over a dim background. Pressing moves the bump to HIGHER bins.
const profile = centre => Array.from(
  { length: BINS }, (_, bin) => 20 + 200 * Math.exp(-((bin - centre) ** 2) / 8));
// One ear span covers 20 bins: a 3-bin shift is 0.06 spans (past the press
// threshold), a 2-bin ease 0.04 (inside the hysteresis hold).
const BIN_SPANS = 0.05 / 2.5;
let time = 0;
const update = centre => {
  time += 33;
  return detector.update(profile(centre), BIN_SPANS, time);
};

// The first sight adopts the released reference: nothing is pressed.
assert.equal(update(12), false, 'The first profile teaches the reference');
assert.equal(update(12), false, 'A resting button does not press');
assert.ok(Math.abs(detector.shiftSpans) < 1e-9, 'Rest reads as zero travel');

// The bump travelling along the press direction presses the valve.
assert.equal(update(15), true, 'A 0.06-span travel presses the valve');
assert.ok(detector.shiftSpans > 0.05, 'The travel is measured in ear spans');

// Hysteresis: easing back to 0.04 spans still holds the press…
assert.equal(update(14), true, 'A press holds through small easing');
// …and returning to rest releases it.
assert.equal(update(12), false, 'Returning to rest releases the valve');

// Motion AGAINST the press direction never presses.
assert.equal(update(9), false, 'Upward motion never presses');
assert.ok(detector.shiftSpans < -0.05, 'Upward travel reads negative');
assert.equal(update(12), false, 'Back to rest, still released');

// A long hold freezes the reference: many pressed frames do not teach the
// pressed picture, so the release still reads cleanly.
for (let frame = 0; frame < 120; frame++) {
  assert.equal(update(15), true, 'A held press stays pressed');
}
assert.equal(update(12), false, 'A long hold releases cleanly');

// Lighting and exposure changes are not motion: the profiles are zero-mean
// and deviation-normalized before matching.
time += 33;
assert.equal(detector.update(
  profile(12).map(value => value * 3 + 40), BIN_SPANS, time), false,
  'A lighting change reads as no motion');

// A frame gap re-adopts the reference instead of trusting a stale one: the
// bump reappearing elsewhere is the new rest, not a press.
time += 5000;
assert.equal(detector.update(profile(18), BIN_SPANS, time), false,
  'A frame gap re-adopts the reference');
assert.equal(update(18), false, 'The new rest does not press');
assert.equal(update(21), true, 'A press from the new rest reads normally');

console.log('Valve block tracker checks passed: whole-block presses as profile travel ' +
  'along the press direction against a learned released reference, hysteresis holds, ' +
  'upward motion ignored, the reference frozen while pressed, lighting changes read as ' +
  'no motion, and frame gaps re-adopting the reference.');
