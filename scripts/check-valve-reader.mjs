// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the valve reader — the third narrow pixel
// measurement: inside the valve crop's already-located capture window,
// each valve's position is MEASURED ABSOLUTELY EVERY FRAME as THE
// DISTANCE FROM THE BUTTON TO THE CASING — the exposed VALVE STEM. The
// stem scan finds the stem's thin dark ridge (min-side contrast: the
// centre darker than BOTH pipe-direction probes, so edges never fake
// it, sought across a small lateral window); the longest stem-like run
// teaches the lane's quasi-static CAP LINE with its bottom and reads
// the button's distance with its top. No differential matching, no
// integration, no learned travel extremes: nothing drifts. A vanished
// stem right after measurements reads PRESSED (zero) through the hold
// window before standing down to null; a bare window with no cap reads
// null from the start. Stubbed canvas — no webcam, no DOM.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
const source = readFileSync(
  new URL('../src/tracking/valveReader.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
const get = name => vm.runInContext(name, context);

// A pure-core reader: the canvas is never touched by read().
const nullDoc = { createElement: () => ({ getContext: () => null }) };
context.docValue = nullDoc;
vm.runInContext('globalThis.reader = new ValveReader(docValue)', context);
const read = (luma, seatOffsetY = 0) => {
  context.lumaValue = luma;
  context.seatOffsetValue = seatOffsetY;
  return vm.runInContext(
    'reader.read(lumaValue, 128, 1, 0, 80, 0, seatOffsetValue)', context);
};

// The fixture: a 128-square window, pipe direction (1, 0) — the travel
// axis points screen-up — one ear span 80 px. Lane centres sit at
// x 51.2, 64, 76.8 on the pipe line y 64. Background 200; the casing
// slab (luma 70) spans y in [60, 96]; each exposed stem is a 3-px dark
// column (luma 40) rising h ear spans above the cap line at y 60; the
// button and fingertip are a wide mid-luma block (130) sitting on the
// stem's top (on the cap itself when pressed home).
const LANE_X = [51, 64, 77];
const frame = (stems, buttons = [true, true, true]) => {
  const luma = new Float32Array(128 * 128).fill(200);
  const paint = (x0, x1, y0, y1, value) => {
    for (let y = Math.max(0, Math.round(y0));
      y <= Math.min(127, Math.round(y1)); y += 1) {
      for (let x = Math.max(0, Math.round(x0));
        x <= Math.min(127, Math.round(x1)); x += 1) {
        luma[y * 128 + x] = value;
      }
    }
  };
  paint(38, 90, 60, 96, 70);
  for (let i = 0; i < 3; i += 1) {
    const h = stems[i];
    const centreX = LANE_X[i];
    const buttonBottom = 60 - h * 80;
    if (h > 0) paint(centreX - 1, centreX + 1, buttonBottom, 59, 40);
    if (buttons[i]) {
      paint(centreX - 6, centreX + 6, buttonBottom - 16, buttonBottom, 130);
    }
  }
  return luma;
};
const REST = 0.11;
const allNull = estimates => estimates.every(
  e => e.distanceFromClosed === null && e.fraction === null &&
    e.fingerDrop === null);

assert.ok(Math.abs(get('VALVE_STROKE_EAR_SPANS') - 0.11) < 1e-12,
  'The fixed stroke is a real valve\'s 0.6 inch on the ear ruler');

// A bare window reads nothing: no stems, no cap lines, no claims.
assert.ok(allNull(read(new Float32Array(128 * 128).fill(200))),
  'A bare window reads null on every valve');

// Move the same fixture down 20 px in the captured window and tell the
// reader the seat is 0.25 ear spans below its centre.
const downshift = luma => {
  const shifted = new Float32Array(luma.length).fill(200);
  for (let y = 0; y < 108; y += 1) {
    shifted.set(luma.subarray(y * 128, (y + 1) * 128),
      (y + 20) * 128);
  }
  return shifted;
};
const offsetReader = new (get('ValveReader'))(nullDoc);
const offsetEstimates = offsetReader.read(
  downshift(frame([REST, REST, REST])), 128, 1, 0, 80, 0, 0.25);
assert.ok(offsetEstimates.every(e => e.distanceFromClosed !== null &&
  Math.abs(e.distanceFromClosed - 0.08) < 1e-9),
  'The raised crop still reads all valves at their true offset from its centre');

// ONE measured lane has no other finger to stand relative to: with
// only valve 2's stem in view (no caps learned elsewhere), the reading
// is absolute but `fingerDrop` stays null on every lane.
let estimates = read(frame([0, REST, 0]));
assert.ok(estimates[1].distanceFromClosed !== null &&
  estimates.every(e => e.fingerDrop === null),
  'A single measured lane carries no relative finger drop');

// AT REST the exposed stem IS the reading, measured absolutely on the
// first frame — no calibration wait: the run spans o 0.06..0.14, the
// cap snaps to its bottom, so the distance reads 0.08 (the band
// quantizes the 0.11 stem).
estimates = read(frame([REST, REST, REST]));
for (const estimate of estimates) {
  assert.ok(Math.abs(estimate.distanceFromClosed - 0.08) < 1e-9 &&
    estimate.fraction > 0.6,
    'A resting valve reads its exposed stem on the first frame');
  assert.equal(estimate.fingerDrop, 0,
    'Level resting fingers carry zero relative drop');
}

// A PRESS reads zero THROUGH THE MASS, not through memory: the stem is
// swallowed, the button sits on the cap, and the lane holds zero —
// while the OTHER lanes keep their absolute readings exactly, frame
// after frame: nothing integrates, nothing drifts.
for (let i = 0; i < 20; i += 1) {
  estimates = read(frame([REST, 0, REST]));
  assert.equal(estimates[1].distanceFromClosed, 0,
    'A pressed valve reads zero');
  assert.equal(estimates[1].fraction, 0, 'A pressed valve is fraction 0');
  assert.ok(Math.abs(estimates[0].distanceFromClosed - 0.08) < 1e-9 &&
    Math.abs(estimates[2].distanceFromClosed - 0.08) < 1e-9,
    'Unmoved valves hold their absolute reading while another is pressed');
  // The relative difference in finger height above the cap: the
  // pressed finger sits a full exposed stem below the standing ones.
  assert.ok(Math.abs(estimates[1].fingerDrop - 0.08) < 1e-9 &&
    estimates[0].fingerDrop === 0 && estimates[2].fingerDrop === 0,
    'The pressed finger drops below the highest finger by the stem');
}

// A PARTIAL press reads in between, absolutely.
estimates = read(frame([REST, 0.05, REST]));
assert.ok(estimates[1].distanceFromClosed > 0 &&
  estimates[1].distanceFromClosed < 0.08 &&
  estimates[1].fraction > 0 && estimates[1].fraction < 0.727,
  'A half-pressed valve reads between pressed and rest');
assert.ok(estimates[1].fingerDrop > 0 && estimates[1].fingerDrop < 0.08 &&
  Math.abs(estimates[1].fingerDrop -
    (0.08 - estimates[1].distanceFromClosed)) < 1e-9,
  'A half-pressed finger drops by exactly the lanes\' stem difference');

// RELEASE recovers instantly: the stem reappears and the absolute
// measurement is back, no re-calibration.
estimates = read(frame([REST, REST, REST]));
assert.ok(Math.abs(estimates[1].distanceFromClosed - 0.08) < 1e-9,
  'A released valve reads its stem again immediately');

// FINGER GAPS NEVER FAKE A STEM: the dark gap between two fingers
// carries the same thin-ridge signature but floats high above the
// casing. With valve 2 pressed home, a floating gap is ignored and the
// lane still reads zero; at rest, the stem at the cap outranks the gap
// even though both qualify — the LOWEST run at the cap wins.
const fingerGap = luma => {
  for (let y = 26; y <= 40; y += 1) {
    for (let x = 63; x <= 65; x += 1) luma[y * 128 + x] = 40;
  }
  return luma;
};
estimates = read(fingerGap(frame([REST, 0, REST])));
assert.equal(estimates[1].distanceFromClosed, 0,
  'A floating finger gap never reads as a pressed valve\'s stem');
estimates = read(fingerGap(frame([REST, REST, REST])));
assert.ok(Math.abs(estimates[1].distanceFromClosed - 0.08) < 1e-9,
  'The stem at the cap outranks a finger gap floating above');

// NO FINGERS, STEMS BARE: a horn in the window without a hand reads
// each stem at full exposure — the measurement needs no finger.
estimates = read(frame([REST, REST, REST], [false, false, false]));
for (const estimate of estimates) {
  assert.ok(estimate.distanceFromClosed > 0.08 && estimate.fraction > 0.8,
    'A bare stem reads its full exposure without a finger');
}

// THE HOLD STANDS DOWN: a horn gone from the window reads pressed only
// through the hold window — then null, never pressed forever.
const HOLD = get('STEM_HOLD_FRAMES');
const empty = new Float32Array(128 * 128).fill(200);
for (let i = 0; i < HOLD; i += 1) {
  estimates = read(empty);
  assert.equal(estimates[1].distanceFromClosed, 0,
    'A vanished stem reads pressed through the hold window');
}
assert.ok(allNull(read(empty)),
  'After the hold window the lanes stand down to null');

// Degenerate windows measure nothing and forget: a zero ear ruler, a
// zero pipe, a wrong-size window all read null — and a prior hold
// never survives them.
read(frame([REST, REST, REST]));
context.lumaValue = frame([REST, REST, REST]);
assert.ok(allNull(vm.runInContext(
  'reader.read(lumaValue, 128, 1, 0, 0)', context)),
  'A zero ear ruler reads null');
assert.ok(allNull(vm.runInContext(
  'reader.read(lumaValue, 128, 0, 0, 80)', context)),
  'A zero pipe direction reads null');
assert.ok(allNull(vm.runInContext(
  'reader.read(lumaValue.slice(1), 128, 1, 0, 80)', context)),
  'A wrong-size window reads null');
assert.ok(allNull(read(empty)),
  'The flush forgot the cap: an empty window reads null, not pressed');

// reset() forgets everything.
read(frame([REST, REST, REST]));
vm.runInContext('reader.reset()', context);
assert.ok(allNull(read(empty)),
  'reset() forgets the caps and the hold');

// THE CANVAS WRAPPER crops exactly the capture window, converts to
// luma, negates the facing direction into window pixels, and a window
// JUMP forgets the measured geometry.
const drawCalls = [];
let currentLuma = frame([REST, REST, REST]);
const rgba = () => {
  const data = new Uint8ClampedArray(128 * 128 * 4);
  for (let i = 0; i < 128 * 128; i += 1) {
    data[i * 4] = currentLuma[i];
    data[i * 4 + 1] = currentLuma[i];
    data[i * 4 + 2] = currentLuma[i];
    data[i * 4 + 3] = 255;
  }
  return { data };
};
const stubDoc = {
  createElement: () => ({
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: (...args) => drawCalls.push(args),
      getImageData: () => rgba(),
    }),
  }),
};
context.stubDocValue = stubDoc;
vm.runInContext('globalThis.scanner = new ValveReader(stubDocValue)',
  context);
