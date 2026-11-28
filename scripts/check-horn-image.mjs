// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the horn image analysis: the trumpet is recognized by
// its SHAPE — a metal circle (the bell) connected to a pipe running back to
// the anchor point (the detected mouth, where the mouthpiece sits while
// playing). Synthetic frames, no webcam, no DOM: a painted bell disc + pipe
// must yield the anchor-to-bell axis, the bell circle's centre and radius,
// and the front/back reach; a floating circle with no pipe, a bare pipe with
// no circle, an empty frame, and metal outside the search region must all be
// rejected.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
const source = readFileSync(
  new URL('../src/tracking/hornImageAnalysis.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
const get = name => vm.runInContext(name, context);

const width = 160;
const height = 90;
const makeFrame = (painter, metal = [190, 150, 80]) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const horn = painter(x, y);
      data[offset] = horn ? metal[0] : 120;
      data[offset + 1] = horn ? metal[1] : 120;
      data[offset + 2] = horn ? metal[2] : 120;
      data[offset + 3] = 255;
    }
  }
  return { data, width, height };
};
const fullRegion = { minX: 0, minY: 0, maxX: width, maxY: height };

// The painted horn: grip at H, bell disc at B, a thin pipe between them, and
// a short brass tail reaching behind the grip toward the mouth.
const grip = { x: 40, y: 45 };
const bell = { x: 120, y: 55 };
const span = Math.hypot(bell.x - grip.x, bell.y - grip.y);
const direction = { x: (bell.x - grip.x) / span, y: (bell.y - grip.y) / span };
const BELL_RADIUS = 12;
const TAIL = 12;
const inPipe = (x, y) => {
  const dx = x - grip.x;
  const dy = y - grip.y;
  const along = dx * direction.x + dy * direction.y;
  const across = Math.abs(-dx * direction.y + dy * direction.x);
  return along >= -TAIL && along <= span && across <= 2.5;
};
const inBell = (x, y) => Math.hypot(x - bell.x, y - bell.y) <= BELL_RADIUS;

const result = get('analyzeHornImage')(
  makeFrame((x, y) => inPipe(x, y) || inBell(x, y)), fullRegion, grip.x, grip.y);
assert.ok(result, 'A circle connected to a pipe reaching the hand reads as a horn');
assert.ok(result.axisX * direction.x + result.axisY * direction.y > 0.99,
  'The axis runs from the grip to the bell circle');
assert.ok(Math.hypot(result.bellCenterX - bell.x, result.bellCenterY - bell.y) < 4,
  "The bell circle's centre is found");
assert.ok(result.bellRadius > 8 && result.bellRadius < 16,
  "The bell circle's radius is measured");
assert.ok(Math.abs(result.frontLength - (span + result.bellRadius)) < 6,
  'Front length spans grip to bell rim');
assert.ok(result.backLength >= 8 && result.backLength <= 16,
  'Back length measures the brass reaching toward the mouth');

assert.equal(get('analyzeHornImage')(
  makeFrame(inBell), fullRegion, grip.x, grip.y), null,
  'A floating circle with no pipe to the hand is not a horn');
assert.equal(get('analyzeHornImage')(
  makeFrame((x, y) => inPipe(x, y) && !inBell(x, y)), fullRegion, grip.x, grip.y), null,
  'A bare pipe without the bell circle is not a horn');
assert.equal(get('analyzeHornImage')(
  makeFrame(() => false), fullRegion, grip.x, grip.y), null,
  'An empty frame finds nothing');
assert.equal(get('analyzeHornImage')(
  makeFrame((x, y) => inPipe(x, y) || inBell(x, y)),
  { minX: 0, minY: 0, maxX: 24, maxY: height }, grip.x, grip.y), null,
  'Brass outside the search region is ignored');

assert.equal(get('isBrassPixel')(190, 150, 80), true, 'Lacquered brass is brass');
assert.equal(get('isBrassPixel')(210, 170, 150), false, 'Skin is not brass');
assert.equal(get('isBrassPixel')(120, 120, 120), false, 'Gray is not brass');

// Silver plate detects by the same circle-plus-pipe shape model, and the
// finish is reported so the render can match it.
const silver = get('detectHorn')(
  makeFrame((x, y) => inPipe(x, y) || inBell(x, y), [200, 205, 210]),
  fullRegion, grip.x, grip.y);
