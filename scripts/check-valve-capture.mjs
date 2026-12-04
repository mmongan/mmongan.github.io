// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the valve capture store: the valve-block crop
// geometry (anchored on the caps row, reaching against the press direction
// over the buttons and fingertips and with it down the valve casings,
// clamped, degenerate null), the valve-hand correction (near hand points
// expand the crop, gated; hand-only fallback without a region; the
// captureHand builder), CRC-32 against the known test vector,
// provisional-label CSV rows,
// a well-formed STORE-method ZIP (local headers, central directory, end
// record, correct CRCs and offsets, the labels CSV packed alongside the
// crops), the capture cap, and clear(). Pure synthetic bytes — no DOM, no
// video, no canvas.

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

// The valve-block crop: anchored on the caps row (the block region's
// center), it reaches CAPTURE_FINGER_SPANS AGAINST the press direction —
// over the valve buttons and the fingertips resting on them — and
// CAPTURE_VALVE_SPANS past the caps toward the tube, down the valve
// casings, spanning the block plus CAPTURE_MARGIN_SPANS of context along
// the horn.
const FINGER = vm.runInContext('CAPTURE_FINGER_SPANS', context);
const VALVE = vm.runInContext('CAPTURE_VALVE_SPANS', context);
const MARGIN = vm.runInContext('CAPTURE_MARGIN_SPANS', context);
const rectOf = (region, width, height, hand = null) => {
  context.regionValue = region;
  context.handValue = hand;
  return vm.runInContext(
    `captureRect(regionValue, handValue, ${width}, ${height})`, context);
};
const blockRegion = {
  center: { x: 0.1, y: 0.1, z: 0 }, // video (0.4, 0.4) → (256, 144): caps row
  press: { x: 0, y: -1 },           // image-down: the fingers sit above
  span: 0.2,
  alongSpans: 1.1,
};
const spanPixels = 0.2 * 360;
const capsY = 0.4 * 360;
const down = rectOf(blockRegion, 640, 360);
assert.ok(down, 'A press down the image crops');
assert.ok(Math.abs(down.width - spanPixels * (1.1 + 2 * MARGIN)) <= 1,
  'The crop spans the whole block plus the along-horn context');
assert.ok(Math.abs(down.height - spanPixels * (FINGER + VALVE)) <= 1,
  'The crop height is the finger reach plus the valve-casing reach');
assert.ok(Math.abs(down.left + down.width / 2 - 0.4 * 640) <= 1,
  'The crop stays centred on the block along the horn');
assert.ok(Math.abs(capsY - down.top - spanPixels * FINGER) <= 1,
  'The crop reaches the finger allowance ABOVE the caps row (against the press)');
assert.ok(Math.abs(down.top + down.height - capsY - spanPixels * VALVE) <= 1,
  'The crop reaches the valve-casing allowance BELOW the caps row (with the press)');
const up = rectOf({ ...blockRegion, press: { x: 0, y: 1 } }, 640, 360);
assert.ok(Math.abs(up.top + up.height - capsY - spanPixels * FINGER) <= 1,
  'A press up the image puts the finger allowance BELOW the caps row');
assert.equal(rectOf({ ...blockRegion, press: { x: 0, y: 0 } }, 640, 360), null,
  'A degenerate press direction crops nothing');
const nearEdge = rectOf(
  { ...blockRegion, center: { x: 0.48, y: 0.48, z: 0 } }, 640, 360);
assert.ok(nearEdge && nearEdge.left >= 0 && nearEdge.top >= 0 &&
  nearEdge.left + nearEdge.width <= 640 && nearEdge.top + nearEdge.height <= 360,
  'A crop near the frame edge clamps inside the frame');

