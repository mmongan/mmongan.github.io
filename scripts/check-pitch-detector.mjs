// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for on-device pitch detection: the YIN pure core
// (detectPitch) on synthesized waves — a pure tone, a trumpet-like
// harmonic stack with a weak fundamental, silence, noise, and an
// above-range tone that must read null rather than an octave low —
// note naming, and the PitchDetector lifecycle on stubbed microphone
// and audio-context objects: no real mic, no DOM, no audio hardware.
// Loads mediaInputs.ts (the shared C920 device preference and lister
// both pickers use) into the same context first.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const file of ['mediaInputs.ts', 'pitchDetector.ts']) {
  const source = readFileSync(
    new URL(`../src/tracking/${file}`, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
// The detector imports the shared lister under an alias (its own
// method shares the name); recreate the alias the stripped import lost.
vm.runInContext('globalThis.listMediaInputs = listInputs;', context);
const get = name => vm.runInContext(name, context);

const RATE = 48000;
const WINDOW = get('PITCH_WINDOW_SAMPLES');
const tone = (partials, length = WINDOW) => {
  const samples = new Float32Array(length);
  for (const [frequency, amplitude] of partials) {
    for (let i = 0; i < length; i += 1) {
      samples[i] += amplitude * Math.sin((2 * Math.PI * frequency * i) / RATE);
    }
  }
  return samples;
};
const detect = samples => {
  context.samplesValue = samples;
  return vm.runInContext(`detectPitch(samplesValue, ${RATE})`, context);
};

assert.ok(get('PITCH_MIN_HZ') < get('PITCH_MAX_HZ'),
  'The searched range is ordered');

// A pure tone reads its frequency to sub-Hz, with high clarity.
let estimate = detect(tone([[440, 0.5]]));
assert.ok(estimate && Math.abs(estimate.frequency - 440) < 1.5 &&
  estimate.clarity > 0.9,
  'A 440 Hz tone reads 440 Hz with high clarity');

// A trumpet-like stack — the 2nd and 3rd harmonics louder than the
// fundamental — still reads the FUNDAMENTAL: YIN finds the composite
// period, not the loudest partial.
estimate = detect(tone([
  [233.08, 0.15], [466.16, 0.4], [699.24, 0.3], [932.32, 0.15]]));
assert.ok(estimate && Math.abs(estimate.frequency - 233.08) < 2.4,
  'A harmonic-rich tone reads its fundamental, not a loud partial');

// Silence and near-silence read null — the RMS gate, not a pitch hunt
// through room noise.
assert.equal(detect(new Float32Array(WINDOW)), null, 'Silence reads null');
assert.equal(detect(tone([[440, 0.003]])), null,
  'A near-silent tone reads null under the RMS gate');

// Noise reads null: nothing periodic, no dip under the threshold.
const noise = new Float32Array(WINDOW);
let seed = 1;
for (let i = 0; i < WINDOW; i += 1) {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  noise[i] = (seed / 2 ** 32 - 0.5) * 0.6;
}
assert.equal(detect(noise), null, 'White noise reads null');

// A tone ABOVE the search range reads null, never the octave below it:
// the dip the search finds at twice the true period also dips at its
// half, and the half-period guard rejects it.
assert.equal(detect(tone([[2000, 0.5]])), null,
  'An above-range tone reads null rather than an octave low');

// Degenerate windows read null.
assert.equal(detect(new Float32Array(2)), null, 'A tiny window reads null');
context.samplesValue = tone([[440, 0.5]]);
assert.equal(vm.runInContext('detectPitch(samplesValue, 0)', context), null,
  'A zero sample rate reads null');

// The volume meter's scaling: window RMS onto a decibel fill fraction
// — silence and the floor sit empty, full scale fills, the silence
// gate sits visibly above empty, and louder is always fuller.
const fraction = rms => vm.runInContext(`levelMeterFraction(${rms})`, context);
assert.equal(fraction(0), 0, 'Silence leaves the meter empty');
assert.equal(fraction(-1), 0, 'A degenerate level leaves the meter empty');
assert.equal(fraction(1), 1, 'Full scale fills the meter');
assert.equal(fraction(2), 1, 'The fill clamps at full scale');
assert.ok(Math.abs(fraction(0.01) - 1 / 3) < 1e-9,
  '-40 dB fills a third of a -60 dB meter');
const atFloor = fraction(10 ** (get('METER_FLOOR_DB') / 20));
assert.ok(Math.abs(atFloor) < 1e-9, 'The floor sits empty');
const gate = fraction(get('MIN_LEVEL_RMS'));
assert.ok(gate > 0.1 && gate < 0.3,
  'The silence gate sits visibly above empty on the meter');
assert.ok(fraction(0.1) > fraction(0.01), 'Louder is always fuller');

// Note naming: nearest equal-tempered note at A4 = 440, flats, signed
// cents.
const note = frequency => vm.runInContext(
  `noteFromFrequency(${frequency})`, context);
assert.equal(note(440).note, 'A4');
assert.ok(Math.abs(note(440).cents) < 1e-9, 'A4 is 0 cents off itself');
assert.equal(note(466.164).note, 'Bb4', 'Black keys name in flats');
assert.equal(note(261.626).note, 'C4');
const sharp = note(452);
assert.ok(sharp.note === 'A4' && sharp.cents > 40 && sharp.cents < 50,
  'A sharp tone names the nearest note with signed cents');
assert.equal(note(0), null, 'A degenerate frequency names nothing');

// THE LIFECYCLE on stubs: start() asks for the mic with speech
// processing OFF, wires the analyser, and exposes the raw stream;
// sample() throttles its reads and holds between; stop() releases the
// tracks, closes the context, and forgets the reading.
let stoppedTracks = 0;
const micTrack = {
  label: 'Stub Microphone',
  muted: false,
  readyState: 'live',
  stop: () => { stoppedTracks += 1; },
};
const fakeStream = {
  getTracks: () => [micTrack],
  getAudioTracks: () => [micTrack],
};
let constraints = null;
let closed = 0;
let resumed = 0;
const order = [];
let wave = tone([[440, 0.5]]);
const analyser = {
  fftSize: 0,
  getFloatTimeDomainData: buffer => buffer.set(wave),
};
context.mediaValue = {
  getUserMedia: async asked => {
    order.push('media');
    constraints = asked;
    return fakeStream;
  },
  enumerateDevices: async () => [
    { kind: 'audioinput', deviceId: 'default', label: 'Default - Stub Microphone' },
    { kind: 'videoinput', deviceId: 'cam', label: 'Stub Camera' },
    { kind: 'audioinput', deviceId: 'alt', label: '' },
  ],
};
const audioContext = {
  state: 'running',
  sampleRate: RATE,
  resume: async () => { resumed += 1; },
  createAnalyser: () => analyser,
  createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }),
  close: () => { closed += 1; },
};
context.audioContextValue = audioContext;
context.factoryValue = () => {
  order.push('context');
  return audioContext;
};
vm.runInContext(
  'globalThis.detector = new PitchDetector(mediaValue, factoryValue)',
  context);
