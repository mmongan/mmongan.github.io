// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the horn line detector: the LONGEST STRAIGHT LINE
// connected to the mouth identifies the trumpet being played. Synthetic
// luminance grids with painted tube lines drive the pure core: an aligned
// line reads angle zero, a tilted line converges onto its angle, a line
// BETWEEN fan rays settles on its true angle (Theil–Sen regression), the
// LONGER of two lines wins, a line DIRECTLY CONNECTED to the mouth beats a
// longer detached one, a short stub is not a horn, a noisy blank wall is
// not a horn (the absolute floors), a LADDER of station-spaced dashes
// cannot stitch into a horn (hysteresis linking + off-center cost) while a
// real line beats it, the APPEARANCE templates re-acquire the SAME bright
// horn over a dark twin, a one-station occlusion is forgiven, no line
// decays the angle back to the geometric aim, a frame gap forgets the
// tracked state, a line must pass THROUGH a hand part AT THE GRIP'S
// DISTANCE (between the mouth and the bell — a hand at the lips or out at
// the bell admits nothing, and a line stopping short merely points at a
// hand), a line crossing the head is behind it, the BELL is the
// ellipse the chords actually FIT (a constant-width bar is rejected, a
// dark bell confirms) at the trumpet's fixed length, and the TUBES of the
// trumpet emanating from the mouth — the parallel bundle across the
// tracked line — are reported with their extents and offsets (gaps,
// clutter, and short dashes are not tubes; a merely held line reports
// none). No DOM, no video, no canvas.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of [
  '../src/tracking/hornLineTracker.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// A synthetic luminance grid: a flat background with painted straight
// bands, each from (x0, y0) along a unit direction with its own value.
const WIDTH = 320;
const HEIGHT = 180;
const makeGrid = (lines, background = 10) => {
  const data = new Array(WIDTH * HEIGHT).fill(background);
  for (const {
    x0, y0, dx, dy, from = 0, length, halfWidth, value = 220,
  } of lines) {
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const px = x - x0;
        const py = y - y0;
        const along = px * dx + py * dy;
        const across = -px * dy + py * dx;
        if (along >= from && along <= length && Math.abs(across) <= halfWidth) {
          data[y * WIDTH + x] = value;
        }
      }
    }
  }
  return { data, width: WIDTH, height: HEIGHT };
};
// The probe: mouth at grid (60, 90), geometric aim straight +x, a 30-pixel
// ear span, one hand 1.5 spans out along the aim (at the grip's distance,
// so the whole fan passes the hand gate), no forearms, searching the full
// horn.
const SPAN = 30;
const probe = {
  mouthX: 60, mouthY: 90,
  handsX: [60 + 1.5 * SPAN], handsY: [90],
  aimX: 1, aimY: 0,
  armsX: [], armsY: [],
  spanPixels: SPAN, lengthSpans: 4.4,
};
const lineAt = (angle, lengthSpans, fromSpans = 0, value = 220) => ({
  x0: 60, y0: 90, dx: Math.cos(angle), dy: Math.sin(angle),
  from: fromSpans * SPAN, length: lengthSpans * SPAN, halfWidth: 2, value,
});
const detect = (detector, grid, count, startMs = 0, probeValue = probe) => {
  context.probeValue = probeValue;
  context.detectorValue = detector;
  let fit = null;
  for (let frame = 0; frame < count; frame++) {
    context.gridValue = grid;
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
// Sub-bin measurement is continuous: "zero" means well under a thousandth
// of a radian, not bitwise zero.
assert.ok(Math.abs(fit.angleOffset) < 1e-3, 'An aligned horn reads angle zero');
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

// SUB-STEP PRECISION: a line BETWEEN two fan rays settles onto its true
// angle instead of oscillating between the neighbouring rays — the winning
// run's stations MEASURED where the line lies, and the Theil–Sen slope of
// their offsets refines the fan's quantized angle continuously.
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0.33, 4.4)]), 20);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.33) < 0.015,
  'A line between fan rays settles on its true angle (regression refinement)');

