// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the tube follower — the pixel measurement that
// FOLLOWS THE TUBES FROM THE MOUTH TO THE VALVE STEM BLOCK. ACQUISITION
// votes a fan of candidate rays through the lip column (anchors across
// the seek window, angles around THE TRACK — the held angle while
// locked, so a jittering or flipping prior never moves a lock, the
// geometric prior at acquisition — and, with a gripping palm located,
// only rays passing the hand ahead of the lips), each scored over the
// near stretch of lead pipe by its mean SIGNED MIN-SIDED ridge response
// (a tube reads brighter or darker than BOTH sides; a one-sided edge
// reads zero) WEIGHTED BY MOTION HEAT — the still background cannot
// vote. THE MARCH then follows the acquired ridge step by step, each
// step finding its own perpendicular sub-pixel centre, bending with the
// tube under the total-bend clamp, bridging a fist across the tube, and
// MEASURING where the tube runs out: the chord from the lip contact to
// the last centre points at the valve stem block and its length is the
// block's reach on the ear ruler — a stub that never reaches the
// valve-block region is no tube to the valves and is never claimed. The
// found aim is HELD in stable terms (contact offset, absolute angle,
// reach), blended across frames, coasting a short miss streak before
// standing down. Synthetic frames through a stubbed canvas — no webcam,
// no DOM. Moving fixtures SHIMMER (a held instrument never sits
// perfectly still) so they carry motion heat; static fixtures never
// change and must never be claimed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({ Uint8ClampedArray, Float32Array });
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/tracking/tubeFollower.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// A stub document whose canvas renders whatever the "video" paints at the
// downscaled size the follower asks for.
let frame = null;
const fakeContext = {
  drawImage: (video, _x, _y, w, h) => {
    frame = video.paint(w, h);
  },
  getImageData: (_x, _y, w, h) => ({ data: frame, width: w, height: h }),
};
const fakeCanvas = { width: 0, height: 0, getContext: () => fakeContext };
context.docValue = { createElement: () => fakeCanvas };
vm.runInContext('globalThis.follower = new TubeFollower(docValue)', context);
// The fixture's lip column points face-down at scene (0, -1): pixel
// column (0, +1), straight down the frame. The mouth is the lip column's
// origin and the stable reference the found contact is held against; the
// optional grip is the gripping palm the found tube must pass.
const scan = (video, mouth, dirX, dirY, earSpan,
  { aspect = 1, grip = null } = {}) => {
  context.videoValue = video;
  context.mouthValue = mouth;
  context.gripValue = grip;
  context.argsValue = { dirX, dirY, earSpan, aspect };
  return vm.runInContext(
    'follower.scan(videoValue, mouthValue, gripValue, ' +
    'argsValue.dirX, argsValue.dirY, ' +
    '0, -1, argsValue.earSpan, argsValue.aspect)', context);
};
const reset = () => vm.runInContext('follower.reset()', context);

// A square video whose frame is a set of straight tube segments (each a
// ridge of a given radius and luma from an origin along a direction,
// both in DOWNSCALED pixels; `gap` blanks a segment between two
// distances along it, like a fist wrapped around it) over a flat
// background. A segment with nonzero `shimmer` alternates its luma by
// that much between paints — the micro-motion of a held instrument —
// while a zero-shimmer segment is STATIC scenery that never changes.
const sceneVideo = (pipes, { background = 40 } = {}) => {
  let tick = 0;
  return {
    videoWidth: 640,
    videoHeight: 640,
    paint: (w, h) => {
      tick += 1;
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          let luma = background;
          for (const { origin, dir, radius, luma: pipeLuma = 230,
                       shimmer = 6, length = 400, gap = null } of pipes) {
            const rx = x - origin.x;
            const ry = y - origin.y;
            const t = Math.max(0, Math.min(length, rx * dir.x + ry * dir.y));
            const off = Math.hypot(rx - dir.x * t, ry - dir.y * t);
            const hidden = gap !== null && t > gap[0] && t < gap[1];
            if (off <= radius && !hidden) {
              luma = pipeLuma + (tick % 2 === 0 ? shimmer : -shimmer);
            }
          }
          const i = (y * w + x) * 4;
          data[i] = luma;
          data[i + 1] = luma;
          data[i + 2] = luma;
          data[i + 3] = 255;
        }
      }
      return data;
    },
  };
};
const pipeVideo = (origin, dir, radius,
  { pipe = 230, shimmer = 6, background = 40, length = 400,
    gap = null } = {}) =>
  sceneVideo([{ origin, dir, radius, luma: pipe, shimmer, length, gap }],
    { background });

