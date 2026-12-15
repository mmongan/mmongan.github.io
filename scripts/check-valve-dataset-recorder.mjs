// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the labeled dataset capture and the trumpet
// fingering table behind it: a sounding note implies its STANDARD
// fingering (computed from the open partials in written pitch, the
// flat seventh partial skipped, written = concert + 2 for a Bb
// trumpet; pedals and altissimo read null); frames with a scanned
// window AND a fingered note are kept as `held` records — stamped
// with the note, its stability, the window geometry, whether the pipe
// was located, the reader's estimates (the classifier's pressed
// probability among them), and the PNG window — and scanned GAP frames between two
// notes resolve BY LOOKAHEAD into `transition` records labeled from
// the last fingering to the next (a rest past TRANSITION_MAX_MS, a
// gap before the first note, and pending frames left at stop label
// nothing) — downloading one local JSON-LINES file on stop. Stubbed
// canvas and document — no DOM, no mic, no webcam.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const anchors = [];
const blobs = [];
let encoded = 0;
const canvasStub = {
  width: 0,
  height: 0,
  getContext: () => ({ putImageData: () => { encoded += 1; } }),
  toDataURL: () => `data:image/png;base64,FAKE${encoded}`,
};
const documentStub = {
  createElement: tag => {
    if (tag === 'canvas') return canvasStub;
    const anchor = { href: '', download: '', click: () => anchors.push(anchor) };
    return anchor;
  },
};
const context = vm.createContext({
  Blob,
  URL: {
    createObjectURL: blob => {
      blobs.push(blob);
      return 'blob:local';
    },
    revokeObjectURL: () => {},
  },
  setTimeout: () => 0,
});
for (const module of ['../src/tracking/trumpetFingering.ts',
  '../src/ui/valveDatasetRecorder.ts']) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}

// THE FINGERING TABLE, concert pitch in, [valve1, valve2, valve3] out.
// (vm arrays carry another realm's prototype: rebuild them host-side
// so deepEqual compares values, not realms.)
const hostArray = value => (value === null ? null : Array.from(value));
const fingering = frequency => hostArray(vm.runInContext(
  `fingeringForFrequency(${frequency})`, context));
assert.deepEqual(fingering(233.08), [0, 0, 0],
  'Concert Bb3 is written C4: the open horn');
assert.deepEqual(fingering(220), [0, 1, 0],
  'Concert A3 is written B3: valve 2');
assert.deepEqual(fingering(207.65), [1, 0, 0],
  'Concert Ab3 is written Bb3: valve 1');
assert.deepEqual(fingering(392), [1, 1, 0],
  'Concert G4 is written A4: valves 1+2 off the C5 partial');
assert.deepEqual(fingering(164.81), [1, 1, 1],
  'Concert E3 is written F#3: all three valves, the deepest fingering');
// The flat seventh partial players avoid is skipped: written A5 reads
// 1+2 down from C6, not off the unused Bb5 partial.
assert.deepEqual(fingering(783.99), [1, 1, 0],
  'Concert G5 is written A5: 1+2 off C6, the seventh partial skipped');
assert.equal(fingering(80), null, 'A pedal tone carries no standard label');
assert.equal(fingering(0), null, 'A degenerate frequency labels nothing');
assert.deepEqual(
  hostArray(vm.runInContext('fingeringForConcertMidi(57.4)', context)),
  [0, 1, 0], 'A fractional MIDI note rounds to its nearest semitone');

// THE RECORDER lifecycle.
context.docValue = documentStub;
vm.runInContext('globalThis.recorder = new ValveDatasetRecorder(docValue)',
  context);
const run = expression => vm.runInContext(`recorder.${expression}`, context);
context.windowValue = {
  image: { width: 128, height: 128, data: new Uint8ClampedArray(4) },
  pipeX: -0.77,
  pipeY: -0.64,
  earSpanPx: 80,
  seatOffsetX: 0,
  seatOffsetY: 0.25,
  pipeLocated: true,
};
// The same window read without a located pipe (the face-direction
// regime): the record says which regime it was captured in.
context.unlocatedValue = { ...context.windowValue, pipeLocated: false };
context.readingValue =
  { frequency: 220, note: 'A3', cents: 1.2, clarity: 0.95 };