assert.ok(silver && silver.metal === 'silver', 'A silver horn is detected and labeled silver');
assert.ok(silver.axisX * direction.x + silver.axisY * direction.y > 0.99,
  "The silver horn's axis is found the same way");
const brassHorn = get('detectHorn')(
  makeFrame((x, y) => inPipe(x, y) || inBell(x, y)), fullRegion, grip.x, grip.y);
assert.ok(brassHorn && brassHorn.metal === 'brass', 'A brass horn is labeled brass');
assert.equal(get('isSilverPixel')(200, 205, 210), true, 'Silver plate is silver');
assert.equal(get('isSilverPixel')(190, 150, 80), false, 'Brass is not silver');
assert.equal(get('isSilverPixel')(120, 120, 120), false, 'Mid-gray is not silver');
assert.equal(get('isBrassPixel')(200, 205, 210), false, 'Silver is not brass');

// Facing: the bell is found to either side of the mouth, and the scene-space
// facing helper reports which way the viewer sees it point (the selfie view
// mirrors the image, so image-left is the viewer's right).
const anchor2 = { x: 120, y: 45 };
const bell2 = { x: 40, y: 55 };
const span2 = Math.hypot(bell2.x - anchor2.x, bell2.y - anchor2.y);
const dir2 = { x: (bell2.x - anchor2.x) / span2, y: (bell2.y - anchor2.y) / span2 };
const mirrored = get('analyzeHornImage')(makeFrame((x, y) => {
  const dx = x - anchor2.x;
  const dy = y - anchor2.y;
  const along = dx * dir2.x + dy * dir2.y;
  const across = Math.abs(-dx * dir2.y + dy * dir2.x);
  return (along >= -TAIL && along <= span2 && across <= 2.5) ||
    Math.hypot(x - bell2.x, y - bell2.y) <= BELL_RADIUS;
}), fullRegion, anchor2.x, anchor2.y);
assert.ok(mirrored && mirrored.axisX < -0.9, 'The bell is found to either side of the mouth');
assert.equal(get('hornFacing')(-mirrored.axisX), 'right',
  "An image-left bell faces the viewer's right in the mirrored selfie view");
assert.equal(get('hornFacing')(-result.axisX), 'left',
  "An image-right bell faces the viewer's left");

// Held in the left palm: with the tracked palm ON the pipe between mouth
// and bell, the horn reads as held; an off-pipe palm demotes to unheld
// rather than losing the horn, while the held model itself rejects it.
const hornFrame = makeFrame((x, y) => inPipe(x, y) || inBell(x, y));
const palmOnPipe = {
  x: grip.x + direction.x * span * 0.55,
  y: grip.y + direction.y * span * 0.55,
};
const heldHit = get('detectHorn')(hornFrame, fullRegion, grip.x, grip.y, 2, palmOnPipe);
assert.ok(heldHit && heldHit.held === true,
  'A left palm on the lead pipe marks the horn as held');
const palmOffPipe = { x: palmOnPipe.x, y: palmOnPipe.y - 30 };
const unheldHit = get('detectHorn')(hornFrame, fullRegion, grip.x, grip.y, 2, palmOffPipe);
assert.ok(unheldHit && unheldHit.held === false,
  'An off-pipe palm demotes to unheld rather than losing the horn');
assert.equal(get('analyzeHornImage')(hornFrame, fullRegion, grip.x, grip.y, 2,
  get('isBrassPixel'), palmOffPipe), null,
'The held model itself rejects a palm that is not on the pipe');
// The pipe is genuinely FOLLOWED both ways from the palm: metal that only
// continues toward the bell — nothing running back toward the mouth — is
// something leaning on the hand, not a held horn.
const palmAlong = span * 0.55;
const bellOnlyFrame = makeFrame((x, y) => {
  const dx = x - grip.x;
  const dy = y - grip.y;
  const along = dx * direction.x + dy * direction.y;
  return (along >= palmAlong - 2 && inPipe(x, y)) || inBell(x, y);
});
const bellOnly = get('detectHorn')(bellOnlyFrame, fullRegion, grip.x, grip.y, 2, palmOnPipe);
assert.ok(bellOnly && bellOnly.held === false,
  'A pipe that stops at the palm instead of running on to the mouth is not held');

