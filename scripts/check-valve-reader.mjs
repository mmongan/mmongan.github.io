// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(readFileSync(
  new URL('../src/tracking/valveReader.ts', import.meta.url), 'utf8'),
{ mode: 'transform' });
const module = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const { findBellTubeReference, ValveReader } = module;

const image = new Float32Array(128 * 128).fill(200);
for (let y = 48; y <= 52; y += 1) {
  for (let x = 16; x <= 112; x += 1) {
    image[y * 128 + x] = y === 50 ? 40 : 200;
  }
}

for (let y = 70; y <= 72; y += 1) {
  for (let x = 58; x <= 70; x += 1) {
    image[y * 128 + x] = 100;
  }
}

const bell = findBellTubeReference(
  image, 128, 64, 64, 64);
assert.ok(bell, 'A bell line is found above the left palm');
assert.ok(Math.abs(bell.startY - bell.endY) <= 2,
  'The strongest coherent run determines the bell direction');
assert.ok(Math.abs(bell.endX - bell.startX) >= 50,
  'A longer bell edge receives more vote weight');

const nullDoc = { createElement: () => ({ getContext: () => null }) };
const reader = new ValveReader(nullDoc);
reader.reset();
assert.deepEqual(
  reader.read(
    new Float32Array(128 * 128).fill(200),
    128,
    80,
    undefined,
    { x: 64, y: 64 },
  ).map(value => value.distanceFromClosed),
  [null, null, null],
  'A bare window reads no valve stems');

console.log(
  'Valve-reader checks passed: the left-palm bell line is the primary ' +
  'reference, longer edge runs receive more directional vote weight, ' +
  'and bare windows read null.');