const video = { videoWidth: 480, videoHeight: 480 };
context.videoValue = video;
const scan = (x, y) => vm.runInContext(
  `scanner.scan(videoValue, ${x}, ${y}, 153.6, -1, 0, 0.2)`, context);
estimates = scan(100, 120);
assert.ok(Math.abs(estimates[1].distanceFromClosed - 0.08) < 1e-9,
  'The wrapper reads the fixture through the canvas');
const draw = drawCalls[0];
assert.ok(draw && draw[0] === video && draw[1] === 100 && draw[2] === 120 &&
  draw[3] === 153.6 && draw[4] === 153.6 && draw[5] === 0 && draw[6] === 0 &&
  draw[7] === 128 && draw[8] === 128,
  'The wrapper crops exactly the capture window into the read square');
// The scanned window is left for the dataset capture — consume-once,
// in the window's own pixel axes.
const taken = vm.runInContext('scanner.takeCapturedWindow()', context);
assert.ok(taken && taken.image && taken.pipeX === 1 && taken.pipeY === 0 &&
  Math.abs(taken.earSpanPx - 80) < 1e-9,
  'A scan leaves its window for the dataset capture, in window pixels');
assert.equal(vm.runInContext('scanner.takeCapturedWindow()', context), null,
  'The captured window is consume-once: stale frames never re-serve');