// AIM JITTER DOES NOT SHAKE THE LINE: the lock is on the IMAGE line — when
// the geometric aim wobbles, the stored offset REBASES so the absolute
// drawn direction (aim + offset) stays on the painted line, immediately.
detector = new Detector();
detect(detector, makeGrid([lineAt(0, 4.4)]), 5);
const wobble = 0.12;
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 1, 5 * 33,
  { ...probe, aimX: Math.cos(wobble), aimY: Math.sin(wobble) });
assert.ok(fit.seen && Math.abs(wobble + fit.angleOffset) < 0.02,
  'An aim wobble rebases the offset: the drawn direction holds still');

// THE LONGEST LINE WINS: a short bright line along the aim loses to a
// longer line at an angle — length identifies the horn, not alignment.
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 2.0), lineAt(0.3, 4.4)]), 15);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.3) < 0.02,
  'Of two lines from the mouth, the LONGER one is the trumpet');

// DIRECT CONNECTION TO THE MOUTH WINS: of two admitted lines, one touching
// the mouth and a LONGER one the fan only picks up past the first station,
// the connected one is the horn — the real horn touches the lips, a line
// hanging in the background does not. (The lines sit on opposite sides of
// the aim so the detached ray's first station stays genuinely dark.) Alone,
// the detached line is still found: one leading miss is forgiven.
const detached = lineAt(0.375, 4.4, 1.2); // starts past the first station
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(-0.3, 2.4), detached]), 15);
assert.ok(fit.seen && Math.abs(fit.angleOffset + 0.3) < 0.03,
  'A line connected at the mouth beats a longer line that is not');
detector = new Detector();
fit = detect(detector, makeGrid([detached]), 15);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.375) < 0.03,
  'Alone, a line picked up past the first station is still the horn');

// A short stub supports too few stations to be a horn.
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 1.4)]), 3);
assert.ok(!fit.seen, 'A short stub is not the horn');

// A BLANK WALL IS NOT A HORN: contrast is deviation-normalized, so without
// the absolute raw floors a featureless wall's sensor grain would read as
// full-length lines (and a bell). A flat grid with faint noise detects
// nothing — while a real tube painted over that same grain is still the
// horn, at its own angle.
let seed = 42;
const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const noisy = lines => {
  const grid = makeGrid(lines);
  for (let i = 0; i < grid.data.length; i++) grid.data[i] += (rand() * 2 - 1) * 2;
  return grid;
};
detector = new Detector();
fit = detect(detector, noisy([]), 10);
assert.ok(!fit.seen && !fit.bellSeen,
  'A blank wall with sensor grain is no horn and no bell');
detector = new Detector();
fit = detect(detector, noisy([lineAt(0.3, 4.4)]), 15);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.3) < 0.03,
  'A real tube over the same grain is still the horn, at its own angle');

// A LADDER OF DASHES IS NOT A LINE: bright dashes at every station,
// alternating across offsets, each would support its station alone — but
// HYSTERESIS LINKING refuses the alternation (each jump is a miss) and the
// off-center cost drops what survives, so a genuinely straight (shorter,
// tilted) line wins. The old longest-run-of-anything scoring would have
// stitched the ladder and kept the horn on the aim axis.
const ladder = [];
for (let dash = 0; ; dash++) {
  const along = FIRST + dash * STEP;
  if (along > 4.4 + 1e-9) break;
  ladder.push({
    x0: 60 + along * SPAN,
    y0: 90 + (dash % 2 === 0 ? 1 : -1) * 0.18 * SPAN,
    dx: 1, dy: 0,
    from: -0.15 * SPAN, length: 0.15 * SPAN, halfWidth: 2,
  });
}
detector = new Detector();
fit = detect(detector, makeGrid([...ladder, lineAt(0.3, 2.7)]), 20);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.3) < 0.03,
  'A station-spaced dash ladder cannot stitch into the horn: the real line wins');

// THE APPEARANCE LOCK RE-ACQUIRES THE SAME HORN: after tracking a BRIGHT
// line, a bright line and an equally long dark line appear symmetrically
// about the aim — geometry ties exactly (same support, same switch cost),
// and without the learned templates the fan-order tie-break would pick the
// dark side. The templates (learned normalized profiles) match only the
// bright line, so the lock follows the SAME physical horn.
detector = new Detector();
detect(detector, makeGrid([lineAt(0, 4.4)], 120), 12);
const twins = makeGrid(
  [lineAt(0.15, 4.4), lineAt(-0.15, 4.4, 0, 20)], 120);
