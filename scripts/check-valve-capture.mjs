// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the valve capture tool: the PALMS-ONLY crop
// geometry (a fixed-size box BELOW an in-view right palm — the pressing
// fingers rest on the caps under it — or ABOVE an in-view left palm
// otherwise; never the tracked horn, tube, or valve-case geometry; the
// face as the ear-span ruler; clamped to the frame; null without an
// in-view palm or ruler), CRC-32 against the known test vector,
// provisional-label CSV rows, a well-formed STORE-method ZIP (local
// headers, central directory, end record, correct CRCs and offsets, the
// labels CSV packed alongside the crops), the capture cap, and clear().
// Pure synthetic poses and bytes — no DOM, no video, no canvas.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of [
  '../src/tracking/bodyPose.ts', // FACE ear indices for the hand's ruler
  '../src/ui/valveCapture.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}

// The crop comes from the PALMS ALONE. The video is 640×360; scene →
// pixels is toScenePoint's own inverse: (0.5 − scene) × dimensions. The
// face's ears at scene x 0.2 and 0.1 give a 64-pixel ear span.
const BELOW = vm.runInContext('CAPTURE_BELOW_HAND_SPANS', context);
const ABOVE = vm.runInContext('CAPTURE_ABOVE_HAND_SPANS', context);
const TARGET_W = vm.runInContext('CAPTURE_TARGET_WIDTH_SPANS', context);
const TARGET_H = vm.runInContext('CAPTURE_TARGET_HEIGHT_SPANS', context);
const rectOf = (
  arms, face, width = 640, height = 360, hornProbe = null, hornFit = null,
) => {
  context.armsValue = arms;
  context.faceValue = face;
  context.hornProbeValue = hornProbe;
  context.hornFitValue = hornFit;
  return vm.runInContext(
    'captureRect(armsValue, faceValue, hornProbeValue, hornFitValue, ' +
    `${width}, ${height})`, context);
};
const scenePoint = (x, y) => ({ x, y, z: 0 });
const rightArm = {
  side: 'right',
  shoulder: scenePoint(0, 0), elbow: scenePoint(0.01, 0), wrist: scenePoint(0.02, 0),
  palm: scenePoint(0.03, 0.01), wristSeen: true,
  timestampMs: 0,
};
const earFace = {
  keypoints: [
    scenePoint(0.17, 0.2), scenePoint(0.13, 0.2), scenePoint(0.15, 0.17),
    scenePoint(0.15, 0.14), scenePoint(0.2, 0.1), scenePoint(0.1, 0.1),
  ],
  mouth: scenePoint(0.15, 0.14),
  timestampMs: 0,
};
const spanPixels = 0.1 * 640;
const pixel = point => ({ x: (0.5 - point.x) * 640, y: (0.5 - point.y) * 360 });

// An in-view RIGHT palm: the crop is the fixed-size box BELOW it — the
// pressing fingers rest on the valve caps under the palm.
const palmRect = rectOf([rightArm], earFace);
assert.ok(palmRect, 'An in-view right palm crops');
const rightPalmPixel = pixel(rightArm.palm);
const belowCenterY = rightPalmPixel.y + spanPixels * BELOW;
assert.ok(
  Math.abs(palmRect.left - (rightPalmPixel.x - spanPixels * TARGET_W / 2)) <= 1 &&
  Math.abs(palmRect.top - (belowCenterY - spanPixels * TARGET_H / 2)) <= 1 &&
  Math.abs(palmRect.width - spanPixels * TARGET_W) <= 1 &&
  Math.abs(palmRect.height - spanPixels * TARGET_H) <= 1,
  'The right-palm target is the fixed-size box BELOW the palm');
assert.ok(palmRect.top + palmRect.height / 2 > rightPalmPixel.y,
  'The target sits below the right palm in the image, on the caps');