currentLuma = frame([REST, 0, REST]);
estimates = scan(100, 120);
assert.equal(estimates[1].distanceFromClosed, 0,
  'A steady window keeps its cap: a press reads zero');
currentLuma = empty;
estimates = scan(300, 120);
assert.ok(allNull(estimates),
  'A window jump forgets the measured geometry: a bare jumped window ' +
  'reads null, never pressed');
// A dimensionless video measures nothing.
video.videoWidth = 0;
assert.ok(allNull(scan(300, 120)), 'A dimensionless video reads null');
assert.equal(vm.runInContext('scanner.takeCapturedWindow()', context), null,
  'A scan that read nothing leaves no window for the capture');

console.log('Valve-reader checks passed: each valve\'s position is ' +
  'measured ABSOLUTELY every frame as the DISTANCE FROM THE BUTTON TO ' +
  'THE CASING — the exposed stem\'s thin dark ridge found by min-side ' +
  'contrast across the lateral seek window, the run bottom teaching ' +
  'the quasi-static cap line and the run top reading the button — so ' +
  'nothing integrates and nothing drifts: presses read zero through ' +
  'the vanished stem (held, then standing down to null), partial ' +
  'presses read in between, bare stems read without a finger, ' +
  'degenerate windows and jumps forget the geometry, reset() forgets ' +
  'everything, and the canvas wrapper crops exactly the capture window. ' +
  'Each measured valve also carries its FINGER DROP — the relative ' +
  'difference in finger height above the cap, the lanes\' stem ' +
  'difference below the highest measured finger (null without a ' +
  'second measured lane), with no skin model anywhere.');