context.estimatesValue = [
  { distanceFromClosed: 0.08, fraction: 0.73, fingerDrop: 0,
    pressedProbability: 0.73123 },
  { distanceFromClosed: 0, fraction: 0, fingerDrop: 0.08 },
  { distanceFromClosed: null, fraction: null, fingerDrop: null },
];
const capture = (window, reading, estimates, timeMs) => vm.runInContext(
  `recorder.capture(${window}, ${reading}, ${estimates}, ${timeMs})`, context);

assert.equal(run('recording'), false, 'Idle before start');
capture('windowValue', 'readingValue', 'estimatesValue', 500);
assert.equal(run('frames'), 0, 'Nothing is kept before start');
assert.equal(run('start()'), true, 'A capture starts');
assert.equal(run('recording'), true, 'The capture reports running');

// Frames with BOTH a scanned window and a fingered note are kept as
// held records — capture() says which, for the training guide's
// progress — and a scanned gap frame waits PENDING until the next
// note says what it was a transition into.
assert.equal(capture('windowValue', 'readingValue', 'estimatesValue', 1000),
  true, 'A kept frame reports itself kept');
assert.equal(run('frames'), 1, 'A labeled frame is kept');
assert.equal(capture('null', 'readingValue', 'null', 1033), false,
  'A skipped frame reports itself skipped');
assert.equal(run('frames'), 1, 'No window, nothing kept');
capture('unlocatedValue', 'null', 'null', 1066);
assert.equal(run('frames'), 1,
  'A scanned gap frame is not written yet: it waits for the next note');
capture('windowValue', 'readingValue', 'null', 1100);
assert.equal(run('frames'), 3,
  'The next note resolves the gap frame into a transition record');
capture('windowValue', 'readingValue', 'null', 1400);
assert.equal(run('frames'), 4, 'Labeled frames keep accumulating');
// A note off the table (a pedal) is no held label — mid-transition it
// buffers like silence (a half-valve smear IS the transition
// sounding), and at stop an unresolved buffer is dropped.
context.pedalValue = { frequency: 80, note: 'Eb2', cents: 0, clarity: 0.9 };
capture('windowValue', 'pedalValue', 'null', 1500);
assert.equal(run('frames'), 4, 'An off-table note is never a held label');

// Stopping downloads ONE local JSON-LINES file whose records carry the
// label, the stability clock, the geometry, and the PNG window.
run('stop()');
assert.equal(run('recording'), false, 'Stopping ends the capture');
assert.equal(anchors.length, 1, 'Stopping downloads exactly one dataset');
assert.ok(/^valve-dataset-.+\.jsonl$/.test(anchors[0].download),
  'The dataset downloads as a timestamped JSON-LINES file');
assert.equal(anchors[0].href, 'blob:local', 'The dataset is a LOCAL object URL');
const text = await blobs[0].text();
const records = text.trim().split('\n').map(line => JSON.parse(line));
assert.equal(records.length, 4,
  'One record per kept frame, the resolved transition included; the ' +
  'unresolved pedal buffer is dropped');
assert.deepEqual(records.map(record => record.frame), [0, 1, 2, 3],
  'Frames number in order');
assert.deepEqual(records.map(record => record.kind),
  ['held', 'transition', 'held', 'held'],
  'The gap frame lands between its notes as a transition record');
for (const record of records) {
  assert.ok(record.window.startsWith('data:image/png'),
    'Each record carries the PNG window');
  assert.ok(record.pipeX === -0.77 && record.pipeY === -0.64 &&
    record.earSpanPx === 80 && record.seatOffsetX === 0 &&
    record.seatOffsetY === 0.25,
    'Each record carries the window geometry');
}
for (const record of [records[0], records[2], records[3]]) {
  assert.equal(record.note, 'A3');
  assert.deepEqual(record.fingering, [0, 1, 0],
    'Each held record carries the sounding note\'s standard fingering');
}
const transition = records[1];
assert.ok(transition.noteFrom === 'A3' && transition.noteTo === 'A3',
  'A transition record names the notes either side of the gap');