// Only the LEFT palm in view (its wrist actually SEEN): the target is the
// fixed-size box ABOVE the palm, where the right fingers play.
const leftArm = {
  ...rightArm, side: 'left', palm: scenePoint(0.1, 0), wristSeen: true,
};
const aboveRect = rectOf([leftArm], earFace);
assert.ok(aboveRect, 'An in-view left palm crops');
const palmPixel = pixel(leftArm.palm);
const aboveCenterY = palmPixel.y - spanPixels * ABOVE;
assert.ok(
  Math.abs(aboveRect.left - (palmPixel.x - spanPixels * TARGET_W / 2)) <= 1 &&
  Math.abs(aboveRect.top - (aboveCenterY - spanPixels * TARGET_H / 2)) <= 1 &&
  Math.abs(aboveRect.width - spanPixels * TARGET_W) <= 1 &&
  Math.abs(aboveRect.height - spanPixels * TARGET_H) <= 1,
  'The left-palm target is the fixed-size box ABOVE the palm');
assert.ok(aboveRect.top + aboveRect.height / 2 < palmPixel.y,
  'The target sits above the left palm in the image');

// Priority and gating: the right palm wins over the left; a coasted or
// memory-ridden right hand is not in view, leaving the left in charge; a
// left wrist riding the forearm memory is not in view either; no face
// leaves no ruler.
assert.deepEqual(rectOf([rightArm, leftArm], earFace), palmRect,
  'With both palms in view the right palm is the target');
assert.deepEqual(rectOf([{ ...rightArm, coasted: true }, leftArm], earFace),
  aboveRect, 'A coasted right hand leaves the left-palm target in charge');
assert.deepEqual(rectOf([{ ...rightArm, wristSeen: false }, leftArm], earFace),
  aboveRect, 'A memory-ridden right wrist is not in view: the left takes over');
assert.equal(rectOf([{ ...leftArm, wristSeen: false }], earFace), null,
  'A left wrist riding the forearm memory is not in view: no crop');
assert.equal(rectOf([{ ...leftArm, coasted: true }], earFace), null,
  'A coasted left arm is not in view: no crop');
assert.equal(rectOf([], earFace), null, 'No in-view palm crops nothing');
assert.equal(rectOf([rightArm], null), null,
  'No face leaves no ear-span ruler: no crop');

// The crop clamps inside the frame by INTERSECTION: the visible part of
// the target stays in place (the saved image shows exactly the on-frame
// part of the valve window) — the rect is never slid inward, which would
// silently capture content that is not the target.
const nearEdge = rectOf(
  [{ ...leftArm, palm: scenePoint(0.48, 0.45) }], earFace);
const edgePalm = pixel(scenePoint(0.48, 0.45)); // video (12.8, 18)
const edgeCenterY = edgePalm.y - spanPixels * ABOVE;
const edgeRight = Math.round(Math.min(640, edgePalm.x + spanPixels * TARGET_W / 2));
const edgeBottom = Math.round(
  Math.min(360, edgeCenterY + spanPixels * TARGET_H / 2));
assert.ok(nearEdge && nearEdge.left === 0 && nearEdge.top === 0 &&
  nearEdge.width === edgeRight && nearEdge.height === edgeBottom,
  'A crop near the frame edge keeps its visible part in place ' +
  '(intersection, not a slide inward)');