// The fixture: the mouth at scene (0, 0.3) lands at downscaled pixel
// (80, 32) in the 160-wide square frame; the true tube points 20 degrees
// below horizontal in scene axes (pixels negate both axes). The ear
// ruler is 0.2, so one ear span is 32 pixels. The march is a continuous
// estimator, so expectations carry sub-pixel tolerances (0.02 on unit
// direction components, 0.01 on scene positions) instead of exact grid
// values.
const mouth = { x: 0, y: 0.3, z: 0 };
const trueAngle = -20 * Math.PI / 180;
const trueDir = { x: Math.cos(trueAngle), y: Math.sin(trueAngle) };
const rotate = (dir, angle) => ({
  x: dir.x * Math.cos(angle) - dir.y * Math.sin(angle),
  y: dir.x * Math.sin(angle) + dir.y * Math.cos(angle),
});
const angleOf = aim => Math.atan2(aim.dirY, aim.dirX);
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const pipePixels = dir => ({ x: -dir.x, y: -dir.y });
const aimNear = (aim, dir, anchorY) => aim !== null &&
  Math.abs(aim.dirX - dir.x) < 0.02 && Math.abs(aim.dirY - dir.y) < 0.02 &&
  Math.abs(aim.anchor.x) < 1e-9 && Math.abs(aim.anchor.y - anchorY) < 0.01;
const brightPipe = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5);

// THE FIRST FRAME HAS NO MOTION YET: with no previous read there is no
// heat, so nothing can vote — the very first scan follows nothing.
const prior = rotate(trueDir, 0.1);
let aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.equal(aim, null,
  'The very first frame carries no motion heat: nothing votes yet');

// The prior misses the tube by 0.1 radians: the shimmering tube carries
// heat, the vote finds its ray, the march follows it out, and the
// contact — the chord crossed with the lip column — stays on the lips
// the tube passes through. A long tube is followed out to the march's
// cap, so its reach reads the full follow window.
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'The vote and the march land the aim on the moving bright tube ' +
  'through the lips');
assert.equal(aim.coasted, false,
  'A current tube fit can anchor valve measurements');
assert.ok(aim.reachEarSpans > 1.5,
  'A long tube is followed out to the follow cap');
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A steady tube keeps a steady aim across frames');

// The held aim BLENDS across frames: after locking on the true tube, a
// tube now lying ON the prior pulls the angle only part way toward it.
const onPrior = pipeVideo({ x: 80, y: 32 }, pipePixels(prior), 1.5);
aim = scan(onPrior, mouth, prior.x, prior.y, 0.2);
const blend = get('SCAN_BLEND');
assert.ok(aim && Math.abs(
  angleOf(aim) - (Math.atan2(prior.y, prior.x) - 0.1 * (1 - blend))) < 0.02,
  'The held angle blends across frames instead of jumping');
reset();

// A DARK tube on a bright background is the same ridge with the opposite
// sign: still found.
const darkPipe = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5,
  { pipe: 20, background: 200 });
scan(darkPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(darkPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A dark tube on a bright background is found too');
reset();

// SEEKING THE MOUTHPIECE: a tube meeting the lip column 0.2 ear spans
// BELOW the lips — scene (0, 0.26), downscaled pixel (80, 38.4) —
// slides the returned contact down the column onto it.
const shiftedPipe = pipeVideo(
  { x: 80, y: 32 + 0.2 * 0.2 * 160 }, pipePixels(trueDir), 1.5);
scan(shiftedPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(shiftedPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.26),
  'The march seeks the mouthpiece: the contact slides along the lip ' +
  'column onto the found tube');
// The held contact BLENDS too: back on the centred tube, the contact
// comes only part way back toward the lips.
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aim &&
  Math.abs(aim.anchor.y - (0.3 - 0.2 * (1 - blend) * 0.2)) < 0.01,
  'The held contact blends across frames instead of jumping');
reset();

// THE REACH IS MEASURED: a tube that runs out 1.2 ear spans from the
// mouth — the valve stem block — ends the march there, and the aim
// carries that reach on the ear ruler.
const blockPipe = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5,
  { length: 1.2 * 0.2 * 160 });
