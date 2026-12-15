// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Offline valve-position analysis of a RECORDED clip: runs the valve
// reader's PURE CORE (src/tracking/valveReader.ts, read()) over the
// valve-crop inset composited into a recorded take, printing each
// valve's estimated distance from closed per frame. The recorded inset
// IS the captured window (VALVE_CROP_EAR_SPANS square on the ear
// ruler), so one ear span is a fixed 1/2.0 of its side and no tracking
// is needed — only where the inset sits in the clip, which way the
// pipe points in it, and where valve 2 stands on the pipe line (the
// stems are a fixed reach, VALVE_STEM_REACH_EAR_SPANS, out along the
// pipe from the mouthpiece; the reader fits the bank within its reach
// tolerance of that seat).
//
// Decoding needs ffmpeg (Node cannot decode VP9): a system `ffmpeg` on
// PATH, the FFMPEG environment variable, or
// `npm install --save-dev @ffmpeg-installer/ffmpeg`.
//
// Usage:
//   node scripts/analyze-valve-clip.mjs CLIP --inset X,Y,S --angle DEG
//     [--seat-offset-x DX] [--seat-offset-y DY] [--fps N]
//   --inset  the inset square in CLIP pixels: left X, top Y, side S
//            (the recorder puts it at the bottom-right, 160 CSS px and
//            a 12 CSS px margin scaled by the recording pixel ratio —
//            extract a frame with ffmpeg to measure it exactly).
//   --angle  the pipe's direction out of the mouth AS SEEN IN THE
//            INSET, in degrees clockwise from screen-right (the inset
//            is mirrored like the preview; y runs down, so a horn
//            sloping down-left is around 200).
//   --seat-offset-x, --seat-offset-y  where valve 2 stands on the pipe
//            line, as seen in the inset: its offset right of and below
//            the inset centre, in ear spans (defaults 0 and 0.25, the
//            crop's own seat; use 0 and 0 for older centred-seat clips).
//   --fps    resample the clip to this rate first (default: native).

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const READ_PIXELS = 128;
const FRAME_BYTES = READ_PIXELS * READ_PIXELS;
// The inset captures VALVE_CROP_EAR_SPANS (2.0) ear spans across its
// square, so downscaled to READ_PIXELS one ear span is this many.
const EAR_SPAN_PX = READ_PIXELS / 2.0;

const args = process.argv.slice(2);
const clip = args.find(arg => !arg.startsWith('--'));
const option = name => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const inset = (option('inset') ?? '').split(',').map(Number);
const angle = Number(option('angle'));
const seatOffsetX = option('seat-offset-x')
  ? Number(option('seat-offset-x')) : 0;
const seatOffsetY = option('seat-offset-y')
  ? Number(option('seat-offset-y')) : 0.25;
const fps = option('fps') ? Number(option('fps')) : null;
if (!clip || inset.length !== 3 || inset.some(value => !Number.isFinite(value)) ||
    !Number.isFinite(angle) || !Number.isFinite(seatOffsetX) ||
    !Number.isFinite(seatOffsetY)) {
  console.error('Usage: node scripts/analyze-valve-clip.mjs CLIP ' +
    '--inset X,Y,S --angle DEG [--seat-offset-x DX] [--seat-offset-y DY] ' +
    '[--fps N]');
  process.exit(1);
}
const [insetX, insetY, insetSide] = inset;
const pipeX = Math.cos((angle * Math.PI) / 180);
const pipeY = Math.sin((angle * Math.PI) / 180);

// The reader's pure core, loaded exactly as the standalone check loads
// it (a native module: the bank fit is slow inside a vm context) — no
// canvas, no DOM.
const source = stripTypeScriptTypes(readFileSync(
  new URL('../src/tracking/valveReader.ts', import.meta.url), 'utf8'),
{ mode: 'transform' });
const { ValveReader } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const reader = new ValveReader(
  { createElement: () => ({ getContext: () => null }) });
const read = luma => reader.read(luma, READ_PIXELS, pipeX, pipeY,
  EAR_SPAN_PX, seatOffsetX, seatOffsetY);

// ffmpeg: FFMPEG env, the optional @ffmpeg-installer package, or PATH.
let ffmpeg = process.env.FFMPEG ?? null;
if (!ffmpeg) {
  try {
    const installer = await import('@ffmpeg-installer/ffmpeg');
    ffmpeg = installer.default?.path ?? installer.path;
  } catch {
    ffmpeg = 'ffmpeg';
  }
}

const filters = [];
if (fps) filters.push(`fps=${fps}`);
filters.push(`crop=${insetSide}:${insetSide}:${insetX}:${insetY}`,
  `scale=${READ_PIXELS}:${READ_PIXELS}`, 'format=gray');
const decoder = spawn(ffmpeg, [
  '-v', 'error', '-i', clip,
  '-vf', filters.join(','),
  '-f', 'rawvideo', '-',
], { stdio: ['ignore', 'pipe', 'inherit'] });
decoder.on('error', error => {
  console.error(`Could not start ffmpeg (${error.message}). Install a ` +
    'system ffmpeg, set FFMPEG to its path, or run ' +
    '`npm install --save-dev @ffmpeg-installer/ffmpeg`.');
  process.exit(1);
});

const format = estimate => (estimate.fraction === null ? '  -  '
  : `${estimate.fraction.toFixed(2)} (${estimate.distanceFromClosed
    .toFixed(3)} es${estimate.fingerDrop === null ? ''
    : `, drop ${estimate.fingerDrop.toFixed(3)}`}${estimate.orthogonalReference
      ? `, tube ${estimate.orthogonalReference.startX.toFixed(1)},` +
        `${estimate.orthogonalReference.startY.toFixed(1)}→` +
        `${estimate.orthogonalReference.endX.toFixed(1)},` +
        `${estimate.orthogonalReference.endY.toFixed(1)}`
      : ', tube -'})`);
let pending = Buffer.alloc(0);
let frameIndex = 0;
const seen = [0, 0, 0];
const pressed = [0, 0, 0];
const dropped = [0, 0, 0];
decoder.stdout.on('data', chunk => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= FRAME_BYTES) {
    const luma = new Float32Array(FRAME_BYTES);
    for (let i = 0; i < FRAME_BYTES; i += 1) luma[i] = pending[i];
    pending = pending.subarray(FRAME_BYTES);
    const estimates = read(luma);
    for (let i = 0; i < 3; i += 1) {
      const fraction = estimates[i]?.fraction;
      if (fraction === null || fraction === undefined) continue;
      seen[i] += 1;
      if (fraction < 0.5) pressed[i] += 1;
      const drop = estimates[i]?.fingerDrop;
      if (drop !== null && drop !== undefined && drop >= 0.055) {
        dropped[i] += 1;
      }
    }
    console.log(`frame ${String(frameIndex).padStart(4)}  ` +
      estimates.map(format).join('  |  '));
    frameIndex += 1;
  }
});
decoder.on('close', code => {
  if (code !== 0) {
    console.error(`ffmpeg exited with code ${code}`);
    process.exit(1);
  }
  console.log(`\n${frameIndex} frames read. Per valve (1 nearest the ` +
    'mouth): measured frames, of them pressed past half travel, and ' +
    'frames the finger dropped at least half a stroke below the ' +
    'highest finger (the relative difference in finger height above ' +
    'the cap):');
  for (let i = 0; i < 3; i += 1) {
    console.log(`  valve ${i + 1}: ${seen[i]} measured, ` +
      `${pressed[i]} pressed, ${dropped[i]} dropped`);
  }
});
