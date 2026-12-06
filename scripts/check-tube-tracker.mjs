// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the tube detector core: the closest long tube
// emanating from the mouth toward the hands — a fan of rays walked
// closest-first around the geometric aim, stations supporting a ray only
// on a both-edged band (either polarity, one per run), a qualifying run
// long enough in stations and reach, short clutter and one-edge boundaries
// rejected, the tracked angle snapping on acquisition, blending while
// tracked, and forgotten over a frame gap. Pure synthetic luminance
// grids — no webcam, no canvas, no Babylon.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/tracking/tubeTracker.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);
const fresh = () => vm.runInContext('new TubeDetector()', context);

const GRID = 200;
const makeGrid = (base = 128) => ({
  width: GRID, height: GRID, data: new Float32Array(GRID * GRID).fill(base),
});
const paint = (grid, x, y, value) => {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px >= 0 && py >= 0 && px < grid.width && py < grid.height) {
    grid.data[py * grid.width + px] = value;
  }
};
// A straight tube: a band of the given half-width along a direction.
const paintTube = (grid, startX, startY, angle, length, value, halfWidth = 2.5) => {
  const dirX = Math.cos(angle);
  const dirY = Math.sin(angle);
  for (let along = 0; along <= length; along += 0.5) {
    for (let across = -halfWidth; across <= halfWidth; across += 0.5) {
      paint(grid, startX + dirX * along - dirY * across,
        startY + dirY * along + dirX * across, value);
    }
  }
};

// The probe: mouth at (30, 100), aim along +x, a 30-pixel ear span, probed
// out to the instrument length. Stations then run 18px..132px.
const probe = {
  mouthX: 30, mouthY: 100, aimX: 1, aimY: 0, spanPx: 30, lengthSpans: 4.4,
};
const detect = (grid, probeValue = probe, timestampMs = 0) => {
  context.gridValue = grid;
  context.probeValue = probeValue;
  context.timeValue = timestampMs;
  return vm.runInContext(
    'globalThis.detector.update(gridValue, probeValue, timeValue)', context);
};
const STEP = get('TUBE_FAN_STEP_RADIANS');
const MIN_LENGTH = get('TUBE_MIN_LENGTH_SPANS');

// A bright tube straight down the aim: seen at angle 0, reaching long.
context.detector = fresh();
const straight = makeGrid();
paintTube(straight, 30, 100, 0, 135, 200);
let fit = detect(straight);
assert.ok(fit.seen, 'A tube along the aim is seen');
assert.equal(fit.angle, 0, 'The center ray wins outright on a centered tube');
assert.ok(fit.lengthSpans >= 4, 'The supported run reaches along the whole tube');

// A featureless frame: no tube.
context.detector = fresh();
assert.ok(!detect(makeGrid()).seen, 'A featureless frame has no tube');

// An angled tube: the fit lands on it (within the closest-qualifying-ray
// bias toward the aim), not on the aim.
context.detector = fresh();
const angled = makeGrid();
paintTube(angled, 30, 100, 0.3, 135, 200);
fit = detect(angled);
assert.ok(fit.seen, 'An angled tube inside the fan is seen');
assert.ok(fit.angle > 0.15 && fit.angle <= 0.3 + STEP + 1e-9,
  'The fit swings onto the angled tube');
// What a fresh acquisition measures on this grid — the snap target below.
const angledSnap = fit.angle;

// A DARK tube on a bright background detects exactly like a bright one.
context.detector = fresh();
const dark = makeGrid(200);
paintTube(dark, 30, 100, 0.3, 135, 60);
assert.ok(detect(dark).seen, 'A dark tube detects like a bright one (either polarity)');

// TWO long tubes: the CLOSEST to the aim wins, not the farther one.
context.detector = fresh();
const twin = makeGrid();
paintTube(twin, 30, 100, 0.2, 135, 200);
paintTube(twin, 30, 100, -0.45, 135, 200);
fit = detect(twin);
assert.ok(fit.seen && fit.angle > 0.05,
  'The closest long tube wins over a farther one');
assert.ok(Math.abs(fit.angle + 0.45) > 0.2,
  'The farther tube is not the one followed');

// A SHORT bright mark nearer the aim loses to the long tube: long means
// long — enough stations reaching far enough from the mouth.
context.detector = fresh();
const cluttered = makeGrid();
paintTube(cluttered, 30, 100, -0.25, MIN_LENGTH * probe.spanPx * 0.6, 200);
paintTube(cluttered, 30, 100, 0.35, 135, 200);
fit = detect(cluttered);
assert.ok(fit.seen && fit.angle > 0.2,
  'A short mark closer to the aim is skipped for the long tube');

// ONE strong edge is a boundary, not a tube: a half-bright field along the
// aim (bright above the ray, dark below) supports nothing.
context.detector = fresh();
const boundary = makeGrid();
for (let y = 0; y < 100; y++) {
  for (let x = 0; x < GRID; x++) boundary.data[y * GRID + x] = 200;
}
assert.ok(!detect(boundary).seen,
  'A one-edge brightness boundary is not a tube');

// A degenerate ear span probes nothing.
context.detector = fresh();
assert.ok(!detect(straight, { ...probe, spanPx: 2 }).seen,
  'An ear span too small to carry a profile sees no tube');

// THE TRACKED ANGLE: snaps onto the first detection, BLENDS toward later
// measurements, reports unseen on a missed frame, and forgets over a frame
// gap (the next detection snaps again).
context.detector = fresh();
const BLEND = get('TUBE_ANGLE_BLEND');
assert.equal(detect(straight, probe, 0).angle, 0, 'Acquisition snaps to the measurement');
fit = detect(angled, probe, 33);
assert.ok(fit.seen && Math.abs(fit.angle - angledSnap * BLEND) < 1e-9,
  'A tracked angle blends toward the new measurement instead of snapping');
fit = detect(makeGrid(), probe, 66);
assert.ok(!fit.seen, 'A frame with no tube reports unseen');
fit = detect(angled, probe, 66 + 600);
assert.ok(fit.seen && Math.abs(fit.angle - angledSnap) < 1e-9,
  'A frame gap forgets the angle: the next detection snaps onto the tube');

console.log('Tube tracker checks passed: the closest long tube from the mouth toward the ' +
  'hands — centered and angled tubes found, either polarity, the closest of two tubes ' +
  'picked, short clutter and one-edge boundaries rejected, degenerate spans refused, ' +
  'and the tracked angle snapping on acquisition, blending while tracked, unseen on a ' +
  'miss, and forgotten over a frame gap.');
