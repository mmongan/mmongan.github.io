// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the playing line: mouth → right palm → bell rim draws
// only when all three are detected at the same position — the palm on the
// detected pipe line within the mouth-to-rim span — and hides when the palm
// strays off the line, sits past the span, or any piece is missing.
// NullEngine and synthetic estimates — no webcam, no models.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const engine = new NullEngine();
const scene = new Scene(engine);
const VIEW_HEIGHT = 7;

const context = vm.createContext({
  Color3, Vector3, CreateLineSystem, scene,
  VIEW_HEIGHT,
  landmarkToWorld: (point, aspect, out) =>
    out.set(point.x * VIEW_HEIGHT * aspect, point.y * VIEW_HEIGHT, point.z * VIEW_HEIGHT * aspect),
});
const source = readFileSync(
  new URL('../src/body/hornAlignmentLine.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
vm.runInContext('globalThis.alignment = new HornAlignmentLine(scene)', context);

const line = scene.meshes.find(mesh => mesh.name === 'hornAlignmentLine');
assert.ok(line, 'The alignment line exists');
assert.ok(!line.isEnabled(), 'It starts hidden');

const mouth = { x: -0.4, y: 0.1, z: 0 }; // world (-2.8, 0.7)
const horn = {
  bellCenter: { x: 0.4, y: 0.1, z: 0 },
  axis: { x: 1, y: 0 },
  bellRadius: 0.12,
  mouthToRim: 0.9, // bell rim at world (3.5, 0.7)
  mouth,
  metal: 'brass',
  facing: 'right',
  held: true,
  anchor: 'mouth',
  timestampMs: 0,
};
const update = (hornValue, mouthValue, palmValue) => {
  context.horn = hornValue;
  context.mouthPoint = mouthValue;
  context.palm = palmValue;
  vm.runInContext('alignment.update(horn, mouthPoint, palm, 1)', context);
};

// Palm on the pipe between mouth and bell: the line draws through it.
update(horn, mouth, { x: 0, y: 0.1, z: 0 }); // world (0, 0.7)
assert.ok(line.isEnabled(), 'Mouth, right palm, and bell aligned: the line draws');
const point = expression => vm.runInContext(expression, context);
assert.ok(Math.abs(point('alignment.points[0][0].x') - -2.8) < 1e-9 &&
  Math.abs(point('alignment.points[0][0].y') - 0.7) < 1e-9,
  'The line starts at the detected mouth');
assert.ok(Math.abs(point('alignment.points[0][1].x') - 0) < 1e-9 &&
  Math.abs(point('alignment.points[1][0].x') - 0) < 1e-9,
  'The line bends exactly at the right palm');
assert.ok(Math.abs(point('alignment.points[1][1].x') - 3.5) < 1e-9 &&
  Math.abs(point('alignment.points[1][1].y') - 0.7) < 1e-9,
  'The line ends at the bell rim');

// A palm off the pipe line is not "at the same position": no line.
update(horn, mouth, { x: 0, y: 0.2, z: 0 }); // 0.7 scene units off the line
assert.ok(!line.isEnabled(), 'A palm off the pipe line hides the guide');

// A palm beyond the bell, or behind the mouth, is off the horn: no line.
update(horn, mouth, { x: 0.6, y: 0.1, z: 0 }); // world x 4.2, past the rim
assert.ok(!line.isEnabled(), 'A palm past the bell rim hides the guide');
update(horn, mouth, { x: -0.5, y: 0.1, z: 0 }); // behind the mouth
assert.ok(!line.isEnabled(), 'A palm behind the mouth hides the guide');

// Missing pieces hide it; the estimate's own mouth stands in for the face.
update(horn, mouth, null);
assert.ok(!line.isEnabled(), 'No tracked right palm, no line');
update(null, mouth, { x: 0, y: 0.1, z: 0 });
assert.ok(!line.isEnabled(), 'No detected horn, no line');
update(horn, null, { x: 0, y: 0.1, z: 0 });
assert.ok(line.isEnabled(), "The estimate's sampled mouth stands in when the face drops");

// A palm-anchored horn starts the line at its detected mouthpiece end, even
// when live lips are elsewhere.
update({ ...horn, anchor: 'palm' }, { x: 0.2, y: -0.3, z: 0 }, { x: 0, y: 0.1, z: 0 });
assert.ok(line.isEnabled() &&
  Math.abs(point('alignment.points[0][0].x') - -2.8) < 1e-9,
  "A palm-anchored horn's line starts at the detected mouthpiece end");

scene.dispose();
engine.dispose();
console.log('Horn alignment line checks passed: mouth → right palm → bell rim drawn only ' +
  'when the palm lies on the detected pipe within the span, exact endpoints, and hidden ' +
  'for off-line, out-of-span, or missing pieces.');
