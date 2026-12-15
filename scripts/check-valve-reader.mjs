// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the valve reader — the third narrow pixel
// measurement: inside the valve crop's already-located capture window,
// THE STEMS ARE A FIXED DISTANCE FROM THE MOUTHPIECE, so the reader fits
// the valve bank only near the seat it is handed (valve 2's place on
// the pipe line): three lanes at the fixed spacing, one foot line, one
// stem axis, at least two exposed stems — thin straight ridges by
// min-side contrast — AND the casing cap's luma step across the foot.
// Each valve's position is MEASURED EVERY FRAME as the exposed stem's
// length, and THE STEMS ARE REMEMBERED so their highlights hold still:
// in source pixels, following each measurement with bounded lag and
// converging exactly, a lane bridging a few missed frames before it
// reads pressed, and a jumped foot moving only once the next frame
// agrees. A remembered bank keeps valve identity: a lone stem keeps
// its lane, a two-stem bank cannot slide a lane, and all-pressed
// fingerings read zero while the cap still shows — but a window without
// the cap never reads pressed: null once the stem memory runs out.
// Stubbed canvas — no webcam, no DOM.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// Imported as a native module: the bank fit sweeps every grid cell per
// tilt, and a vm context's global lookups make that many times slower.
const source = stripTypeScriptTypes(readFileSync(
  new URL('../src/tracking/valveReader.ts', import.meta.url), 'utf8'),
{ mode: 'transform' });
const module = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const {
  ValveReader, VALVE_STROKE_EAR_SPANS, STEM_HOLD_FRAMES, STEM_MEMORY_FRAMES,
  STEM_SLACK_EAR_SPANS, findBellTubeReference,
} = module;

// A pure-core reader: the canvas is never touched by read().
const nullDoc = { createElement: () => ({ getContext: () => null }) };
const reader = new ValveReader(nullDoc);
const read = (luma, _seatOffsetX = 0, _seatOffsetY = 0,
  target = reader, placement = undefined) =>
  target.read(luma, 128, 80, placement, { x: 64, y: 64 });