// THE EXACT HORN LINE finds the window while the detector sees it: the
// crop centers at the valves' distance from the mouth, SHIFTED ACROSS the
// line onto the buttons side (where the pressing fingers arch over the
// caps) — WINNING over the hands — swings with the fit's angle, and falls
// back to the hands when the line is unseen. The buttons side of the
// image-right ray (1, 0) is video-down (0, 1): the image of the world
// +perp the grip lift rides.
const LINE_VALVES = vm.runInContext('CAPTURE_LINE_VALVES_SPANS', context);
const LINE_ABOVE = vm.runInContext('CAPTURE_LINE_ABOVE_SPANS', context);
const LINE_ALONG = vm.runInContext('CAPTURE_LINE_ALONG_SPANS', context);
const LINE_ACROSS = vm.runInContext('CAPTURE_LINE_ACROSS_SPANS', context);
const hornProbe = {
  mouth: scenePoint(0.1, 0.1),  // video (256, 144)
  grip: scenePoint(0, 0),
  aim: { x: -1, y: 0 },         // pixel aim (640, 0): image-right
  span: 0.1,                     // a 36-pixel ear span
  lengthSpans: 4.4,
};
const hornPixels = 0.1 * 360;
const lineRect = rectOf([rightArm], earFace, 640, 360, hornProbe,
  { seen: true, angleOffset: 0, lengthSpans: 4 });
const lineCenterX = 256 + hornPixels * LINE_VALVES;
const lineCenterY = 144 + hornPixels * LINE_ABOVE;
assert.ok(lineRect &&
  Math.abs(lineRect.left - (lineCenterX - hornPixels * LINE_ALONG / 2)) <= 1 &&
  Math.abs(lineRect.top - (lineCenterY - hornPixels * LINE_ACROSS / 2)) <= 1 &&
  Math.abs(lineRect.width - hornPixels * LINE_ALONG) <= 1 &&
  Math.abs(lineRect.height - hornPixels * LINE_ACROSS) <= 1,
  'A seen horn line centers the window at the valves on the buttons side, ' +
  'over the hands');
const swungRect = rectOf([], null, 640, 360, hornProbe,
  { seen: true, angleOffset: Math.PI / 2, lengthSpans: 4 });
assert.ok(swungRect &&
  Math.abs(swungRect.left -
    (256 - hornPixels * LINE_ABOVE - hornPixels * LINE_ACROSS / 2)) <= 1 &&
  Math.abs(swungRect.top -
    (144 + hornPixels * LINE_VALVES - hornPixels * LINE_ALONG / 2)) <= 1,
  "The window follows the line's angle, buttons shift and all, " +
  'hands and face not needed');
assert.deepEqual(rectOf([rightArm], earFace, 640, 360, hornProbe,
  { seen: false, angleOffset: 0, lengthSpans: 4 }), palmRect,
  'An unseen line falls back to the palm-derived target');

// CRC-32 matches the standard test vector, so the ZIP fields can be trusted
// to the same implementation below.
context.vectorBytes = Uint8Array.from('123456789', char => char.charCodeAt(0));
assert.equal(vm.runInContext('crc32(vectorBytes)', context), 0xcbf43926,
  'CRC-32 matches the standard "123456789" test vector');

const store = vm.runInContext('new ValveCaptureStore()', context);
const meta = pressed => ({
  timestampMs: 1234.6,
  pressed,
  shiftSpans: pressed ? 0.0812 : 0.001,
  left: 10, top: 20, width: 90, height: 70, videoWidth: 640, videoHeight: 360,
});
const crop0 = Uint8Array.from([1, 2, 3, 4, 5]);
const crop1 = Uint8Array.from([9, 8, 7]);
assert.equal(store.add(crop0, meta(false)), true, 'The first capture is accepted');
assert.equal(store.add(crop1, meta(true)), true, 'The second capture is accepted');
assert.equal(store.count, 2, 'The store counts its captures');

// The labels CSV: one row per whole-block image with the block's
// provisional label and the crop geometry — no per-valve columns anywhere.
const csv = store.labelsCsv();
const lines = csv.trim().split('\n');
assert.equal(lines[0],
  'file,timestampMs,pressed,shiftSpans,left,top,width,height,videoWidth,videoHeight',
  'The CSV header names every column');
assert.equal(lines[1], '00000-up.png,1235,0,0.0010,10,20,90,70,640,360',
  'A released block rows up with pressed 0 and its geometry');