fit = detect(detector, twins, 6, 12 * 33);
assert.ok(fit.seen && fit.angleOffset > 0.05,
  'The appearance templates steer re-acquisition onto the SAME bright horn');

// A one-station occlusion (a hand crossing the tube) does not end the run.
detector = new Detector();
const occluded = makeGrid([
  lineAt(0, 1.5), lineAt(0, 4.4, 2.1), // a gap exactly one station wide
]);
fit = detect(detector, occluded, 1);
assert.ok(fit.seen && Math.abs(fit.lengthSpans - lastStation) < 1e-9,
  'A single occluded station is forgiven: the run reaches past it');

// No line: the horn is a physical object, so the LAST KNOWN fit stays in
// use — a dropout (motion blur, a crossing hand) does not blink the horn —
// and only past the hold is the line not seen, the tracked angle DECAYING
// back toward zero (the geometric aim) instead of holding stale.
const HOLD = get('LINE_HOLD_MS');
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0.3, 4.4)]), 10);
const tracked = fit.angleOffset;
fit = detect(detector, makeGrid([]), 1, 10 * 33);
assert.ok(fit.seen && Math.abs(fit.angleOffset - tracked) < 1e-9,
  'A one-frame dropout HOLDS the horn at its tracked angle');
fit = detect(detector, makeGrid([]), Math.ceil(HOLD / 33) + 5, 11 * 33);
assert.ok(!fit.seen, 'No line past the hold, no horn');
assert.ok(Math.abs(fit.angleOffset) < Math.abs(tracked),
  'An unseen horn decays the angle back toward the geometric aim');

// A frame gap forgets the tracked state instead of trusting it.
detector = new Detector();
detect(detector, makeGrid([lineAt(0.3, 4.4)]), 10);
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 1, 10 * 33 + 5000);
assert.ok(Math.abs(fit.angleOffset) < 1e-3,
  'A frame gap forgets the tracked angle');

// IMPOSSIBLE JUMPS ARE REJECTED: a real horn pivots at the lips, it does
// not teleport — once tracked, a line too far from the LAST POSITION to be
// physically possible never competes, equally long or clearly LONGER. When
// the tracked line DISAPPEARS the horn does not vanish either: the LAST
// KNOWN fit stays in use (seen, angle held) while the jump budget GROWS
// with time undetected, so the moved horn is re-acquired and swept onto,
// step-bounded, without ever blinking.
const MAX_STEP = get('LINE_MAX_STEP_RADIANS');
detector = new Detector();
detect(detector, makeGrid([lineAt(0, 4.4)]), 5);
fit = detect(detector, makeGrid([lineAt(0, 4.4), lineAt(0.45, 4.4)]), 5, 165);
assert.ok(fit.seen && Math.abs(fit.angleOffset) < 1e-3,
  'An equally long line far away cannot flip the lock: no wild switching');
fit = detect(detector, makeGrid([lineAt(0, 2.0), lineAt(0.45, 4.4)]), 10, 330);
assert.ok(fit.seen && Math.abs(fit.angleOffset) < 1e-3,
  'Even a longer line too far from the last position to be possible is rejected');
let previous = fit.angleOffset;
const moved = makeGrid([lineAt(0.45, 4.4)]);
let everUnseen = false;
for (let frame = 0; frame < 60; frame++) {
  fit = detect(detector, moved, 1, 660 + frame * 33);
  if (!fit.seen) everUnseen = true;
  assert.ok(Math.abs(fit.angleOffset - previous) <= MAX_STEP + 1e-9,
    'The tracked angle never moves more than the per-frame step');
  previous = fit.angleOffset;
}
assert.ok(!everUnseen,
  'The horn never vanishes while re-acquiring: the last known fit stays in use');
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.45) < 0.03,
  'A horn that genuinely moved is re-acquired at its new position, swept smoothly');

// THE HORN RUNS FROM THE MOUTH TO A HAND: a ray whose line misses every
// tracked hand is no candidate, however long a line lies under it — with
// the only hand ABOVE the aim axis, every admitted ray points up at it,
// and a long line elsewhere is gated away; the line through the hand wins.
const offHand = { ...probe, handsX: [105], handsY: [60] };
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0.375, 4.4)]), 3, 0, offHand);
assert.ok(!fit.seen, 'A long line missing every hand is not the horn');
fit = detect(detector,
  makeGrid([lineAt(-0.3, 4.4), lineAt(0.375, 4.4)]), 15, 99, offHand);
