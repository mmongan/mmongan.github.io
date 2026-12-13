// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the video recorder: the clean camera view
// composited per presented frame — black letterbox bars, the MIRRORED
// video in its object-fit: contain rect, and the live VALVE CROP inset
// (the capture region) at its on-screen bottom-right corner, scaled by
// the recording's pixel ratio — with the pose box and render canvas
// deliberately excluded — captured into a MediaRecorder and
// downloaded locally on stop (empty chunks dropped, tracks released,
// idle when not recording, start failing cleanly without recorder
// support), and RECORDED WITH SOUND when a microphone stream rides
// along: its first audio track cloned into the take, an audio-bearing
// mime chosen, the shared mic never stopped. Stub
// document/MediaRecorder/URL — no DOM, no webcam, no mic.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const calls = [];
const context2d = {
  fillStyle: '',
  strokeStyle: '',
  lineWidth: 0,
  fillRect: (...args) => calls.push(['fillRect', ...args]),
  strokeRect: (...args) => calls.push(['strokeRect', ...args]),
  drawImage: (source, ...args) => calls.push(['drawImage', source.name, ...args]),
  save: () => calls.push(['save']),
  restore: () => calls.push(['restore']),
  translate: (...args) => calls.push(['translate', ...args]),
  scale: (...args) => calls.push(['scale', ...args]),
};
const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
const compositeCanvas = {
  name: 'composite', width: 0, height: 0,
  getContext: () => context2d,
  captureStream: () => ({
    getTracks: () => tracks,
    addTrack: track => tracks.push(track),
  }),
};
const anchors = [];
const documentStub = {
  createElement: tag => {
    if (tag === 'canvas') return compositeCanvas;
    const anchor = { href: '', download: '', click: () => anchors.push(anchor) };
    return anchor;
  },
};
const createdUrls = [];
class MediaRecorderStub {
  static instances = [];
  static throwOnConstruct = false;
  static isTypeSupported(type) {
    return ['video/webm;codecs=vp9', 'video/webm;codecs=vp9,opus',
      'video/webm'].includes(type);
  }
  constructor(stream, options) {
    if (MediaRecorderStub.throwOnConstruct) throw new Error('unsupported');
    this.stream = stream;
    this.options = options;
    this.state = 'inactive';
    this.listeners = new Map();
    MediaRecorderStub.instances.push(this);
  }
  addEventListener(name, listener) {
    const list = this.listeners.get(name) ?? [];
    list.push(listener);
    this.listeners.set(name, list);
  }
  emit(name, event) {
    for (const listener of this.listeners.get(name) ?? []) listener(event);
  }
  start(timesliceMs) {
    this.timesliceMs = timesliceMs;
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.emit('stop');
  }
}

