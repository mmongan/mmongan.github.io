// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the lead-pipe scanner — the pixel measurement that
// CONVERTS THE IMAGE TO LINES AND TAKES THE DOMINANT ONE FROM THE MOUTH,
// primed by the face-normal geometry. THE VOTE sweeps a fan of candidate
// lines through the lip column (anchors across the seek window, angles
// either side of THE TRACK — the held angle while locked, so a jittering
// or flipping prior never moves a lock, the prior at acquisition — the
// fan is the angle window — and, with a
// gripping palm located, only lines passing the hand ahead of the lips)
// and scores each by its mean SIGNED ridge response along its length,
// WEIGHTED BY MOTION HEAT (per-pixel |luma change| between consecutive
// scans, decaying slowly): the pipe moves with the player, so the still
// background cannot vote, however strong its edges — and the pipe
// out-votes clutter wherever it lies in the fan. THE TRACE then refines
// the dominant line to sub-pixel, each sample finding its own ridge
// centre perpendicularly and a contrast-weighted line fitted through
// them — so a hand partly covering the pipe merely loses samples, never
// the lock. The fit is gated (count, sign agreement, contrast,
// straightness, the contact crossing the lip column near the lips), the
// found aim is HELD in stable terms — the contact's offset from the
// MOUTH along the column, the angle absolute — blended across frames,
// and COASTS a short miss streak before standing down. Synthetic frames
// through a stubbed canvas — no webcam, no DOM. Moving fixtures SHIMMER:
// their pipes alternate luma a little between paints, the way a held
// instrument never sits perfectly still, so they carry motion heat;
// static fixtures never change and must never be claimed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({ Uint8ClampedArray, Float32Array });
for (const module of [
  '../src/tracking/bodyPose.ts',
  '../src/tracking/leadPipeScanner.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// A stub document whose canvas renders whatever the "video" paints at the
// downscaled size the scanner asks for.
let frame = null;
const fakeContext = {
  drawImage: (video, _x, _y, w, h) => {
    frame = video.paint(w, h);
  },
  getImageData: (_x, _y, w, h) => ({ data: frame, width: w, height: h }),
};
const fakeCanvas = { width: 0, height: 0, getContext: () => fakeContext };
context.docValue = { createElement: () => fakeCanvas };
vm.runInContext('globalThis.scanner = new LeadPipeScanner(docValue)', context);
// The fixture's lip column points face-down at scene (0, -1): pixel
// column (0, +1), straight down the frame. The mouth is the lip column's
// origin and the stable reference the found contact is held against; the
// optional grip is the gripping palm the found pipe must pass.
const scan = (video, mouth, dirX, dirY, earSpan,
  { aspect = 1, grip = null } = {}) => {
  context.videoValue = video;
  context.mouthValue = mouth;
  context.gripValue = grip;
  context.argsValue = { dirX, dirY, earSpan, aspect };
  return vm.runInContext(
    'scanner.scan(videoValue, mouthValue, gripValue, ' +
    'argsValue.dirX, argsValue.dirY, ' +
    '0, -1, argsValue.earSpan, argsValue.aspect)', context);
};
const reset = () => vm.runInContext('scanner.reset()', context);

// A square video whose frame is a set of straight pipes (each a ridge of
// a given radius and luma from an origin along a direction, both in
// DOWNSCALED pixels; `gap` blanks a pipe between two distances along it,
// like a hand wrapped around it) over a flat background. A pipe with
// nonzero `shimmer` alternates its luma by that much between paints —
// the micro-motion of a held instrument — while a zero-shimmer pipe is
// STATIC scenery that never changes between frames.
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
// (80, 32) in the 160-wide square frame; the true pipe points 20
// degrees below horizontal in scene axes (pixels negate both axes). The
// ear ruler is 0.2, so samples read from 16 to 96 pixels out. The fit is
// a continuous estimator, so expectations carry sub-pixel tolerances
// (0.02 on unit direction components, 0.01 on scene positions) instead
// of exact grid values.
const mouth = { x: 0, y: 0.3, z: 0 };
const trueAngle = -20 * Math.PI / 180;
const trueDir = { x: Math.cos(trueAngle), y: Math.sin(trueAngle) };
const rotate = (dir, angle) => ({
  x: dir.x * Math.cos(angle) - dir.y * Math.sin(angle),
  y: dir.x * Math.sin(angle) + dir.y * Math.cos(angle),
});
const angleOf = aim => Math.atan2(aim.dirY, aim.dirX);
const pipePixels = dir => ({ x: -dir.x, y: -dir.y });
const aimNear = (aim, dir, anchorY) => aim !== null &&
  Math.abs(aim.dirX - dir.x) < 0.02 && Math.abs(aim.dirY - dir.y) < 0.02 &&
  Math.abs(aim.anchor.x) < 1e-9 && Math.abs(aim.anchor.y - anchorY) < 0.01;
const brightPipe = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5);

// THE FIRST FRAME HAS NO MOTION YET: with no previous read there is no
// heat, so nothing can vote — the very first scan refines nothing.
const prior = rotate(trueDir, 0.1);
let aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.equal(aim, null,
  'The very first frame carries no motion heat: nothing votes yet');

// The prior misses the pipe by 0.1 radians: the shimmering pipe carries
// heat, the vote finds its line, the trace lands the aim on it, and the
// contact — the fitted line crossed with the lip column — stays on the
// lips the pipe passes through.
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'The dominant-line vote and trace land the aim on the moving bright ' +
  'pipe through the lips');