assert.ok(fit.seen && Math.abs(fit.angleOffset - -0.3) < 0.03,
  'Of two long lines, the one through a hand is the horn');
// EITHER hand connects the horn: with one hand off the horn, a second hand
// sitting on the line still admits it.
const eitherHand = {
  ...probe,
  handsX: [105, 60 + Math.cos(0.375) * 1.5 * SPAN],
  handsY: [60, 90 + Math.sin(0.375) * 1.5 * SPAN],
};
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0.375, 4.4)]), 15, 0, eitherHand);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.375) < 0.03,
  'Either hand connects the horn: a line to the other hand is found');
// ...AND THE HAND SITS AT THE GRIP'S DISTANCE: a trumpet is held around its
// valve block — a hand at the lips (wiping the mouth) or out at the bell's
// distance admits no ray, however perfect the line.
const lipsHand = { ...probe, handsX: [60 + 0.5 * SPAN], handsY: [90] };
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 3, 0, lipsHand);
assert.ok(!fit.seen,
  'A hand at the lips is not a grip: no ray is admitted');
const bellHand = { ...probe, handsX: [60 + 4.2 * SPAN], handsY: [90] };
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 3, 0, bellHand);
assert.ok(!fit.seen,
  "A hand out at the bell's distance is not a grip either");
// ...AND THE LINE PASSES THROUGH THE HAND: a supported run that stops
// short of every hand part on its ray is a background segment that merely
// POINTS AT a hand — rejected, however many stations it supports — while
// the same hand admits a line that genuinely reaches it.
const farHand = { ...probe, handsX: [60 + 2.9 * SPAN], handsY: [90] };
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 2.0)]), 3, 0, farHand);
assert.ok(!fit.seen,
  'A line that stops short of the hand merely points at it: not the horn');
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 1, 0, farHand);
assert.ok(fit.seen && Math.abs(fit.angleOffset) < 1e-3,
  'A line reaching through the hand is the horn');

// THE BELL ALIGNS THE LINE: a filled disc at the horn's far end reads as
// wide chords across the slices, the chords FIT AN ELLIPSE, and its CENTER
// pulls the tracked angle so the line runs through the bell's middle —
// while a plain tube end (thin bands, far under a bell's width) never
// fires the correction, which the aligned-line test above already proved
// by reading exactly zero.
const withDisc = (grid, discX, discY, radius, value = 220) => {
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const dx = x - discX;
      const dy = y - discY;
      if (dx * dx + dy * dy <= radius * radius) grid.data[y * WIDTH + x] = value;
    }
  }
  return grid;
};
const belled = withDisc(
  makeGrid([lineAt(0, 4.4)]), 60 + 4.05 * SPAN, 90 - 9, 10);
detector = new Detector();
fit = detect(detector, belled, 25);
assert.ok(fit.seen && fit.angleOffset < -0.015 && fit.angleOffset > -0.09,
  "The bell's center pulls the line toward the bell's middle");
assert.ok(fit.bellSeen &&
  Math.abs(fit.bellAlongSpans - 4.05) < 0.12 &&
  fit.bellWidthSpans >= 0.5 && fit.bellWidthSpans <= 0.9,
  'The fit reports the measured bell (centre and width) for the overlay to show');
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 1);
assert.ok(fit.seen && !fit.bellSeen,
  'A thin tube end reports no bell');

// THE BELL IS THE ELLIPSE AT THE END PATCH: a disc past the line's reach
// measures as chords whose widths fit the ellipse — its centre along the
// line, its offset across it, its diameter — while a disc nearer the mouth
// sits off the trumpet's fixed length and never contributes.
const twoBells = withDisc(withDisc(
  makeGrid([lineAt(0, 4.4)]),
  60 + 3.45 * SPAN, 90 - 14, 8),  // a small disc nearer the mouth
  60 + 4.35 * SPAN, 90 + 9, 13);  // a LARGER disc past the reach