const context = vm.createContext({
  document: documentStub,
  MediaRecorder: MediaRecorderStub,
  URL: {
    createObjectURL: blob => {
      createdUrls.push(blob);
      return 'blob:local';
    },
    revokeObjectURL: () => {},
  },
  Blob,
  setTimeout: () => 0,
});
const source = readFileSync(
  new URL('../src/ui/videoRecorder.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);

// A 640×480 camera into a 1000×500 frame: the contain rect is 666.67 wide,
// full height, letterboxed 166.67 from each side. The render canvas's
// backing pixels are twice its CSS size (clientWidth 500), so on-screen
// CSS placements scale by 2 into the recording. The valve inset starts
// hidden (no 'live' class).
context.video = { name: 'video', videoWidth: 640, videoHeight: 480 };
context.renderCanvas =
  { name: 'render', width: 1000, height: 500, clientWidth: 500 };
context.overlay = { name: 'overlay', width: 640, height: 480 };
const valveClasses = new Set();
context.valveCrop = {
  name: 'valve', width: 160, height: 160,
  classList: { contains: name => valveClasses.has(name) },
};
vm.runInContext(
  'globalThis.recorder = ' +
  'new VideoRecorder(video, renderCanvas, valveCrop)',
  context);
const run = expression => vm.runInContext(`recorder.${expression}`, context);

// Not recording: capture composites nothing.
run('capture()');
assert.equal(calls.length, 0, 'Idle capture draws nothing');

// Starting sizes the take to the render canvas and picks the first
// supported mime type.
assert.equal(run('start()'), true, 'A supported browser starts a take');
assert.ok(compositeCanvas.width === 1000 && compositeCanvas.height === 500,
  "The take is sized to the render canvas's pixels");
const recorder = MediaRecorderStub.instances[0];
assert.equal(recorder.options?.mimeType, 'video/webm;codecs=vp9',
  'The first supported mime candidate is chosen');
assert.equal(recorder.state, 'recording', 'The recorder is running');
assert.ok(recorder.timesliceMs > 0, 'Chunks are gathered periodically');
assert.equal(run('recording'), true, 'The recorder reports recording');
assert.equal(run('start()'), true, 'Starting twice keeps the running take');
assert.equal(MediaRecorderStub.instances.length, 1,
  'Starting twice never builds a second recorder');

// One composited frame: bars and mirrored video in the contain rect.
run('capture()');
const drawWidth = 500 * (640 / 480);
const left = (1000 - drawWidth) / 2;
const kinds = calls.map(call => call[0]);
assert.deepEqual(kinds,
  ['fillRect', 'save', 'translate', 'scale', 'drawImage', 'restore'],
  'The composite layers in order: bars and mirrored video only');
const translate = calls[2];
const scale = calls[3];
assert.ok(Math.abs(translate[1] - (left + drawWidth)) < 1e-6 &&
  Math.abs(translate[2]) < 1e-6 && scale[1] === -1 && scale[2] === 1,
  'The video rect is MIRRORED like the CSS preview');
const videoDraw = calls[4];
assert.ok(videoDraw[1] === 'video' && Math.abs(videoDraw[4] - drawWidth) < 1e-6 &&
  Math.abs(videoDraw[5] - 500) < 1e-6,
  'The video fills its object-fit: contain rect');
assert.ok(!calls.some(call => call[1] === 'overlay' ||
  call[1] === 'render'),
  'Neither the pose overlay nor tracking render canvas is recorded');
assert.ok(!calls.some(call => call[1] === 'valve'),
  'A hidden valve inset stays out of the recording');

// With the inset LIVE, the capture region rides along in the clip at its
// on-screen corner: 160 CSS px square, 12 CSS px off the bottom-right,
// scaled by the recording's pixel ratio (2) — a 320 square at (656, 156)
// — with its on-screen border.
valveClasses.add('live');
calls.length = 0;
run('capture()');
const valveDraw = calls.find(call => call[1] === 'valve');
const borderDraw = calls.find(call => call[0] === 'strokeRect');
assert.ok(valveDraw && valveDraw[2] === 1000 - 24 - 320 &&
  valveDraw[3] === 500 - 24 - 320 &&
  valveDraw[4] === 320 && valveDraw[5] === 320,
  'A live valve inset is recorded at its on-screen corner, ratio-scaled');
assert.ok(calls.indexOf(valveDraw) > calls.findIndex(
  call => call[1] === 'video'),
  'The capture region draws over the clean camera view');
assert.ok(borderDraw && borderDraw[1] === valveDraw[2] &&
  borderDraw[2] === valveDraw[3] && borderDraw[3] === 320 &&
  borderDraw[4] === 320,
  'The recorded inset keeps its on-screen border');
valveClasses.delete('live');

// Chunks accumulate (empty ones dropped); stopping downloads the take and
// releases the stream.
recorder.emit('dataavailable', { data: new Blob([], { type: 'video/webm' }) });
recorder.emit('dataavailable',
  { data: new Blob(['abc'], { type: 'video/webm' }) });
recorder.emit('dataavailable',
  { data: new Blob(['def'], { type: 'video/webm' }) });
run('stop()');
assert.equal(run('recording'), false, 'Stopping ends the take');
assert.equal(anchors.length, 1, 'Stopping downloads exactly one clip');
assert.ok(/^body-tracking-.+\.webm$/.test(anchors[0].download),
  'The clip downloads as a timestamped webm');
assert.equal(anchors[0].href, 'blob:local', 'The clip is a LOCAL object URL');
assert.equal(createdUrls[0].size, 6,
  'The clip holds the real chunks; empty ones are dropped');
assert.ok(tracks[0].stopped, 'Stopping releases the capture stream');
calls.length = 0;
run('capture()');
assert.equal(calls.length, 0, 'After the stop, capture is idle again');

// RECORD WITH SOUND: a microphone stream's first audio track is CLONED
// into the take — an audio-bearing mime is chosen so the sound is
// encoded, stopping the take stops the clone, and the shared mic track
// is never touched (it keeps feeding pitch detection).
tracks.length = 0;
tracks.push({ stopped: false, stop() { this.stopped = true; } });
const micClone = { stopped: false, stop() { this.stopped = true; } };
const micTrack = {
  stopped: false,
  stop() { this.stopped = true; },
  clone: () => micClone,
};
context.micStream = { getAudioTracks: () => [micTrack] };
assert.equal(vm.runInContext('recorder.start(micStream)', context), true,
  'A take starts with a microphone stream aboard');
const audioRecorder =
  MediaRecorderStub.instances[MediaRecorderStub.instances.length - 1];
assert.equal(audioRecorder.options?.mimeType, 'video/webm;codecs=vp9,opus',
  'With sound aboard an audio-bearing mime candidate is chosen');
assert.ok(tracks.includes(micClone) && !tracks.includes(micTrack),
  'The mic track is CLONED into the take, never moved');
run('stop()');
assert.ok(micClone.stopped, 'Stopping the take stops the cloned track');
assert.ok(!micTrack.stopped, 'The shared microphone track keeps running');

// A browser whose recorder refuses the stream fails cleanly.
MediaRecorderStub.throwOnConstruct = true;
assert.equal(run('start()'), false,
  'An unsupported recorder fails start() instead of throwing');
assert.equal(run('recording'), false, 'A failed start records nothing');

console.log('Video recorder checks passed: idle when not recording, the take sized to ' +
  'the render canvas with the first supported mime type, each frame composited as ' +
  'letterbox bars and the mirrored camera only — no pose overlay or tracking ' +
  'render canvas — plus the live valve-crop inset (the capture region) at its ' +
  'on-screen corner — ratio-scaled, bordered, and left out while ' +
  'hidden — chunks gathered (empty ones dropped) and ' +
  'downloaded as a local timestamped clip on stop with the stream released, an ' +
  'unsupported browser failing start cleanly, and SOUND recorded when a mic ' +
  'stream rides along: the track cloned into the take under an audio-bearing ' +
  'mime, the clone stopped with the take, the shared mic never touched.');