assert.equal(lines[2], '00001-down.png,1235,1,0.0812,10,20,90,70,640,360',
  'A pressed block rows up with pressed 1 and names the file -down');

// The ZIP: crops plus labels.csv, STORE method, parseable end-to-end.
const zip = store.buildZip();
const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
const eocd = zip.length - 22;
assert.equal(view.getUint32(eocd, true), 0x06054b50, 'The end record closes the ZIP');
assert.equal(view.getUint16(eocd + 10, true), 3, 'Two crops and labels.csv');
const centralStart = view.getUint32(eocd + 16, true);
const centralSize = view.getUint32(eocd + 12, true);
assert.equal(centralStart + centralSize, eocd,
  'The central directory runs exactly up to the end record');
const crcOf = bytes => {
  context.crcInput = bytes;
  return vm.runInContext('crc32(crcInput)', context);
};
const expected = [
  { name: '00000-up.png', data: crop0 },
  { name: '00001-down.png', data: crop1 },
  { name: 'labels.csv', data: Uint8Array.from(csv, char => char.charCodeAt(0)) },
];
let cursor = centralStart;
expected.forEach(file => {
  assert.equal(view.getUint32(cursor, true), 0x02014b50,
    `${file.name} has a central directory header`);
  assert.equal(view.getUint16(cursor + 10, true), 0, 'STORE method, no compression');
  const nameLength = view.getUint16(cursor + 28, true);
  const name = String.fromCharCode(...zip.subarray(cursor + 46, cursor + 46 + nameLength));
  assert.equal(name, file.name, 'The central directory names the file');
  const localOffset = view.getUint32(cursor + 42, true);
  assert.equal(view.getUint32(localOffset, true), 0x04034b50,
    `${file.name} has a local header at its recorded offset`);
  const localNameLength = view.getUint16(localOffset + 26, true);
  const size = view.getUint32(localOffset + 18, true);
  assert.equal(size, file.data.length, 'The stored size is the data size');
  const data = zip.subarray(
    localOffset + 30 + localNameLength, localOffset + 30 + localNameLength + size);
  assert.deepEqual([...data], [...file.data], `${file.name} stores its exact bytes`);
  assert.equal(view.getUint32(localOffset + 14, true), crcOf(file.data),
    `${file.name} carries its data's CRC-32`);
  cursor += 46 + nameLength;
});

// The cap: past MAX_CAPTURES the store refuses instead of silently dropping.
const MAX = vm.runInContext('MAX_CAPTURES', context);
const full = vm.runInContext('new ValveCaptureStore()', context);
const tiny = Uint8Array.from([0]);
for (let index = 0; index < MAX; index++) full.add(tiny, meta(false));
assert.equal(full.count, MAX, 'The store fills to the cap');
assert.equal(full.add(tiny, meta(false)), false,
  'A full store refuses the next capture');

store.clear();
assert.equal(store.count, 0, 'clear() empties the store');

console.log('Valve capture checks passed: the crop (THE EXACT HORN LINE\'s ' +
  'valve-caps window while the line is seen — at the valves\' distance from the ' +
  'mouth, shifted across the line onto the buttons side where the fingers press, ' +
  'swinging with the fit\'s angle, winning over the palms, ' +
  'falling back to them when unseen; otherwise the fixed-size box BELOW an ' +
  'in-view RIGHT palm — the pressing fingers rest on the caps under it — with the ' +
  'right palm winning over the left; the fixed-size box ABOVE an in-view left palm ' +
  'otherwise, a memory-ridden or coasted wrist not counting as in view; the face ' +
  'as the ear-span ruler; clamped; null without an in-view palm or ruler), ' +
  'CRC-32 verified against the standard vector, ' +
  'one CSV row per whole-block image (block provisional label and geometry, no ' +
  'per-valve columns), a well-formed STORE ZIP (headers, central directory, end ' +
  'record, exact bytes and CRCs, labels.csv alongside the crops), the capture cap, ' +
  'and clear().');