// The region of interest is ORIENTED: the finger/valve reach runs along the
// PRESS axis and the block's reach along the HORN (its image perpendicular),
// and the crop is that rectangle's bounding box — so the fingers on the
// caps stay in frame at ANY view angle. Scene press (-0.36, -0.64) is pixel
// press (230.4, 230.4): exactly 45° down-right in the image.
const tilted = rectOf({ ...blockRegion, press: { x: -0.36, y: -0.64 } }, 640, 360);
const diag = Math.SQRT1_2;
const halfAlong = spanPixels * (1.1 + 2 * MARGIN) / 2;
const halfPress = spanPixels * (FINGER + VALVE) / 2;
const tiltShift = spanPixels * (FINGER - VALVE) / 2;
const tiltCenter = [256 - diag * tiltShift, 144 - diag * tiltShift];
for (const alongSign of [-1, 1]) {
  for (const pressSign of [-1, 1]) {
    const cornerX =
      tiltCenter[0] - alongSign * diag * halfAlong + pressSign * diag * halfPress;
    const cornerY =
      tiltCenter[1] + alongSign * diag * halfAlong + pressSign * diag * halfPress;
    assert.ok(cornerX >= tilted.left - 1 &&
      cornerX <= tilted.left + tilted.width + 1 &&
      cornerY >= tilted.top - 1 && cornerY <= tilted.top + tilted.height + 1,
      'A tilted horn keeps every corner of the oriented region in the crop');
  }
}
const tiltExtent = (halfAlong + halfPress) * diag;
assert.ok(Math.abs(tilted.width - 2 * tiltExtent) <= 1 &&
  Math.abs(tilted.height - 2 * tiltExtent) <= 1,
  'The tilted crop is the oriented region\'s tight bounding box, no larger');

// The VALVE HAND corrects the crop: a right hand nearer the camera images
// larger than the ear-span allowance, so tracked hand points within the
// gate of the block center EXPAND the crop to cover them (padded); a
// lowered hand beyond the gate changes nothing; and with NO region (the
// left hand unseen) the crop is the hand points' own padded bounding box.
const HAND_PAD = vm.runInContext('CAPTURE_HAND_PAD_SPANS', context);
const videoPoint = (x, y) => ({ x: 0.5 - x / 640, y: 0.5 - y / 360, z: 0 });
const base = rectOf(blockRegion, 640, 360);
const expanded = rectOf(blockRegion, 640, 360,
  { points: [videoPoint(256, 70)], span: 0.2 }); // above the base crop
assert.ok(Math.abs(expanded.top - (70 - spanPixels * HAND_PAD)) <= 1,
  'A near hand point expands the crop to cover it, padded');
assert.ok(Math.abs(
  expanded.top + expanded.height - (base.top + base.height)) <= 1,
  'The expansion leaves the untouched sides where the block put them');
assert.deepEqual(
  rectOf(blockRegion, 640, 360,
    { points: [videoPoint(600, 144)], span: 0.2 }), // beyond the gate
  base, 'A hand point beyond the gate (a lowered hand) changes nothing');
const handOnly = rectOf(null, 640, 360,
  { points: [videoPoint(300, 200), videoPoint(340, 240)], span: 0.2 });
assert.ok(handOnly &&
  Math.abs(handOnly.left - (300 - spanPixels * HAND_PAD)) <= 1 &&
  Math.abs(handOnly.top - (200 - spanPixels * HAND_PAD)) <= 1 &&
  Math.abs(handOnly.left + handOnly.width - (340 + spanPixels * HAND_PAD)) <= 1 &&
  Math.abs(handOnly.top + handOnly.height - (240 + spanPixels * HAND_PAD)) <= 1,
  'Without a region the crop is the hand points\' padded bounding box');
assert.equal(rectOf(null, 640, 360), null, 'No region and no hand crops nothing');
assert.equal(rectOf(null, 640, 360, { points: [], span: 0.2 }), null,
  'No region and an empty hand crops nothing');