detector = new Detector();
fit = detect(detector, twoBells, 1);
assert.ok(fit.seen && fit.bellSeen &&
  fit.bellAlongSpans > lastStation - 1e-9 &&
  fit.bellWidthSpans > 0.7 && fit.bellOffsetSpans > 0,
  'The ellipse past the reach is the bell: the off-length disc never competes');

// ...AND A CONSTANT-WIDTH BAR IS NOT A BELL: a wide bright bar lying along
// the end patch gives every slice the same chord — chord-width² fits no
// downward parabola (no curvature, no vertex), so no ellipse and no bell,
// while the line itself stays seen.
const barred = makeGrid([
  lineAt(0, 4.4),
  { x0: 60, y0: 90 + 0.2 * SPAN, dx: 1, dy: 0,
    from: 3.9 * SPAN, length: 4.9 * SPAN, halfWidth: 0.35 * SPAN },
]);
detector = new Detector();
fit = detect(detector, barred, 3);
assert.ok(fit.seen && !fit.bellSeen,
  'A constant-width bar fits no ellipse: not a bell');

// ...AND A DARK BELL CONFIRMS: a backlit horn — dark tube, dark bell on a
// bright wall — is detected with the same geometry; the chords carry the
// run's polarity and the rim's gradient agreement is polarity-agnostic.
const darkBelled = withDisc(
  makeGrid([lineAt(0, 4.4, 0, 20)], 120),
  60 + 4.05 * SPAN, 90 - 9, 10, 20);
detector = new Detector();
fit = detect(detector, darkBelled, 25);
assert.ok(fit.seen && fit.bellSeen &&
  Math.abs(fit.bellAlongSpans - 4.05) < 0.12 &&
  fit.bellWidthSpans >= 0.5 && fit.bellWidthSpans <= 0.9,
  'A dark silhouetted horn finds its dark bell: polarity-agnostic confirmation');

// ...AND THE BELL SITS AT THE TRUMPET'S FIXED LENGTH: a wide disc at the
// end of a SHORT line — nowhere near 24 inches from the mouth — is some
// other object, never this trumpet's bell: the line is still seen, the
// bell is not.
const nearDisc = withDisc(
  makeGrid([lineAt(0, 2.7)]), 60 + 2.7 * SPAN, 90 - 9, 10);
detector = new Detector();
fit = detect(detector, nearDisc, 1);
assert.ok(fit.seen && !fit.bellSeen,
  "A wide ellipse not at the trumpet's fixed length is not the bell");

// ...AND THE HAND SITS BETWEEN MOUTH AND BELL: a hand behind the mouth
// admits no ray, however close the ray passes to it — the horn runs
// mouth → hands → bell, in that order.
const behindHand = { ...probe, handsX: [60 - 1.5 * SPAN], handsY: [90] };
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 3, 0, behindHand);
assert.ok(!fit.seen,
  'A hand behind the mouth admits no ray: mouth → hands → bell');

// ...AND NEVER CROSSES THE HEAD: a station inside the head's silhouette
// (within the clear radius of the ear midpoint) ends its ray — the
// straight path from the lips has crossed the head, so a line supported
// beyond it is BEHIND THE HEAD (background), never the horn. A head beside
// the path blocks nothing.
const headed = { ...probe, headX: 60 + 0.45 * SPAN, headY: 90 };
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 3, 0, headed);
assert.ok(!fit.seen,
  'A line whose path from the lips crosses the head is behind it: not the horn');
const headAbove = { ...probe, headX: 60, headY: 90 - 0.45 * SPAN };
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 1, 0, headAbove);
assert.ok(fit.seen && Math.abs(fit.angleOffset) < 1e-3,
  'The head above the lips leaves a forward horn untouched');

// ...AND IS NOT AN ARM: a ray lying along a tracked forearm is the arm,
// not the horn, however straight — the straight line NOT along an arm
// wins instead.
const armed = { ...probe, armsX: [1], armsY: [0] };
detector = new Detector();
fit = detect(detector, makeGrid([lineAt(0, 4.4)]), 3, 0, armed);
assert.ok(!fit.seen, 'A line along a forearm is the arm, not the horn');
fit = detect(detector,
  makeGrid([lineAt(0, 4.4), lineAt(0.3, 4.4)]), 15, 99, armed);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.3) < 0.03,
  'The straightest line NOT along an arm is the horn');