await vm.runInContext('detector.start()', context);
assert.deepEqual(order, ['context', 'media'],
  'The audio context is born BEFORE the mic prompt: inside the ' +
  'click\'s user activation, never suspended behind long awaits');
assert.ok(constraints && constraints.audio &&
  constraints.audio.echoCancellation === false &&
  constraints.audio.noiseSuppression === false &&
  constraints.audio.autoGainControl === false,
  'The mic is asked for without speech processing');
assert.equal(analyser.fftSize, WINDOW,
  'The analyser window matches the pure core\'s');
assert.equal(vm.runInContext('detector.stream', context), fakeStream,
  'The raw mic stream is exposed for the recorder');
assert.ok(!('deviceId' in constraints.audio),
  'A default start names no device: the system default');
// The input device is visible: its label, and trouble on the track —
// a system-muted track reads pure silence with no error anywhere, so
// the HUD must be able to say so.
assert.equal(vm.runInContext('detector.inputLabel', context),
  'Stub Microphone', 'The opened input\'s label is exposed');
assert.equal(vm.runInContext('detector.inputTrouble', context), null,
  'A healthy track reports no trouble');
micTrack.muted = true;
assert.equal(vm.runInContext('detector.inputTrouble', context), 'muted',
  'A system-muted track is reported');