assert.equal(aim.coasted, false, 'A current pipe fit can anchor valve measurements');
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A steady pipe keeps a steady aim across frames');

// The held aim BLENDS across frames: after locking on the true pipe, a
// pipe now lying ON the prior pulls the angle only part way toward it.
const onPrior = pipeVideo({ x: 80, y: 32 }, pipePixels(prior), 1.5);
aim = scan(onPrior, mouth, prior.x, prior.y, 0.2);
const blend = get('SCAN_BLEND');
assert.ok(aim && Math.abs(
  angleOf(aim) - (Math.atan2(prior.y, prior.x) - 0.1 * (1 - blend))) < 0.02,
  'The held angle blends across frames instead of jumping');
reset();

// A DARK pipe on a bright background is the same ridge with the opposite
// sign: still found.
const darkPipe = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5,
  { pipe: 20, background: 200 });
scan(darkPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(darkPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A dark pipe on a bright background is found too');
reset();

// SEEKING THE MOUTHPIECE: a pipe meeting the lip column 0.2 ear spans
// BELOW the lips — scene (0, 0.26), downscaled pixel
// (80, 38.4) — slides the returned contact down the column onto it.
const shiftedPipe = pipeVideo(
  { x: 80, y: 32 + 0.2 * 0.2 * 160 }, pipePixels(trueDir), 1.5);
scan(shiftedPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(shiftedPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.26),
  'The fit seeks the mouthpiece: the contact slides along the lip column ' +
  'onto the found pipe');
// The held contact BLENDS too: back on the centered pipe, the contact
// comes only part way back toward the lips.
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aim &&
  Math.abs(aim.anchor.y - (0.3 - 0.2 * (1 - blend) * 0.2)) < 0.01,
  'The held contact blends across frames instead of jumping');
reset();

// OCCLUSION: a hand wrapped around the pipe blanks its middle third — the
// covered samples simply drop out of the vote and the fit, and the lock
// holds on the rest.
const gappedPipe = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 1.5,
  { gap: [35, 65] });