// The fixture: a 128-square window, pipe direction (1, 0) — the travel
// axis points screen-up — one ear span 80 px, the seat at the window
// centre. Lane centres sit at x 51, 64, 77 on the pipe line y 64.
// Background 200; the casing slab (luma 70) spans y in [60, 96]; each
// exposed stem is a 3-px dark column (luma 40) rising h ear spans above
// the cap line at y 60; the button and fingertip are a wide mid-luma
// block (130) sitting on the stem's top (on the cap itself when pressed
// home). A resting 0.11 stem shows 8 clear rows under its button.
const LANE_X = [51, 64, 77];
const frame = (stems, buttons = [true, true, true]) => {
  const luma = new Float32Array(128 * 128).fill(200);
  for (let y = 48; y <= 52; y += 1) {
    for (let x = 18; x <= 110; x += 1) {
      luma[y * 128 + x] = y === 50 ? 40 : 200;
    }
  }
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
// The same fixture moved inside the window; the seat stays put unless
// the caller says otherwise.
const shifted = (image, dx, dy) => {
  const out = new Float32Array(image.length).fill(200);
  for (let y = 0; y < 128; y += 1) {
    for (let x = 0; x < 128; x += 1) {
      if (x + dx >= 0 && x + dx < 128 && y + dy >= 0 && y + dy < 128) {
        out[(y + dy) * 128 + x + dx] = image[y * 128 + x];
      }
    }
  }
  return out;
};
const REST = 0.11;
const RESTING = 0.1;
const empty = new Float32Array(128 * 128).fill(200);
const near = (a, b) => Math.abs(a - b) < 1e-9;
const allNull = estimates => estimates.every(
  e => e.distanceFromClosed === null && e.fraction === null &&
    e.fingerDrop === null && e.measurement === undefined);
const measured = estimates => estimates.filter(e => e.measurement).length;
const onStem = (estimate, x) => {
  const m = estimate.measurement;
  return m && Math.abs(m.topX - x) <= 1.5 && Math.abs(m.bottomX - x) <= 1.5 &&
    m.bottomY > m.topY;
};
// Reads the same window `count` times, returning the last estimates.
const repeat = (count, readOnce) => {
  let last = null;
  for (let i = 0; i < count; i += 1) last = readOnce();
  return last;
};
// A remembered stem bridges exactly STEM_MEMORY_FRAMES missed frames:
// it still shows its resting stem on each of them (never pressed, never
// null), and the next frame the lane stands down.
const bridges = (readOnce, lanes, message) => {
  for (let i = 0; i < STEM_MEMORY_FRAMES; i += 1) {
    const estimates = readOnce();
    lanes.forEach(lane => assert.ok(
      near(estimates[lane].distanceFromClosed, RESTING) &&
        estimates[lane].measurement, message));
  }
  return readOnce();
};

assert.ok(Math.abs(VALVE_STROKE_EAR_SPANS - 0.11) < 1e-12,
  'The fixed stroke is a real valve\'s 0.6 inch on the ear ruler');

// THE BELL TUBE: above the left palm, the longest strong line wins over
// shorter background edges. The line is orthogonal to the stem axis.
const bellLuma = new Float32Array(128 * 128).fill(180);
for (let y = 48; y <= 52; y += 1) {
  for (let x = 18; x <= 110; x += 1) {
    bellLuma[y * 128 + x] = y === 50 ? 40 : 180;
  }
}
for (let y = 70; y <= 72; y += 1) {
  for (let x = 58; x <= 70; x += 1) bellLuma[y * 128 + x] = 140;
}
const bell = findBellTubeReference(
  bellLuma, 128, 64, 64, 64);
assert.ok(bell && bell.endX - bell.startX > 50 &&
  Math.abs(bell.startY - bell.endY) <= 2,
  'The longest line above the left palm is marked as the bell tube');

// A bare window reads nothing: no stems, no cap, no claims.
assert.ok(allNull(read(empty)), 'A bare window reads null on every valve');

// AT REST the exposed stem IS the reading, measured absolutely on the
// first frame, each line on its own stem.
let estimates = read(frame([REST, REST, REST]));
console.log(estimates.map(e => e.distanceFromClosed), estimates[0].orthogonalReference);
estimates.forEach((estimate, i) => {
  assert.ok(near(estimate.distanceFromClosed, RESTING) &&
    near(estimate.fraction, RESTING / 0.11) && estimate.fingerDrop === 0,
  'A resting valve reads its exposed stem on the first frame');
  assert.equal(estimate.fingerTip, true,
    'A fingertip-sized button mass is found on top of a resting stem');
  assert.ok(estimate.fingerTipPoint &&
    Math.abs(estimate.fingerTipPoint.x - LANE_X[i]) <= 1.5 &&
    estimate.fingerTipPoint.y < 60,
    'Fingertip evidence carries a visible point at the stem top');
  assert.ok(onStem(estimate, LANE_X[i]) &&
    Math.abs(estimate.measurement.bottomY - 59) <= 1 &&
    Math.abs(estimate.measurement.topY - 52) <= 1,
  `Valve ${i + 1}'s line runs up its own stem from the cap`);
});

// The window centre need not be the seat: the crop tells the reader
// where valve 2 should stand.
estimates = read(shifted(frame([REST, REST, REST]), 0, 20), 0, 0.25,
  new ValveReader(nullDoc));
assert.ok(estimates.every(e => near(e.distanceFromClosed, RESTING)),
  'An off-centre seat reads all valves at its own offset');

// THE STEMS ARE A FIXED DISTANCE FROM THE MOUTHPIECE: the bank may sit
// a little off the seat (the contact lags the real mouthpiece) ...
const fixedReach = new ValveReader(nullDoc);
estimates = read(shifted(frame([REST, REST, REST]), 12, 0), 0, 0, fixedReach);
assert.equal(measured(estimates), 3, 'A bank a little off the seat is found');
estimates.forEach((estimate, i) => assert.ok(onStem(estimate, LANE_X[i] + 12),
  `Valve ${i + 1} keeps its identity on the nearby bank`));
// ... but the same horn half an ear span farther along the pipe is not
// where the valves are, and reads nothing — until the seat says so.
const farBank = shifted(frame([REST, REST, REST]), 40, 0);
assert.ok(allNull(read(farBank, 0, 0, new ValveReader(nullDoc))),
  'A complete valve pattern off the fixed reach is not read');
estimates = read(farBank, 0.5, 0, new ValveReader(nullDoc));
estimates.forEach((estimate, i) => assert.ok(onStem(estimate, LANE_X[i] + 40),
  'The same bank reads once the seat stands at its reach'));
assert.ok(allNull(read(shifted(frame([REST, REST, REST]), 0, -44), 0, 0,
  new ValveReader(nullDoc))),
'A complete valve pattern far above the pipe line is not read');

// VALVE IDENTITY: the reach tolerance spans more than one valve
// spacing, so two stems alone are ambiguous — a fresh reader puts this
// pair on the lanes nearest the seat ...
const pair = shifted(frame([REST, REST, 0]), 12, 0);
estimates = read(pair, 0, 0, new ValveReader(nullDoc));
assert.ok(onStem(estimates[1], LANE_X[0] + 12) &&
  onStem(estimates[2], LANE_X[1] + 12),
'Without memory a two-stem bank takes the lanes nearest the seat');
// ... but a remembered three-stem bank keeps each stem on its own valve
// (valve 3, its stem gone, bridges its memory, then reads pressed).
estimates = bridges(() => read(pair, 0, 0, fixedReach), [2],
  'A lane missing its stem keeps its remembered stem through the memory');
assert.ok(onStem(estimates[0], LANE_X[0] + 12) &&
  onStem(estimates[1], LANE_X[1] + 12) &&
  estimates[2].distanceFromClosed === 0,
'The remembered bank keeps a two-stem fingering on valves 1 and 2');
// A lone stem cannot found a bank, but keeps its lane on a remembered one.
const lone = shifted(frame([0, REST, 0]), 12, 0);
assert.ok(allNull(read(lone, 0, 0, new ValveReader(nullDoc))),
  'A lone stem never founds a bank');
estimates = bridges(() => read(lone, 0, 0, fixedReach), [0],
  'Valve 1 bridges its memory before reading pressed');
assert.ok(onStem(estimates[1], LANE_X[1] + 12) &&
  estimates[0].distanceFromClosed === 0 &&
  estimates[2].distanceFromClosed === 0,
'On the remembered bank a lone stem keeps valve 2; the others read pressed');

// THE CASING CAP: three free-standing lines with exactly the stems'
// spacing and length — shirt seams, a wall's slats — are not a horn.
const seams = frame([REST, REST, REST], [false, false, false]);
seams.fill(200, 60 * 128);
const capReader = new ValveReader(nullDoc);
assert.ok(allNull(read(seams, 0, 0, capReader)),
  'Three free-standing lines are not a horn');
assert.equal(measured(read(frame([REST, REST, REST]), 0, 0, capReader)), 3,
  'The same three stems standing on the casing are measured');
assert.ok(allNull(bridges(() => read(seams, 0, 0, capReader), [0, 1, 2],
  'Removing the casing never reads pressed: the stems bridge their memory')),
'Removing the casing stops the readings once the stem memory runs out');

// Polished stems brighter than their surround read the same way, and
// sensor noise forms no bank.
const reflective = Float32Array.from(frame([REST, REST, REST]),
  value => 255 - value);
assert.ok(read(reflective, 0, 0, new ValveReader(nullDoc))
  .every((estimate, i) => onStem(estimate, LANE_X[i])),
'Bright stems on a dark casing read as well');
const globallyBrighter = Float32Array.from(frame([REST, REST, REST]),
  value => Math.min(255, value + 70));
assert.ok(read(globallyBrighter, 0, 0, new ValveReader(nullDoc))
  .every((estimate, i) => onStem(estimate, LANE_X[i])) &&
  near(read(globallyBrighter, 0, 0, new ValveReader(nullDoc))[1]
    .distanceFromClosed, RESTING),
'A globally brighter exposure keeps the same stem reading');
const lowExposure = Float32Array.from(frame([REST, REST, REST]),
  value => 128 + (value - 128) * 0.35);
assert.ok(read(lowExposure, 0, 0, new ValveReader(nullDoc))
  .every((estimate, i) => onStem(estimate, LANE_X[i])) &&
  near(read(lowExposure, 0, 0, new ValveReader(nullDoc))[1]
    .distanceFromClosed, RESTING),
'Low exposure contrast is normalized instead of losing the stems');
let seed = 173;
const noisy = Float32Array.from({ length: 128 * 128 }, () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return 116 + 24 * seed / 2 ** 32;
});
assert.ok(allNull(new ValveReader(nullDoc).read(noisy, 128, 64,
  undefined, { x: 64, y: 90 })),
  'Sensor noise in the inset does not form a valve bank');