micTrack.readyState = 'ended';
assert.equal(vm.runInContext('detector.inputTrouble', context), 'ended',
  'A dead track reports ended, even while muted');
micTrack.muted = false;
micTrack.readyState = 'live';
// The device list for the picker: audio inputs only, blank labels
// (permission not yet granted) filled with a numbered placeholder.
const inputs = Array.from(
  await vm.runInContext('detector.listInputs()', context),
  device => `${device.id}:${device.label}`);
assert.deepEqual(inputs,
  ['default:Default - Stub Microphone', 'alt:Microphone 2'],
  'listInputs() filters to audio inputs and fills blank labels');
// The same shared lister serves the camera picker.
const cameras = Array.from(
  await vm.runInContext("listInputs(mediaValue, 'videoinput')", context),
  device => `${device.id}:${device.label}`);
assert.deepEqual(cameras, ['cam:Stub Camera'],
  'listInputs() lists video inputs for the camera picker');
let reading = vm.runInContext('detector.sample(0)', context);
assert.equal(reading.note, 'A4', 'The detector reads the sounding note');
const level = vm.runInContext('detector.level', context);
assert.ok(level > 0.3 && level < 0.4,
  'The input level reads the window\'s RMS: proof of life for the HUD');
wave = tone([[523.25, 0.5]]);
reading = vm.runInContext('detector.sample(10)', context);
assert.equal(reading.note, 'A4',
  'Within the sample interval the last reading holds');
reading = vm.runInContext('detector.sample(100)', context);
assert.equal(reading.note, 'C5', 'A due sample reads the new note');
// A browser that suspends the context is visible, and a real gesture
// resumes it.
audioContext.state = 'suspended';
assert.equal(vm.runInContext('detector.suspended', context), true,
  'A suspended context is reported, not silently zero');
vm.runInContext('detector.resumeIfSuspended()', context);
assert.ok(resumed > 0, 'A gesture resume reaches the suspended context');
audioContext.state = 'running';
vm.runInContext('detector.stop()', context);
assert.ok(stoppedTracks > 0 && closed > 0,
  'stop() releases the mic tracks and closes the audio context');
assert.equal(vm.runInContext('detector.stream', context), null,
  'The stream is gone after stop()');
assert.equal(vm.runInContext('detector.sample(200)', context), null,
  'A stopped detector reads null');
assert.equal(vm.runInContext('detector.level', context), 0,
  'A stopped detector reads level 0');
assert.equal(vm.runInContext('detector.inputLabel', context), '',
  'A stopped detector has no input label');
assert.equal(vm.runInContext('detector.inputTrouble', context), null,
  'A stopped detector reports no trouble');

// A restart may name an exact device: the HUD's mic picker switching
// inputs.
await vm.runInContext("detector.start('alt')", context);
assert.equal(constraints.audio.deviceId.exact, 'alt',
  'A named device is asked for exactly');
vm.runInContext('detector.stop()', context);