scan(blockPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(blockPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A tube ending at the valve block is still followed from the lips');
assert.ok(aim.reachEarSpans > 1.0 && aim.reachEarSpans < 1.4,
  'The march measures where the tube runs out: the valve stem block\'s ' +
  'reach');
reset();

// A SHORT STUB never reaches the valve-block region: whatever acquired
// it, the march runs out well short of the minimum reach and the stub is
// never claimed.
const stubPipe = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5,
  { length: 0.68 * 0.2 * 160 });
scan(stubPipe, mouth, prior.x, prior.y, 0.2);
assert.equal(scan(stubPipe, mouth, prior.x, prior.y, 0.2), null,
  'A stub short of the valve-block region is no tube to the valves');
reset();

// THE MARCH FOLLOWS A BEND: a tube that turns 0.15 radians a short way
// out (lens and pose error bow real tubes) is followed around the bend —
// a straight-line fit would split the difference or reject it — and the
// delivered chord points at the tube's far stretch, where the valve
// block hangs.
const bendAt = 25;
const bentDirPixels = rotate(pipePixels(trueDir), 0.15);
const bentVideo = sceneVideo([
  { origin: { x: 80, y: 32 }, dir: pipePixels(trueDir), radius: 1.5,
    length: bendAt },
  { origin: { x: 80 + pipePixels(trueDir).x * bendAt,
      y: 32 + pipePixels(trueDir).y * bendAt },
    dir: bentDirPixels, radius: 1.5, length: 60 },
]);
scan(bentVideo, mouth, prior.x, prior.y, 0.2);
aim = scan(bentVideo, mouth, prior.x, prior.y, 0.2);
assert.ok(aim !== null, 'A gently bent tube is still followed');
const bendDelta = wrap(angleOf(aim) - trueAngle);
assert.ok(bendDelta > 0.04 && bendDelta < 0.16,
  'The march bends with the tube: the chord leans toward the far stretch');
assert.ok(aim.reachEarSpans > 1.3,
  'The bend does not end the march: the tube is followed past it');
reset();

// OCCLUSION: a fist wrapped around the tube blanks half an ear span of
// it — the march bridges the gap straight ahead and the lock, the
// direction, and the reach all hold.
const gappedPipe = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5,
  { gap: [28, 44] });
scan(gappedPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(gappedPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A fist across the tube is bridged, not the end of the march');
assert.ok(aim.reachEarSpans > 1.5,
  'The march continues past the bridged fist to the tube\'s real reach');
reset();

// COASTING A MISS: with the aim locked, a missed frame (flat here) keeps
// returning the held aim — an intermittent miss never flickers the
// consumers back to the geometric prior — and only a streak of
// SCAN_MISS_FRAMES stands the follower down.
const flat = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 0,
  { pipe: 40, background: 40, shimmer: 0 });
scan(brightPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(flat, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A missed frame coasts the held aim instead of standing down');
assert.equal(aim.coasted, true,
  'A held aim is not a new sighting of the horn');
assert.ok(aim.reachEarSpans > 1.5,
  'The coasted aim keeps the held reach');
for (let i = 0; i < get('SCAN_MISS_FRAMES'); i += 1) {
  aim = scan(flat, mouth, prior.x, prior.y, 0.2);
}
assert.equal(aim, null,
  'A long miss streak stands the follower down to the geometric prior');

// RECOVERY FROM A WILD PRIOR: a tube a full radian off the prior lies
// beyond every candidate ray's own angle, but a candidate CROSSES it
// near the mouth — the march snaps onto the crossing ridge and the fit
// reads the tube's true line, contact on the lips: the follower recovers
// what the old straight-line vote refused.
const wildPrior = rotate(trueDir, 1.0);
scan(brightPipe, mouth, wildPrior.x, wildPrior.y, 0.2);
aim = scan(brightPipe, mouth, wildPrior.x, wildPrior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A wild prior still recovers the true tube through the lips');
reset();

// THE CONTACT GATE: the same tube slid well DOWN the face — crossing the
// lip column twice the seek window below the lips — is no tube out of
// the mouth, however cleanly it is followed: the measured contact must
// land near the lips.
const offMouthPipe = pipeVideo(
  { x: 80, y: 32 + 0.6 * 0.2 * 160 }, pipePixels(trueDir), 1.5);
scan(offMouthPipe, mouth, prior.x, prior.y, 0.2);
assert.equal(scan(offMouthPipe, mouth, prior.x, prior.y, 0.2), null,
  'A tube whose contact misses the lips is never claimed');
reset();

// TRACKING THROUGH A FLIPPING PRIOR: a near-frontal face flips the
// geometric prior's horizontal pointing with nose jitter, but once
// locked the fan centres on the TRACK — the held angle — so a flipped
// prior never moves the lock, far past the coast window: genuinely
// tracking the tube, not coasting a memory.
scan(brightPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3), 'Locked before the prior flips');
const flippedPrior = { x: -prior.x, y: prior.y };
for (let i = 0; i < get('SCAN_MISS_FRAMES') + 5; i += 1) {
  aim = scan(brightPipe, mouth, flippedPrior.x, flippedPrior.y, 0.2);
}
assert.ok(aimNear(aim, trueDir, 0.3),
  'A flipped prior never moves the lock: the fan tracks the held angle');
reset();

// DOMINANCE: with two moving tubes running from the mouth — a faint one
// and a strong one, symmetric about the prior — the vote takes the
// STRONGER, not the one nearer the prior.
const strongDir = rotate(trueDir, -0.25);
const faintDir = rotate(trueDir, 0.25);
const twoPipes = sceneVideo([
  { origin: { x: 80, y: 32 }, dir: pipePixels(faintDir),
    radius: 1.5, luma: 100 },
  { origin: { x: 80, y: 32 }, dir: pipePixels(strongDir),
    radius: 1.5, luma: 230 },
]);
scan(twoPipes, mouth, trueDir.x, trueDir.y, 0.2);
aim = scan(twoPipes, mouth, trueDir.x, trueDir.y, 0.2);
assert.ok(aimNear(aim, strongDir, 0.3),
  'Of two moving tubes from the mouth the dominant one wins, not the ' +
  'nearer the prior');
reset();

// BACKGROUND IMMUNITY — THE STILL BACKGROUND CANNOT VOTE: a static line
// through the mouth, however strong its ridge, never changes between
// frames, carries no motion heat, and is never claimed.
const staticLine = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5,
  { shimmer: 0 });
for (let i = 0; i < 6; i += 1) {
  assert.equal(scan(staticLine, mouth, prior.x, prior.y, 0.2), null,
    'A static line, however strong, carries no heat and is never claimed');
}
reset();

// ...and a faint MOVING tube out-votes a strong STATIC line: the
// player's instrument always wins over the wall behind it.
const movingVsStatic = sceneVideo([
  { origin: { x: 80, y: 32 }, dir: pipePixels(strongDir),
    radius: 1.5, luma: 230, shimmer: 0 },
  { origin: { x: 80, y: 32 }, dir: pipePixels(faintDir),
    radius: 1.5, luma: 100 },
]);
scan(movingVsStatic, mouth, trueDir.x, trueDir.y, 0.2);
aim = scan(movingVsStatic, mouth, trueDir.x, trueDir.y, 0.2);
assert.ok(aimNear(aim, faintDir, 0.3),
  'A faint moving tube out-votes a strong static background line');
reset();

// THE GRIP GATE: with a gripping palm located, a candidate ray must pass
// within a hand's breadth of it, ahead of the lips. The tube runs mouth
// to grip, so a grip ON the tube keeps the lock...
const onGrip = { x: 0.4 * trueDir.x, y: 0.3 + 0.4 * trueDir.y, z: 0 };
scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: onGrip });
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: onGrip });
assert.ok(aimNear(aim, trueDir, 0.3),
  'A tube running from the mouth past the gripping palm is found');