const weakRidge = frame([REST, REST, REST]);
for (let y = 52; y <= 59; y += 1) {
  for (const x of LANE_X) {
    weakRidge[y * 128 + x - 1] = 196;
    weakRidge[y * 128 + x] = 196;
    weakRidge[y * 128 + x + 1] = 196;
  }
}
assert.ok(allNull(read(weakRidge, 0, 0, new ValveReader(nullDoc))),
  'A barely visible line does not become a valve stem');

// A PRESS reads zero once the pressed lane's memory runs out (the stem
// is swallowed, the button sits on the cap) — while the OTHER lanes
// keep their readings exactly, frame after frame: nothing drifts.
for (let i = 0; i < 20; i += 1) {
  estimates = read(frame([REST, 0, REST]));
  assert.ok(near(estimates[0].distanceFromClosed, RESTING) &&
    near(estimates[2].distanceFromClosed, RESTING),
  'Unmoved valves hold their absolute reading while another is pressed');
  if (i < STEM_MEMORY_FRAMES) {
    assert.ok(near(estimates[1].distanceFromClosed, RESTING) &&
      onStem(estimates[1], LANE_X[1]),
    'A just-pressed valve first bridges its remembered stem');
    continue;
  }
  assert.ok(estimates[1].distanceFromClosed === 0 &&
    estimates[1].fraction === 0 && estimates[1].measurement,
  'A pressed valve reads zero and keeps a line from its detected fingertip');
  assert.equal(estimates[1].fingerTip, true,
    'A fingertip-sized button mass is found over a pressed stem');
  // The relative difference in finger height above the cap.
  assert.ok(near(estimates[1].fingerDrop, RESTING) &&
    estimates[0].fingerDrop === 0 && estimates[2].fingerDrop === 0,
  'The pressed finger drops below the highest finger by the stem');
}