scan(gappedPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(gappedPipe, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A hand across the pipe loses samples, not the lock');
reset();

// COASTING A MISS: with the aim locked, a missed frame (flat here) keeps
// returning the held aim — an intermittent miss never flickers the line
// back to the geometric prior — and only a streak of SCAN_MISS_FRAMES
// stands the scan down.
const flat = pipeVideo({ x: 80, y: 32 }, pipePixels(trueDir), 0,
  { pipe: 40, background: 40, shimmer: 0 });
scan(brightPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2);
aim = scan(flat, mouth, prior.x, prior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A missed frame coasts the held aim instead of standing down');
assert.equal(aim.coasted, true, 'A held aim is not a new sighting of the horn');
for (let i = 0; i < get('SCAN_MISS_FRAMES'); i += 1) {
  aim = scan(flat, mouth, prior.x, prior.y, 0.2);
}
assert.equal(aim, null,
  'A long miss streak stands the scan down to the geometric prior');

// THE FAN REACHES WELL OFF A WRONG PRIOR: every candidate line runs out
// of the mouth, so a pipe half a radian off the prior — far beyond any
// narrow band around it — is still the dominant line, and still found
// (the switch from the flat frame heats the pipe's pixels).
const wildPrior = rotate(trueDir, 0.5);
aim = scan(brightPipe, mouth, wildPrior.x, wildPrior.y, 0.2);
assert.ok(aimNear(aim, trueDir, 0.3),
  'A pipe half a radian off the prior is still the dominant line found');
reset();

// TRACKING THROUGH A FLIPPING PRIOR: a near-frontal face flips the
// geometric prior's horizontal pointing with nose jitter, but once
// locked the fan centres on the TRACK — the held angle — so a flipped
// prior never moves the lock, far past the coast window: genuinely
// tracking the pipe, not coasting a memory.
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

// DOMINANCE: with two moving lines running from the mouth — a faint one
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
  'Of two moving lines from the mouth the dominant one wins, not the ' +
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

// ...and a faint MOVING pipe out-votes a strong STATIC line: the player's
// instrument always wins over the wall behind it.
const movingVsStatic = sceneVideo([
  { origin: { x: 80, y: 32 }, dir: pipePixels(strongDir),
    radius: 1.5, luma: 230, shimmer: 0 },
  { origin: { x: 80, y: 32 }, dir: pipePixels(faintDir),
    radius: 1.5, luma: 100 },
]);
scan(movingVsStatic, mouth, trueDir.x, trueDir.y, 0.2);
aim = scan(movingVsStatic, mouth, trueDir.x, trueDir.y, 0.2);
assert.ok(aimNear(aim, faintDir, 0.3),
  'A faint moving pipe out-votes a strong static background line');
reset();

// THE GRIP GATE: with a gripping palm located, a candidate line must pass
// within a hand's breadth of it, ahead of the lips. The true pipe runs
// mouth to grip, so a grip ON the pipe keeps the lock...
const onGrip = { x: 0.4 * trueDir.x, y: 0.3 + 0.4 * trueDir.y, z: 0 };
scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: onGrip });
aim = scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: onGrip });
assert.ok(aimNear(aim, trueDir, 0.3),
  'A pipe running from the mouth past the gripping palm is found');
reset();
// ...a grip well OFF the pipe gates away every candidate on it — a line
// that misses the hand cannot be the lead pipe, however strong...
const offGrip = { x: 0.4 * trueDir.x - 0.3 * trueDir.y,
  y: 0.3 + 0.4 * trueDir.y + 0.3 * trueDir.x, z: 0 };
scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: offGrip });
assert.equal(
  scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: offGrip }), null,
  'A line missing the gripping hand is never claimed, however strong');
reset();
// ...and a grip BEHIND the lips gates the whole fan: nothing ahead can
// thread it, so the geometric prior stands.
const behindGrip = { x: -0.2 * trueDir.x, y: 0.3 - 0.2 * trueDir.y, z: 0 };
scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: behindGrip });
assert.equal(
  scan(brightPipe, mouth, prior.x, prior.y, 0.2, { grip: behindGrip }), null,
  'A grip behind the lips gates every candidate: the prior stands');
reset();

// Nothing to find: a flat frame has no ridge, a pipe beyond the fan is
// never considered (the fan is the angle window), and a video without
// dimensions or an ear ruler cannot be read.
assert.equal(scan(flat, mouth, prior.x, prior.y, 0.2), null,
  'A flat frame refines nothing: the geometric prior stands');
const farPrior = rotate(trueDir, 1.0);
scan(brightPipe, mouth, farPrior.x, farPrior.y, 0.2);
assert.equal(scan(brightPipe, mouth, farPrior.x, farPrior.y, 0.2), null,
  'A pipe beyond the fan is never claimed');
assert.equal(scan({ videoWidth: 0, videoHeight: 0, paint: () => null },
  mouth, prior.x, prior.y, 0.2), null,
  'A video without dimensions scans nothing');
assert.equal(scan(brightPipe, mouth, prior.x, prior.y, 0), null,
  'No ear ruler, no scan');

console.log('Lead-pipe scanner checks passed: the fan vote converts the ' +
  'image to lines from the mouth and takes the dominant one (bright or ' +
  'dark alike, half a radian off the prior, the stronger of two), once ' +
  'locked the fan tracks the held angle (a flipped prior never moves the ' +
  'lock), the ' +
  'still background cannot vote (a static line is never claimed, a faint ' +
  'moving pipe beats a strong static one, the first frame has no heat), ' +
  'the grip gate admits only lines passing the gripping palm ahead of ' +
  'the lips, the trace refines the winner to sub-pixel, the contact ' +
  'seeks the mouthpiece on the lip column, a hand across the pipe loses ' +
  'samples not the lock, the found aim is held from the mouth and blends ' +
  'real changes across frames, a short miss streak coasts before ' +
  'standing down, and a flat frame, a pipe beyond the fan, a ' +
  'dimensionless video, or a missing ear ruler refines nothing.');