// THE TUBES EMANATING FROM THE MOUTH: a trumpet is a BUNDLE of parallel
// tubes — leadpipe, tuning-slide return, bell tube — so the fit reports
// each parallel band linked along the tracked line: its start and end
// ALONG the line and its offsets ACROSS it. The scan's across direction is
// (−rayY, rayX): for the aim-aligned ray (1, 0), +offset is larger grid y.
const parallelAt = (offsetSpans, fromSpans, toSpans, value = 220) => ({
  x0: 60, y0: 90 + offsetSpans * SPAN, dx: 1, dy: 0,
  from: fromSpans * SPAN, length: toSpans * SPAN, halfWidth: 2, value,
});
const bundle = makeGrid([
  lineAt(0, 4.4),              // the leadpipe: the winning line itself
  parallelAt(0.4, 1.6, 3.7),   // the tuning-slide return on one side
  parallelAt(-0.35, 1.2, 4.1), // the bell tube on the other
]);
detector = new Detector();
fit = detect(detector, bundle, 1);
const tubeMid = tube => (tube.startOffsetSpans + tube.endOffsetSpans) / 2;
assert.ok(fit.seen && fit.tubes.length === 3,
  'The bundle reports three tubes — leadpipe, return, bell tube — and the ' +
  'background gaps between them (opposite polarity) are not tubes');
const lead = fit.tubes.find(tube => Math.abs(tubeMid(tube)) < 0.07);
assert.ok(lead && Math.abs(lead.startSpans - FIRST) < 1e-6 &&
  Math.abs(lead.endSpans - lastStation) < 1e-6,
  'The leadpipe tube runs the full line at offset zero, emanating from the mouth');
const returnTube = fit.tubes.find(tube => Math.abs(tubeMid(tube) - 0.4) < 0.07);
assert.ok(returnTube && Math.abs(returnTube.startSpans - 1.8) < 1e-6 &&
  Math.abs(returnTube.endSpans - 3.6) < 1e-6,
  'The return tube reports its own extent along the line and offset across it');
const bellTube = fit.tubes.find(tube => Math.abs(tubeMid(tube) + 0.35) < 0.07);
assert.ok(bellTube && Math.abs(bellTube.startSpans - 1.35) < 1e-6 &&
  Math.abs(bellTube.endSpans - lastStation) < 1e-6,
  'The bell tube reports its own extent and offset too');
assert.ok(tubeMid(fit.tubes[0]) <= tubeMid(fit.tubes[1]) &&
  tubeMid(fit.tubes[1]) <= tubeMid(fit.tubes[2]),
  'The tubes report sorted across the line');

// Parallel clutter is NOT a tube: a line too far across sits outside the
// bundle window, and a one-station dash links too few stations — the lone
// leadpipe is the only tube of a bare line.
const cluttered = makeGrid([
  lineAt(0, 4.4),
  parallelAt(1.1, 0.9, 4.0),   // far outside the across window
  parallelAt(-0.3, 2.2, 2.45), // a single-station dash
]);
detector = new Detector();
fit = detect(detector, cluttered, 1);
assert.ok(fit.seen && fit.tubes.length === 1 &&
  Math.abs(tubeMid(fit.tubes[0])) < 0.07 &&
  Math.abs(fit.tubes[0].startSpans - FIRST) < 1e-6,
  'Far parallel clutter and short dashes are not tubes: the leadpipe alone remains');

// A ZIGZAG is not a tube: dashes LINK across forgiven misses (the gate
// widening to 2x over a miss) yet scatter off their own robust line.
const zigzag = makeGrid([
  lineAt(0, 4.4),
  ...[0, 1, 2, 3].map(step => ({
    x0: 60 + (FIRST + step * 2 * STEP) * SPAN,
    y0: 90 + (step % 2 === 0 ? 0.29 : 0.51) * SPAN,
    dx: 1, dy: 0, from: -0.15 * SPAN, length: 0.15 * SPAN, halfWidth: 2,
  })),
]);
detector = new Detector();
fit = detect(detector, zigzag, 1);
assert.ok(fit.seen && fit.tubes.length === 1 &&
  Math.abs(tubeMid(fit.tubes[0])) < 0.07,
  'A zigzag of linked dashes scatters off its robust line: not a tube');

