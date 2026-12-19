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
const { ValveReader } = module;

const nullDoc = { createElement: () => ({ getContext: () => null }) };
const reader = new ValveReader(nullDoc);
assert.deepEqual(
  reader.read(new Float32Array(128 * 128).fill(200), 128, 80)
    .map(value => value.distanceFromClosed),
  [null, null, null],
  'The pose-located reader window has no synthetic valve estimates');

console.log('Valve-reader checks passed: pipe and tube detection are disabled');
