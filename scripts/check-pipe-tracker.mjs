// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the instrument pipe detector core: a pipe reads as a
// CONTRAST BAND (either polarity) in the cross-tube profile — the tracked
// fit converges on the band's offset and width in ear spans, prefers the
// band nearest the geometric axis, reports nothing on a flat profile,
// decays back toward the axis while unseen (and on coast), and forgets
// after a frame gap. Pure synthetic profiles — no DOM, no video, no canvas.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of [
  '../src/tracking/valveButtonTracker.ts', // provides normalizeProfile
  '../src/tracking/pipeTracker.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}

const BINS = vm.runInContext('PIPE_PROFILE_BINS', context);
assert.equal(BINS, 48, 'The profile resolution the tests are built around');
const detector = () => vm.runInContext('new PipeRidgeDetector()', context);
const band = (start, width, value = 1) =>
  Array.from({ length: BINS }, (_, bin) =>
    (bin >= start && bin < start + width ? value : 0));
const converge = (d, profile, binSpans, maxWidth, frames = 20) => {
  let fit = null;
  for (let frame = 0; frame < frames; frame++) {
    fit = d.update(profile, binSpans, maxWidth, frame * 33);
  }
  return fit;
};

// A bright band off the axis: the fit converges on its offset and width.
// Band bins 27..32 (width 6, centre 30); bins centre on 24, so the offset
// is 6 bins — 0.12 ear spans at 0.02 spans per bin.
let fit = converge(detector(), band(27, 6), 0.02, 0.35);
assert.ok(fit.seen, 'A clear bright band is seen');
assert.ok(Math.abs(fit.offsetSpans - 0.12) < 0.02,
  `The offset converges on the band centre (got ${fit.offsetSpans})`);
assert.ok(Math.abs(fit.widthSpans - 0.12) < 0.04,
  `The width converges on the band width (got ${fit.widthSpans})`);

// A dark band (a silhouetted pipe against a bright room) reads the same:
// contrast is polarity-blind.
fit = converge(detector(), band(27, 6, -1), 0.02, 0.35);
assert.ok(fit.seen && Math.abs(fit.offsetSpans - 0.12) < 0.02,
  'A dark band is found at the same offset');

// A band on the axis reads as zero offset.
fit = converge(detector(), band(21, 6), 0.02, 0.35);
assert.ok(fit.seen && Math.abs(fit.offsetSpans) < 0.02,
  'A centred band reads as no offset');

// Two equal bands: the one nearer the geometric axis is the pipe.
const twoBands = band(26, 4).map((value, bin) =>
  value + (bin >= 6 && bin < 10 ? 1 : 0));
fit = converge(detector(), twoBands, 0.02, 0.35);
assert.ok(fit.seen && Math.abs(fit.offsetSpans - 0.08) < 0.03,
  `Of two equal bands the nearer one wins (got ${fit.offsetSpans})`);

// A wide band within the flare's limit measures the bell's diameter.
fit = converge(detector(), band(14, 20), 0.0375, 1.2);
assert.ok(fit.seen && Math.abs(fit.offsetSpans) < 0.03 &&
  Math.abs(fit.widthSpans - 0.75) < 0.08,
  `A wide centred band reads the bell diameter (got ${fit.widthSpans})`);

// A flat profile is no pipe at all.
fit = converge(detector(), Array(BINS).fill(0.5), 0.02, 0.35);
assert.ok(!fit.seen && fit.offsetSpans === 0, 'A flat profile sees nothing');

// Losing the band decays the offset back toward the geometric axis.
const fading = detector();
converge(fading, band(27, 6), 0.02, 0.35);
let faded = null;
for (let frame = 20; frame < 60; frame++) {
  faded = fading.update(Array(BINS).fill(0), 0.02, 0.35, frame * 33);
}
assert.ok(!faded.seen, 'A lost band is not seen');
assert.ok(Math.abs(faded.offsetSpans) < 0.01,
  'The offset decays back toward the axis while unseen');

// coast() (an unsampleable station) decays the same way.
const coasting = detector();
converge(coasting, band(27, 6), 0.02, 0.35);
let coasted = null;
for (let frame = 20; frame < 60; frame++) coasted = coasting.coast(frame * 33);
assert.ok(!coasted.seen && Math.abs(coasted.offsetSpans) < 0.01,
  'A coasted station decays back toward the axis');

// A frame gap forgets the tracked fit before looking again.
const gapped = detector();
converge(gapped, band(27, 6), 0.02, 0.35);
fit = gapped.update(Array(BINS).fill(0), 0.02, 0.35, 20 * 33 + 5000);
assert.ok(!fit.seen && fit.offsetSpans === 0,
  'A frame gap resets the fit instead of trusting a stale one');

console.log('Pipe tracker checks passed: contrast bands of either polarity located with ' +
  'offset and width in ear spans, the nearest band preferred, wide bands reading the bell ' +
  'diameter, flat profiles unseen, unseen and coasted fits decaying back to the geometry, ' +
  'and frame gaps forgetting the fit.');