reset();
// ...a grip well OFF the tube gates away every candidate on it — a ray
// that misses the hand cannot be the lead pipe, however strong...
const offGrip = { x: 0.4 * trueDir.x - 0.3 * trueDir.y,
  y: 0.3 + 0.4 * trueDir.y + 0.3 * trueDir.x, z: 0 };
scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: offGrip });
assert.equal(
  scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: offGrip }), null,
  'A ray missing the gripping hand is never claimed, however strong');
reset();
// ...and a grip BEHIND the lips gates the whole fan: nothing ahead can
// thread it, so the geometric prior stands.
const behindGrip = { x: -0.2 * trueDir.x, y: 0.3 - 0.2 * trueDir.y, z: 0 };
scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: behindGrip });
assert.equal(
  scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: behindGrip }), null,
  'A grip behind the lips gates every candidate: the prior stands');
reset();

// Nothing to find: a flat frame has no ridge, and a video without
// dimensions or an ear ruler cannot be read.
assert.equal(scan(flat, mouth, prior.x, prior.y, 0.2), null,
  'A flat frame follows nothing: the geometric prior stands');
assert.equal(scan({ videoWidth: 0, videoHeight: 0, paint: () => null },
  mouth, prior.x, prior.y, 0.2), null,
  'A video without dimensions scans nothing');
assert.equal(scan(brightPipe, mouth, prior.x, prior.y, 0), null,
  'No ear ruler, no scan');

console.log('Tube-follower checks passed: the fan vote acquires the ' +
  'dominant moving ridge out of the mouth (bright or dark alike, the ' +
  'stronger of two, never a static line and never a one-sided edge — ' +
  'the first frame has no heat and the still background cannot vote), ' +
  'the march follows the tube from the lips to where it runs out — ' +
  'measuring the valve stem block\'s reach, bending with a gentle bend, ' +
  'bridging a fist, rejecting a stub short of the valve-block region — ' +
  'the contact seeks the mouthpiece on the lip column (a tube missing ' +
  'the lips is never claimed, while a wild prior still recovers the true ' +
  'tube through them) and the held aim blends real changes, once locked ' +
  'the fan tracks the held angle (a flipped prior never moves the lock), ' +
  'the grip gate holds on the measured fit — only a tube passing the ' +
  'gripping palm ahead of the lips is claimed, a short miss streak ' +
  'coasts (keeping the held reach) before standing down, and a flat ' +
  'frame, a dimensionless video, or a missing ear ruler follows nothing.');