// A PARTIAL press reads in between, absolutely.
estimates = read(frame([REST, 0.08, REST]));
assert.ok(estimates[1].distanceFromClosed > 0 &&
  estimates[1].distanceFromClosed < RESTING &&
  estimates[1].fraction > 0 && estimates[1].fraction < RESTING / 0.11 &&
  near(estimates[1].fingerDrop, RESTING - estimates[1].distanceFromClosed),
'A half-pressed valve reads between pressed and rest, its finger ' +
  'dropped by exactly the lanes\' stem difference');

// RELEASE passes through with bounded lag and converges exactly.
estimates = read(frame([REST, REST, REST]));
assert.ok(estimates[1].distanceFromClosed < RESTING &&
  RESTING - estimates[1].distanceFromClosed <= STEM_SLACK_EAR_SPANS + 1e-9,
'A released valve lags its stem by at most the slack');
estimates = repeat(80, () => read(frame([REST, REST, REST])));
assert.ok(near(estimates[1].distanceFromClosed, RESTING),
  'A released valve converges exactly onto its stem: no drift, no bias');

// FINGER GAPS NEVER FAKE A STEM: the dark gap between two fingers has
// the stem's thin-ridge signature but floats above the casing cap.
const fingerGap = luma => {
  for (let y = 26; y <= 40; y += 1) {
    for (let x = 63; x <= 65; x += 1) luma[y * 128 + x] = 40;
  }
  return luma;
};
estimates = repeat(STEM_MEMORY_FRAMES + 1,
  () => read(fingerGap(frame([REST, 0, REST]))));
