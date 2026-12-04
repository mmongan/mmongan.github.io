// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the horn line detector: the LONGEST STRAIGHT LINE
// connected to the mouth identifies the trumpet being played. Synthetic
// luminance grids with painted tube lines drive the pure core: an aligned
// line reads angle zero, a tilted line converges onto its angle, the LONGER
// of two lines wins, a short stub is not a horn, a one-station occlusion is
// forgiven, no line decays the angle back to the geometric aim, and a frame
// gap forgets the tracked state. No DOM, no video, no canvas.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of [
  '../src/tracking/valveButtonTracker.ts', // normalizeProfile
  '../src/tracking/hornLineTracker.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// A synthetic luminance grid: dark background with bright painted lines,
// each a straight band from (x0, y0) along a unit direction.
const WIDTH = 320;
const HEIGHT = 180;
const makeGrid = lines => {
  const data = new Array(WIDTH * HEIGHT).fill(10);
  for (const { x0, y0, dx, dy, from = 0, length, halfWidth } of lines) {
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const px = x - x0;
        const py = y - y0;
        const along = px * dx + py * dy;
        const across = -px * dy + py * dx;
        if (along >= from && along <= length && Math.abs(across) <= halfWidth) {
          data[y * WIDTH + x] = 220;
        }
      }
    }
  }
  return { data, width: WIDTH, height: HEIGHT };
};
// The probe: mouth at grid (60, 90), geometric aim straight +x, a 30-pixel
// ear span, searching the full horn length.
const SPAN = 30;
const probe = {
  mouthX: 60, mouthY: 90, aimX: 1, aimY: 0, spanPixels: SPAN, lengthSpans: 4.4,
};
const lineAt = (angle, lengthSpans, fromSpans = 0) => ({
  x0: 60, y0: 90, dx: Math.cos(angle), dy: Math.sin(angle),
  from: fromSpans * SPAN, length: lengthSpans * SPAN, halfWidth: 2,
});
const detect = (detector, grid, count, startMs = 0) => {
  let fit = null;
  for (let frame = 0; frame < count; frame++) {
    context.gridValue = grid;
    context.probeValue = probe;
    context.detectorValue = detector;
    fit = vm.runInContext(
      `detectorValue.update(gridValue, probeValue, ${startMs + frame * 33})`,
      context);
  }
  return fit;
};
const Detector = get('HornLineDetector');
const FIRST = get('LINE_FIRST_STATION_SPANS');
const STEP = get('LINE_STATION_SPANS');

// A full-length line along the geometric aim: seen, angle zero, reaching
// the last station.
let detector = new Detector();
let fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 1);
assert.ok(fit.seen, 'A full-length line along the aim is the horn');
assert.ok(Math.abs(fit.angleOffset) < 1e-9, 'An aligned horn reads angle zero');
let lastStation = FIRST;
while (lastStation + STEP <= 4.4 + 1e-9) lastStation += STEP;
assert.ok(Math.abs(fit.lengthSpans - lastStation) < 1e-9,
  'The fit reports the line reaching the farthest station');

// A tilted line: the tracked angle converges onto the line's angle — the
// true-angle ray keeps the line under its stations all the way out, while
// neighbouring rays drift off it and lose their runs.
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0.3, 4.4)]), 15);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.3) < 0.02,
  'The tracked angle converges onto a tilted horn');

// THE LONGEST LINE WINS: a short bright line along the aim loses to a
// longer line at an angle — length identifies the horn, not alignment.
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 2.0), lineAt(0.3, 4.4)]), 15);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.3) < 0.02,
  'Of two lines from the mouth, the LONGER one is the trumpet');

// A short stub supports too few stations to be a horn.
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 1.4)]), 3);
assert.ok(!fit.seen, 'A short stub is not the horn');

// A one-station occlusion (a hand crossing the tube) does not end the run.
detector = new Detector();
const occluded = makeGrid([
  lineAt(0, 1.5), lineAt(0, 4.4, 2.1), // a gap exactly one station wide
]);
fit = detect(detector, occluded, 1);
assert.ok(fit.seen && Math.abs(fit.lengthSpans - lastStation) < 1e-9,
  'A single occluded station is forgiven: the run reaches past it');

// No line: not seen, and the tracked angle DECAYS back toward zero (the
// geometric aim) instead of holding stale.
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0.3, 4.4)]), 10);
const tracked = fit.angleOffset;
fit = detect(detector, makeGrid([]), 1, 10 * 33);
assert.ok(!fit.seen, 'No line, no horn');
assert.ok(Math.abs(fit.angleOffset) < Math.abs(tracked),
  'An unseen horn decays the angle back toward the geometric aim');

// A frame gap forgets the tracked state instead of trusting it.
detector = new Detector();
detect(detector, makeGrid([lineAt(0.3, 4.4)]), 10);
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 1, 10 * 33 + 5000);
assert.ok(Math.abs(fit.angleOffset) < 1e-9,
  'A frame gap forgets the tracked angle');

console.log('Horn line checks passed: the longest straight line connected to the ' +
  'mouth identifies the trumpet — an aligned line reads angle zero, a tilted line ' +
  'converges onto its angle, the longer of two lines wins, a short stub is no horn, ' +
  'a one-station occlusion is forgiven, an unseen horn decays back to the geometric ' +
  'aim, and a frame gap forgets the tracked state.');