// Pipe detection STARTING FROM THE LEFT PALM (no mouth anchor): the metal's
// principal axis gives the pipe, it must continue both ways from the palm,
// and the disc end is the bell — the streaky end is the mouthpiece.
const fromGrip = get('analyzeHornFromGrip')(hornFrame, fullRegion, palmOnPipe.x, palmOnPipe.y);
assert.ok(fromGrip, 'The pipe is found starting from the palm alone');
assert.ok(fromGrip.axisX * direction.x + fromGrip.axisY * direction.y > 0.99,
  'The palm-anchored axis points at the bell end');
assert.ok(Math.hypot(fromGrip.bellCenterX - bell.x, fromGrip.bellCenterY - bell.y) < 5,
  'The bell circle is found from the palm');
assert.ok(fromGrip.frontLength > 40 && fromGrip.frontLength < 56,
  'Front reach spans palm to bell end');
assert.ok(fromGrip.backLength > 50 && fromGrip.backLength < 62,
  'Back reach spans palm to the mouthpiece end');
const gripDetect = get('detectHornFromGrip')(hornFrame, fullRegion, palmOnPipe.x, palmOnPipe.y);
assert.ok(gripDetect && gripDetect.held === true && gripDetect.metal === 'brass',
  'A palm-anchored hit is held by construction and keeps its metal');
assert.equal(get('analyzeHornFromGrip')(bellOnlyFrame, fullRegion, palmOnPipe.x, palmOnPipe.y),
  null, 'Palm-anchored detection also demands pipe both ways from the palm');
assert.equal(get('analyzeHornFromGrip')(
  makeFrame((x, y) => inPipe(x, y) && !inBell(x, y)), fullRegion, palmOnPipe.x, palmOnPipe.y),
null, 'A pipe with no bell at either end is not a palm-held horn');

// An angled bell foreshortens into an ellipse; the shape model accepts it
// (major axis across the pipe), while a bare pipe end still fails.
const inEllipse = (x, y) => {
  const dx = x - bell.x;
  const dy = y - bell.y;
  const along = dx * direction.x + dy * direction.y;
  const across = -dx * direction.y + dy * direction.x;
  return (along / 7) ** 2 + (across / 12) ** 2 <= 1;
};
const angled = get('analyzeHornImage')(
  makeFrame((x, y) => inPipe(x, y) || inEllipse(x, y)), fullRegion, grip.x, grip.y);
assert.ok(angled, "A foreshortened elliptical bell still reads as the horn's bell");

// All in-plane orientations: a steeply tilted horn, bell well below the
// mouth, detects the same way.
const anchor3 = { x: 80, y: 18 };
const bell3 = { x: 92, y: 70 };
const span3 = Math.hypot(bell3.x - anchor3.x, bell3.y - anchor3.y);
const dir3 = { x: (bell3.x - anchor3.x) / span3, y: (bell3.y - anchor3.y) / span3 };
const steep = get('analyzeHornImage')(makeFrame((x, y) => {
  const dx = x - anchor3.x;
  const dy = y - anchor3.y;
  const along = dx * dir3.x + dy * dir3.y;
  const across = Math.abs(-dx * dir3.y + dy * dir3.x);
  return (along >= -TAIL && along <= span3 && across <= 2.5) ||
    Math.hypot(x - bell3.x, y - bell3.y) <= BELL_RADIUS;
}), fullRegion, anchor3.x, anchor3.y);
assert.ok(steep && steep.axisX * dir3.x + steep.axisY * dir3.y > 0.99,
  'A steeply tilted horn detects too — all in-plane orientations work');

console.log('Horn image checks passed: the circle-plus-pipe shape model finds the bell ' +
  'centre, radius, anchor-to-bell axis, and front/back reach in brass and silver alike ' +
  'with the finish labeled, facing resolves to either side through the selfie mirror, ' +
  'the left-palm grip confirms a held horn (off-pipe palms demote to unheld), angled ' +
  'elliptical bells detect, and floating circles, bare pipes, empty frames, ' +
  'out-of-region metal, skin, and gray are rejected.');