assert.equal(estimates[1].distanceFromClosed, 0,
  'A floating finger gap never reads as a pressed valve\'s stem');
estimates = read(fingerGap(frame([REST, REST, REST])));
assert.ok(near(estimates[1].distanceFromClosed, RESTING),
  'The stem standing on the cap outranks a finger gap above it');

// NO FINGERS, STEMS BARE: the measurement needs no finger.
estimates = read(frame([REST, REST, REST], [false, false, false]));
assert.ok(estimates.every(e => e.distanceFromClosed > RESTING &&
  e.fraction > 0.9), 'A bare stem reads its full exposure');

// THE HOLD: with every valve pressed no stem shows, yet the remembered
// bank's cap still does — the fingering reads all-pressed (once the
// stems' memory runs out) through the hold, then stands down to null,
// never pressed forever ...
reader.reset();
read(frame([REST, REST, REST]));
const allPressed = frame([0, 0, 0]);
estimates = bridges(() => read(allPressed), [0, 1, 2],
  'Just-pressed valves first bridge their remembered stems');
for (let i = STEM_MEMORY_FRAMES + 1; i < STEM_HOLD_FRAMES; i += 1) {
  assert.ok(estimates.every(e => e.distanceFromClosed === 0 &&
    !e.measurement), 'All valves pressed read zero through the hold');
  estimates = read(allPressed);
}
assert.ok(estimates.every(e => e.distanceFromClosed === 0 &&
  !e.measurement), 'All valves pressed read zero to the end of the hold');
assert.ok(allNull(read(allPressed)),
  'After the hold the lanes stand down to null');
// ... and a horn gone from the window bridges its remembered stems,
// then reads null — never pressed.
read(frame([REST, REST, REST]));
assert.ok(allNull(bridges(() => read(empty), [0, 1, 2],
  'A vanished horn bridges its remembered stems, never pressed')),
'A vanished horn reads null once the stem memory runs out');

// THE STEMS ARE REMEMBERED IN SOURCE PIXELS: a window moving over a
// still horn leaves a bridged stem on the horn, not where the window
// went (here two source pixels per window pixel).
const sourceReader = new ValveReader(nullDoc);
const before = read(frame([REST, REST, REST]), 0, 0, sourceReader,
  { x: 100, y: 50, scale: 2 })[1].measurement;
const after = read(shifted(frame([REST, 0, REST]), -4, 0), 0, 0, sourceReader,
  { x: 108, y: 50, scale: 2 })[1];
assert.ok(after.measurement &&
  near(108 + 2 * after.measurement.bottomX, 100 + 2 * before.bottomX) &&
  near(50 + 2 * after.measurement.bottomY, 50 + 2 * before.bottomY) &&
  near(after.distanceFromClosed, RESTING),
'A bridged stem stays on the still horn in the video as the window moves');

// A stem moving within the jump limit follows with AT MOST THE SLACK of
// lag.
const placeA = frame([REST, REST, REST]);
const truthA = read(placeA, 0, 0, new ValveReader(nullDoc));
const moved = shifted(placeA, 4, 0);
const truthMoved = read(moved, 0, 0, new ValveReader(nullDoc));
const slackPx = STEM_SLACK_EAR_SPANS * 80;
const lagReader = new ValveReader(nullDoc);
read(placeA, 0, 0, lagReader);
estimates = read(moved, 0, 0, lagReader);
estimates.forEach((estimate, i) => {
  const lag = truthMoved[i].measurement.bottomX - estimate.measurement.bottomX;
  assert.ok(lag > 0 && lag <= slackPx + 1e-9,
    'A moving stem follows with at most the slack of lag');
});