assert.deepEqual(transition.fingeringFrom, [0, 1, 0],
  'A transition record carries the fingering it left');
assert.deepEqual(transition.fingeringTo, [0, 1, 0],
  'A transition record carries the fingering it was flying toward');
assert.equal(transition.note, null,
  'A silent gap frame heard nothing, and says so');
assert.equal(transition.timeMs, 1066,
  'The transition record keeps its own frame time');
assert.equal(records[0].stableMs, 0, 'A fresh note starts its clock');
assert.equal(records[2].stableMs, 0,
  'Silence between notes resets the stability clock');
assert.equal(records[3].stableMs, 300,
  'A held note accumulates stability for the trainer\'s transition filter');
assert.deepEqual(records[0].estimates[1],
  { distanceFromClosed: 0, fraction: 0, fingerDrop: 0.08 },
  'The reader\'s own estimates ride along for comparison');
assert.equal(records[0].estimates[0].pressedProbability, 0.731,
  'The classifier\'s pressed probability rides along, rounded to a ' +
  'thousandth');
assert.ok(!('pressedProbability' in records[0].estimates[1]),
  'A valve without a classifier result writes no probability field');
assert.deepEqual(records.map(record => record.pipeLocated),
  [true, false, true, true],
  'Each record says whether its window was read with a located pipe — a ' +
  'transition record keeps the flag of its own frame');
assert.equal(records[1].estimates, null,
  'A frame without estimates records null');

// After the stop everything is forgotten.
assert.equal(run('frames'), 0, 'The stop clears the kept frames');
capture('windowValue', 'readingValue', 'null', 2000);
assert.equal(run('frames'), 0, 'A stopped recorder keeps nothing');

// TRANSITIONS RESOLVE ONLY WITHIN THE LOOKAHEAD WINDOW: a gap before
// the first note has nothing to fly from, and a rest longer than
// TRANSITION_MAX_MS is no transition at all.
run('start()');
capture('windowValue', 'null', 'null', 5000);
capture('windowValue', 'readingValue', 'null', 5100);
assert.equal(run('frames'), 1,
  'A gap before the first note resolves into nothing');
capture('windowValue', 'null', 'null', 5300);
capture('windowValue', 'null', 'null', 6000);
capture('windowValue', 'readingValue', 'null', 6100);
assert.equal(run('frames'), 2,
  'A rest past the lookahead window is no transition');
run('stop()');
const restRecords = (await blobs[1].text()).trim().split('\n')
  .map(line => JSON.parse(line));
assert.ok(restRecords.length === 2 &&
  restRecords.every(record => record.kind === 'held'),
  'The rest take holds only its two held records');

// An empty capture downloads nothing.
run('start()');
run('stop()');
assert.equal(anchors.length, 2, 'An empty capture downloads nothing');

// Without a 2d context there is nothing to encode with: start fails
// cleanly.
context.bareDocValue = {
  createElement: () => ({ getContext: () => null }),
};
vm.runInContext('globalThis.bare = new ValveDatasetRecorder(bareDocValue)',
  context);
assert.equal(vm.runInContext('bare.start()', context), false,
  'A canvas without 2d support fails start() instead of throwing');

console.log('Valve-dataset-recorder checks passed: the fingering table ' +
  'computes each note\'s STANDARD fingering from the written open ' +
  'partials (the flat seventh skipped, written = concert + 2, pedals ' +
  'and altissimo null); frames with a scanned window AND a fingered ' +
  'sounding note are kept as held records — stamped with the note, a ' +
  'stability clock that resets through silence, the window geometry, ' +
  'whether the pipe was located, the reader\'s estimates (the ' +
  'classifier\'s pressed probability included), and the PNG window — ' +
  'scanned gap frames ' +
  'resolve BY LOOKAHEAD into transition records labeled from the last ' +
  'fingering to the next (gaps before the first note, rests past the ' +
  'window, and buffers left at stop label nothing), all downloaded as ' +
  'ONE local JSON-LINES file on stop, empty captures downloading ' +
  'nothing.');