// The tube scan rides the CORRECTED line: a tilted bundle reports its
// companion's offset across the TILTED line once the angle has converged.
const tiltDir = { x: Math.cos(0.3), y: Math.sin(0.3) };
const tiltedBundle = makeGrid([
  lineAt(0.3, 4.4),
  { x0: 60 - tiltDir.y * 0.4 * SPAN, y0: 90 + tiltDir.x * 0.4 * SPAN,
    dx: tiltDir.x, dy: tiltDir.y,
    from: 1.6 * SPAN, length: 3.7 * SPAN, halfWidth: 2 },
]);
detector = new Detector();
fit = detect(detector, tiltedBundle, 15);
assert.ok(fit.seen && Math.abs(fit.angleOffset - 0.3) < 0.02 &&
  fit.tubes.some(tube => Math.abs(tubeMid(tube) - 0.4) < 0.08 &&
    tube.startSpans > 1.5 && tube.endSpans < 3.8),
  'A tilted bundle reports its return tube across the CORRECTED line');

// A DARK bundle reports its tubes in the run's own polarity, while the
// BRIGHT gap between them is not a tube — and the tubes are a PER-FRAME
// measurement like the bell: a merely held line reports none.
const darkBundle = makeGrid([
  lineAt(0, 4.4, 0, 20),
  parallelAt(0.4, 1.6, 3.7, 20),
], 120);
detector = new Detector();
fit = detect(detector, darkBundle, 1);
assert.ok(fit.seen && fit.tubes.length === 2 &&
  fit.tubes.some(tube => Math.abs(tubeMid(tube) - 0.4) < 0.07),
  'A silhouetted bundle reports its dark tubes; the bright gap between is not one');
fit = detect(detector, makeGrid([], 120), 1, 33);
assert.ok(fit.seen && fit.tubes.length === 0,
  'A merely held line reports no tubes: they are per-frame measurements');

console.log('Horn line checks passed: the straightest longest line from the mouth ' +
  'to a hand identifies the trumpet — an aligned line reads angle zero, a tilted ' +
  'line converges onto its angle, a line between fan rays settles on its true ' +
  'angle (Theil–Sen regression refinement), the longer of two lines wins, a line ' +
  'connected at the mouth beats a longer detached one, a short stub is no horn, a ' +
  'blank wall with sensor grain is no horn and no bell (absolute deviation, band, ' +
  'and edge floors under the normalized matched-filter contrast) while a real ' +
  'tube over the same grain still is, a station-spaced dash ladder cannot stitch ' +
  'into a horn (hysteresis linking and the off-center cost) while the real line ' +
  'wins, the appearance templates re-acquire the SAME bright horn over an equally ' +
  'scoring dark twin, an aim wobble rebases the offset so the drawn direction ' +
  'holds still, a one-station occlusion is forgiven, the LAST KNOWN horn stays in ' +
  'use through dropouts (a physical horn never blinks) while an unseen horn past ' +
  'the hold decays back to the geometric aim, a frame gap forgets the tracked ' +
  'state, a line too far from the last position to be possible never competes ' +
  '(equally long or longer) while a genuinely moved horn is re-acquired under the ' +
  'growing jump budget, swept step-bounded and never vanishing, a line missing ' +
  'every hand is gated away (either hand admits one; a hand at the lips, out at ' +
  'the bell, or behind the mouth admits none: the grip sits between mouth and ' +
  'bell), a line that stops short of the hand merely points at it and is gated ' +
  'away too, a line crossing the head is behind it and gated away (a head beside ' +
  'the path blocks nothing), a line along a forearm is the arm, never the horn, ' +
  'the bell — the ellipse the slice chords actually FIT at the trumpet\'s ' +
  'fixed 24-inch length, dark bells included, constant-width bars and off-length ' +
  'discs rejected — pulls the line through its centre and is reported on the fit, ' +
  'and the TUBES of the trumpet emanating from the mouth — the parallel bundle in ' +
  'the run\'s own polarity, linked station to station across the CORRECTED line — ' +
  'report their extents and offsets (background gaps between tubes, far parallel ' +
  'clutter, and one-station dashes are not tubes; a merely held line reports none).');