// A JUMP moves a stem only once the next frame agrees: a fit
// alternating between two placements never drags the highlights back
// and forth ...
const placeB = shifted(placeA, 8, 0);
const truthB = read(placeB, 0, 0, new ValveReader(nullDoc));
const feet = estimates => estimates.map(e => e.measurement &&
  [e.measurement.bottomX, e.measurement.bottomY]);
const closerTo = (estimates, truth, other) => estimates.every((e, i) => {
  const m = e.measurement;
  if (!m) return false;
  const gap = t => Math.hypot(m.bottomX - t[i].measurement.bottomX,
    m.bottomY - t[i].measurement.bottomY);
  return gap(truth) < gap(other);
});
const jumpReader = new ValveReader(nullDoc);
let previous = read(placeA, 0, 0, jumpReader);
for (let i = 0; i < 8; i += 1) {
  estimates = read(i % 2 ? placeA : placeB, 0, 0, jumpReader);
  assert.ok(closerTo(estimates, truthA, truthB),
    'An alternating fit never drags the remembered stems to the other place');
  if (i % 2 === 0) {
    assert.deepEqual(feet(estimates), feet(previous),
      'A jumped frame holds the stems exactly where they were');
  }
  previous = estimates;
}
assert.deepEqual(feet(read(placeB, 0, 0, jumpReader)), feet(previous),
  'A first jumped frame holds the stems');
assert.ok(closerTo(read(placeB, 0, 0, jumpReader), truthB, truthA),
  'A jump the next frame confirms moves the stems there');
// ... but a stem the window carried there is no jump: the crop follows
// the horn, so a fast real move passes straight through — and once it
// stops, the stems converge exactly onto the measurement: no drift.
const carryReader = new ValveReader(nullDoc);
read(placeA, 0, 0, carryReader, { x: 0, y: 0, scale: 1 });
const carried = { x: 8, y: 0, scale: 1 };
estimates = read(placeA, 0, 0, carryReader, carried);
estimates.forEach((estimate, i) => {
  const lag = truthA[i].measurement.bottomX - estimate.measurement.bottomX;
  assert.ok(lag > 0 && lag <= slackPx + 1e-9,
    'A stem carried with the window follows at once, within the slack');
});
estimates = repeat(80, () => read(placeA, 0, 0, carryReader, carried));
estimates.forEach((estimate, i) => {
  const [m, t] = [estimate.measurement, truthA[i].measurement];
  assert.ok(near(m.bottomX, t.bottomX) && near(m.bottomY, t.bottomY) &&
    near(m.topX, t.topX) && near(m.topY, t.topY),
  'A stopped stem converges exactly onto its measurement: no drift');
});

// Degenerate windows measure nothing and forget the bank.
read(frame([REST, REST, REST]));
const resting = frame([REST, REST, REST]);
assert.ok(allNull(reader.read(resting, 128, 0,
  undefined, { x: 64, y: 90 })),
  'A zero ear ruler reads null');
assert.ok(allNull(reader.read(resting, 128, 80,
  undefined, { x: 64, y: 90 })),
  'A zero pipe direction reads null');
assert.ok(allNull(reader.read(resting.slice(1), 128, 80,
  undefined, { x: 64, y: 90 })),
  'A wrong-size window reads null');
assert.ok(allNull(read(allPressed)),
  'The flush forgot the bank: an all-pressed window reads null');

// reset() forgets everything.
read(frame([REST, REST, REST]));
reader.reset();
assert.ok(allNull(read(allPressed)), 'reset() forgets the bank');

// THE CANVAS WRAPPER crops exactly the capture window, converts to
// luma, negates the pipe direction into window pixels, reads only with
// a located pipe, and a window JUMP forgets the bank.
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
const scanner = new ValveReader(stubDoc);
const video = { videoWidth: 480, videoHeight: 480 };
const scan = (x, y, pipeLocated = true, witness = null) =>
  scanner.scan(video, x, y, 153.6, -1, 0, 0.2, 0, 0,
    pipeLocated, witness);