// captureHand builds the valve hand: the TRACKED right side only (a
// coasted ghost is a prediction), and its FINGERS only — the target is the
// right fingers on the caps, never the whole hand — knuckle-to-tip from the
// full tracked hand (wrist and thumb base left out) or the pose's
// thumb/index/pinky (palm left out); the ruler from the region or — left
// hand unseen, no region — the face's ears.
const handFor = (arms, face, region, aspect) => {
  context.armsValue = arms;
  context.handFaceValue = face;
  context.regionValue = region;
  return vm.runInContext(
    `captureHand(armsValue, handFaceValue, regionValue, ${aspect})`, context);
};
const scenePoint = (x, y) => ({ x, y, z: 0 });
const rightArm = {
  side: 'right',
  shoulder: scenePoint(0, 0), elbow: scenePoint(0.01, 0), wrist: scenePoint(0.02, 0),
  palm: scenePoint(0.03, 0.01), thumb: scenePoint(0.04, 0.02),
  index: scenePoint(0.05, 0.03), pinky: scenePoint(0.06, 0.04),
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
assert.equal(handFor([], null, blockRegion, 16 / 9), null,
  'No right arm, no valve hand');
assert.equal(handFor([{ ...rightArm, coasted: true }], null, blockRegion, 16 / 9),
  null, 'A coasted right arm is a prediction, not a valve hand');
const poseHand = handFor([rightArm], null, blockRegion, 16 / 9);
assert.ok(poseHand && poseHand.span === blockRegion.span &&
  poseHand.points.length === 3 &&
  poseHand.points[0].x === rightArm.thumb.x,
  'A pose-only right hand contributes its finger points — thumb, index, ' +
  'pinky, never the palm — with the region\'s ruler');
const FINGER_FIRST = vm.runInContext('HAND_FINGER_FIRST', context);
const fullHand = [
  scenePoint(0.01, 0), scenePoint(0.02, 0),   // wrist, thumb base: left out
  scenePoint(0.03, 0.01), scenePoint(0.04, 0.02), scenePoint(0.05, 0.03),
];
const fingersHand =
  handFor([{ ...rightArm, hand: fullHand }], null, blockRegion, 16 / 9);
assert.ok(fingersHand.points.length === fullHand.length - FINGER_FIRST &&
  fingersHand.points[0].x === fullHand[FINGER_FIRST].x,
  'A carried full hand contributes its FINGER landmarks (knuckle to tip), ' +
  'leaving the wrist and the thumb\'s palm base out');
const faceRuler = handFor([rightArm], earFace, null, 16 / 9);
assert.ok(faceRuler &&
  Math.abs(faceRuler.span - 0.1 * (16 / 9)) < 1e-9,
  'Without a region the ruler comes from the face\'s ear span (aspect-true)');
assert.equal(handFor([rightArm], null, null, 16 / 9), null,
  'No region and no face leaves no ruler: no valve hand');

// captureRegion gates the block region on a LIVE grip: the trumpet holds a
// REMEMBERED grip across losses, so its region freezes at a stale spot once
// the left hand is unseen — only a left arm tracked THIS frame (never a
// coasted ghost) lets the region anchor the crop.
const regionFor = (arms, region) => {
  context.armsValue = arms;
  context.regionValue = region;
  return vm.runInContext('captureRegion(armsValue, regionValue)', context);
};
const leftArm = { ...rightArm, side: 'left' };
assert.equal(regionFor([leftArm, rightArm], blockRegion), blockRegion,
  'A tracked left arm lets the region anchor the crop');
assert.equal(regionFor([{ ...leftArm, coasted: true }, rightArm], blockRegion),
  null, 'A coasted left arm is a stale grip: the region is gated out');
assert.equal(regionFor([rightArm], blockRegion), null,
  'Only the right hand visible gates the stale region out');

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

console.log('Valve capture checks passed: the valve-block crop (anchored on the caps ' +
  'row, reaching against the press over the buttons and fingertips and with it down ' +
  'the valve casings, the oriented press-by-horn region kept in frame at any view ' +
  'angle, clamped, degenerate null), the valve-hand correction (near ' +
  'right-finger points expand the crop, a lowered hand is gated out, the fingers ' +
  'alone anchor the crop without a region, captureHand builds the FINGER points — ' +
  'never the wrist or palm — from the tracked right ' +
  'side with the region or ear-span ruler, captureRegion gates the region on a ' +
  'live-tracked left arm so a stale remembered grip never anchors it), ' +
  'CRC-32 verified against the standard vector, ' +
  'one CSV row per whole-block image (block provisional label and geometry, no ' +
  'per-valve columns), a well-formed STORE ZIP (headers, central directory, end ' +
  'record, exact bytes and CRCs, labels.csv alongside the crops), the capture cap, ' +
  'and clear().');
