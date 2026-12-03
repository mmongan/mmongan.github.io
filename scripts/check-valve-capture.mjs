// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the valve capture store: CRC-32 against the known
// test vector, provisional-label CSV rows, a well-formed STORE-method ZIP
// (local headers, central directory, end record, correct CRCs and offsets,
// the labels CSV packed alongside the crops), the capture cap, and clear().
// Pure synthetic bytes — no DOM, no video, no canvas.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const context = vm.createContext({});
for (const module of [
  '../src/tracking/valveButtonTracker.ts', // valveBlockRect for the wrapper
  '../src/ui/valveCapture.ts',
]) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}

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

console.log('Valve capture checks passed: CRC-32 verified against the standard vector, ' +
  'one CSV row per whole-block image (block provisional label and geometry, no ' +
  'per-valve columns), a well-formed STORE ZIP (headers, central directory, end ' +
  'record, exact bytes and CRCs, labels.csv alongside the crops), the capture cap, ' +
  'and clear().');