estimates = scan(100, 120);
assert.ok(near(estimates[1].distanceFromClosed, RESTING),
  'The wrapper reads the fixture through the canvas');
const matched = scan(100, 120, true, {
  left: { x: (100 + 63 / 128 * 153.6) / 480,
    y: (120 + 52 / 128 * 153.6) / 480 },
  right: { x: (100 + 63 / 128 * 153.6) / 480,
    y: (120 + 52 / 128 * 153.6) / 480 },
});
assert.ok(matched.some(e => e.fingerTipMatched === true),
  'A right-hand fingertip candidate matches the left-hand color witness');
const leftOnly = scan(100, 120, true, {
  left: { x: (100 + 63 / 128 * 153.6) / 480,
    y: (120 + 52 / 128 * 153.6) / 480 },
});
assert.ok(leftOnly.some(e => e.fingerTipMatched === true),
  'The left-hand patch keeps sampling before a right-hand witness is visible');
const draw = drawCalls[0];
assert.ok(draw && draw[0] === video && draw[1] === 100 && draw[2] === 120 &&
  draw[3] === 153.6 && draw[4] === 153.6 && draw[5] === 0 && draw[6] === 0 &&
  draw[7] === 128 && draw[8] === 128,
'The wrapper crops exactly the capture window into the read square');
// The scanned window is left for the dataset capture — consume-once,
// in the window's own pixel axes.
const taken = scanner.takeCapturedWindow();
assert.ok(taken && taken.image && taken.pipeX === 1 && taken.pipeY === 0 &&
  near(taken.earSpanPx, 80),
'A scan leaves its window for the dataset capture, in window pixels');
assert.equal(scanner.takeCapturedWindow(), null,
  'The captured window is consume-once: stale frames never re-serve');
assert.ok(allNull(scan(100, 120, false)),
  'Without a located pipe nothing is read, even on convincing stem pixels');
assert.ok(scanner.takeCapturedWindow()?.image,
  'Unlocated frames still supply the raw dataset image without estimates');
currentLuma = allPressed;
assert.ok(allNull(scan(100, 120)),
  'Losing the pipe forgot the bank: an all-pressed window reads null');
currentLuma = frame([REST, REST, REST]);
scan(100, 120);
currentLuma = allPressed;
assert.ok(repeat(STEM_MEMORY_FRAMES + 1, () => scan(100, 120))
  .every(e => e.distanceFromClosed === 0),
'A steady window keeps its bank: all pressed reads zero');
assert.ok(allNull(scan(300, 120)),
  'A window jump forgets the bank: the same pixels read null');
video.videoWidth = 0;
assert.ok(allNull(scan(300, 120)), 'A dimensionless video reads null');
assert.equal(scanner.takeCapturedWindow(), null,
  'A scan that read nothing leaves no window for the capture');

console.log('Valve-reader checks passed: the valve bank is fitted only ' +
  'at the fixed stem reach along the located pipe (a bank half an ear ' +
  'span off reads nothing until the seat says so), on one foot line ' +
  'and stem axis, with at least two exposed stems AND the casing cap ' +
  'beneath them — free-standing lines, finger gaps, and noise never ' +
  'read. Each valve\'s position is measured as its exposed stem and ' +
  'remembered in source pixels: bounded lag, exact convergence, a few ' +
  'missed frames bridged, alternating jumps ignored until confirmed, ' +
  'window-carried moves passed through; a remembered bank keeps valve ' +
  'identity for lone and paired stems, all-pressed fingerings read ' +
  'zero through the hold while the cap shows, a vanished horn reads ' +
  'null once its memory runs out, degenerate windows, a lost pipe, and ' +
  'window jumps forget the bank and stems, reset() forgets everything, ' +
  'and the canvas wrapper crops exactly the capture window.');