// With no explicit device, start() PREFERS the C920 webcam's own mic
// when one is present — the mic pointed at the player — and an
// explicit pick still overrides it; a failed enumeration falls back
// to the system default instead of failing the start.
let preferredConstraints = null;
context.c920MediaValue = {
  getUserMedia: async asked => {
    preferredConstraints = asked;
    return fakeStream;
  },
  enumerateDevices: async () => [
    { kind: 'audioinput', deviceId: 'default', label: 'Default - Headset' },
    { kind: 'audioinput', deviceId: 'cam920',
      label: 'Microphone (HD Pro Webcam C920)' },
  ],
};
context.plainFactoryValue = () => ({
  state: 'running',
  sampleRate: RATE,
  resume: async () => {},
  createAnalyser: () => analyser,
  createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }),
  close: () => {},
});
vm.runInContext(
  'globalThis.pref = new PitchDetector(c920MediaValue, plainFactoryValue)',
  context);
await vm.runInContext('pref.start()', context);
assert.equal(preferredConstraints.audio.deviceId.exact, 'cam920',
  'No explicit device: the C920 webcam\'s own mic is preferred');
vm.runInContext('pref.stop()', context);
await vm.runInContext("pref.start('default')", context);
assert.equal(preferredConstraints.audio.deviceId.exact, 'default',
  'An explicit pick overrides the preference');
vm.runInContext('pref.stop()', context);
let fallbackConstraints = null;
context.failEnumMediaValue = {
  getUserMedia: async asked => {
    fallbackConstraints = asked;
    return fakeStream;
  },
  enumerateDevices: async () => { throw new Error('no enumeration'); },
};
vm.runInContext(
  'globalThis.noEnum = new PitchDetector(failEnumMediaValue, plainFactoryValue)',
  context);
await vm.runInContext('noEnum.start()', context);
assert.ok(!('deviceId' in fallbackConstraints.audio),
  'A failed enumeration falls back to the system default');
vm.runInContext('noEnum.stop()', context);

// Without media devices, start() rejects — the caller carries on
// without pitch; tracking never depends on the mic.
vm.runInContext('globalThis.bare = new PitchDetector(null, () => null)',
  context);
await assert.rejects(() => vm.runInContext('bare.start()', context),
  'start() rejects without media devices');

// A denied mic prompt closes the context that was already opened for
// it, and leaves the detector inactive.
let deniedClosed = 0;
context.denyMediaValue = {
  getUserMedia: async () => { throw new Error('denied'); },
};
context.denyFactoryValue = () => ({
  state: 'running',
  resume: async () => {},
  close: () => { deniedClosed += 1; },
});
vm.runInContext(
  'globalThis.denied = new PitchDetector(denyMediaValue, denyFactoryValue)',
  context);
await assert.rejects(() => vm.runInContext('denied.start()', context),
  'A denied mic rejects start()');
assert.ok(deniedClosed > 0, 'A denied mic closes the context it opened');
assert.equal(vm.runInContext('denied.active', context), false,
  'A denied detector stays inactive');

console.log('Pitch-detector checks passed: the YIN pure core reads a ' +
  'pure tone and a harmonic-rich tone\'s FUNDAMENTAL, nulls silence ' +
  'under the RMS gate, noise, above-range tones (the half-period ' +
  'guard, never an octave low) and degenerate windows; notes name in ' +
  'flats with signed cents at A4 = 440; the volume meter\'s decibel ' +
  'fill runs empty at the floor to full at full scale with the silence ' +
  'gate visibly above empty; and the lifecycle births the ' +
  'audio context BEFORE the mic prompt (inside the gesture\'s user ' +
  'activation), asks for the mic without speech processing (the C920 ' +
  'webcam\'s own mic preferred, an explicit pick overriding, the ' +
  'system default when neither applies), retains ' +
  'the source node, exposes the raw stream for the recorder and the ' +
  'input LEVEL, LABEL, TROUBLE (muted/ended) and SUSPENDED state for ' +
  'the HUD, lists the audio inputs for the picker, resumes on a gesture, ' +
  'throttles and holds its readings, closes the context on a denied ' +
  'prompt, and stop() releases the tracks, closes the context, and ' +
  'forgets everything.');
