// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the trumpet tracker: the horn is ANCHORED AT THE
// MOUTH and aimed at the LIFTED GRIP — the left PALM, the tube lifted a
// grip lift above it so the hand never covers the valve buttons — a fixed
// 24 inches long, scaled by the face's ear-to-ear ruler (recent maximum;
// nominal before any face) with a STABLE settled size; the aim rotates
// onto the DETECTED HORN LINE (bounded) while the probe keeps the PURE
// geometric aim; aiming at the camera FLATTENS the depth tilt at the
// nearest plane; an unheld horn (no mouth, no grip, a lowered hand, a grip
// on the mouth) places no sample regions; and ONLY THE BELL IS DRAWN —
// one gold line system (rim ring in the horn's axis-perpendicular plane
// plus flare spokes), at the MEASURED bell when the fit carries one and at
// the fixed length with the nominal radius otherwise, shown only while the
// horn is held AND the line confirms it, hidden on reset. NullEngine and
// synthetic anchors — no webcam, no models.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';

const VIEW_HEIGHT = 7;
const NEAREST_Z = -VIEW_HEIGHT / 2;

const engine = new NullEngine();
const scene = new Scene(engine);

const context = vm.createContext({
  Color3,
  CreateLineSystem,
  Vector3,
  scene,
  VIEW_HEIGHT,
  NEAREST_Z,
  FACE_RIGHT_EAR: 4,
  FACE_LEFT_EAR: 5,
  landmarkToWorld: (point, aspect, out) =>
    out.set(point.x * VIEW_HEIGHT * aspect, point.y * VIEW_HEIGHT,
      Math.max(point.z * VIEW_HEIGHT * aspect, NEAREST_Z)),
});
const source = readFileSync(
  new URL('../src/body/trumpetVisualization.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
vm.runInContext('globalThis.trumpet = new TrumpetVisualization(scene)', context);

// BELL-ONLY DRAWING: one gold line system exists — nothing else is drawn —
// and it starts hidden.
const bellMesh = scene.meshes.find(mesh => mesh.name === 'trumpet-bell');
assert.ok(bellMesh, 'The tracked trumpet owns one bell line system');
assert.equal(scene.meshes.length, 1,
  'The bell is the ONLY drawn part of the trumpet: no tube, caps, or trails');
assert.ok(!bellMesh.isEnabled(), 'The bell starts hidden');
const bellVertices = () => {
  const positions = bellMesh.getVerticesData(VertexBuffer.PositionKind) ?? [];
  const points = [];
  for (let index = 0; index + 2 < positions.length; index += 3) {
    points.push([positions[index], positions[index + 1], positions[index + 2]]);
  }
  return points;
};
const hasBellVertexAt = (x, y, z, tolerance = 1e-6) =>
  bellVertices().some(point => Math.abs(point[0] - x) < tolerance &&
    Math.abs(point[1] - y) < tolerance && Math.abs(point[2] - z) < tolerance);

const EAR_SPANS = vm.runInContext('TRUMPET_LENGTH_EAR_SPANS', context);
const GRIP_LIFT = vm.runInContext('GRIP_LIFT_EAR_SPANS', context);
const VALVE_FRACTIONS = vm.runInContext('VALVE_FRACTIONS', context);
const BLOCK_PAD = vm.runInContext('VALVE_BLOCK_PAD_SPANS', context);
const VALVE_HEIGHT = vm.runInContext('VALVE_HEIGHT_EAR_SPANS', context);
const VALVE_UP = vm.runInContext('VALVE_UP', context);
const MAX_LINE_TILT = vm.runInContext('MAX_LINE_TILT_RADIANS', context);
const BELL_RADIUS = vm.runInContext('BELL_RADIUS_EAR_SPANS', context);
const BELL_FLARE = vm.runInContext('BELL_FLARE_SPANS', context);

const update = (
  mouth, grip, face = null, aspect = 1,
  line = { seen: true, angleOffset: 0, lengthSpans: 4 },
) => {
  context.mouthValue = mouth;
  context.gripValue = grip;
  context.faceValue = face;
  context.lineValue = line;
  vm.runInContext(
    `trumpet.update(mouthValue, gripValue, faceValue, ${aspect}, lineValue)`,
    context);
};
const fresh = () => vm.runInContext('trumpet.reset()', context);
const region = () => vm.runInContext('trumpet.valveBlockRegion()', context);
const probe = () => vm.runInContext('trumpet.hornLineProbe()', context);
const faceWithEars = (rightEar, leftEar) => ({
  keypoints: [null, null, null, null, rightEar, leftEar],
  mouth: { x: 0, y: 0, z: 0 },
  timestampMs: 0,
});

const MOUTH = { x: -0.4, y: 0.1, z: 0 };       // world (-2.8, 0.7)
const GRIP = { x: 0.2, y: 0.1, z: 0 };         // palm world (1.4, 0.7)
const ears = faceWithEars({ x: -0.35, y: 0.3, z: 0 }, { x: -0.15, y: 0.3, z: 0 });
// Ear span: worlds (-2.45, 2.1) to (-1.05, 2.1) = 1.4 across.
const MOUTH_WORLD = { x: -2.8, y: 0.7 };

// A HELD horn: the grip is the LEFT PALM alone, the raw mouth→palm axis is
// horizontal, so the lift is straight up — the tube aims GRIP_LIFT ear
// spans above the palm — and the horn runs the fixed length from the lips.
update(MOUTH, GRIP, ears);
const length = 1.4 * EAR_SPANS;
const lifted = { x: 1.4, y: 0.7 + 1.4 * GRIP_LIFT };
const axisLen = Math.hypot(lifted.x - MOUTH_WORLD.x, lifted.y - MOUTH_WORLD.y);
const dir = {
  x: (lifted.x - MOUTH_WORLD.x) / axisLen,
  y: (lifted.y - MOUTH_WORLD.y) / axisLen,
};
const perp = { x: -dir.y, y: dir.x };

// The valve BLOCK region for the pixel press tracker: ONE region over all
// the valves (never single ones), in scene convention, centred on the caps
// row at mid-block, with the press direction pointing from cap to tube
// (here: caps up, press down), the ear-span ruler as a height fraction, and
// the block's reach along the horn covering the outer valves plus padding.
let block = region();
assert.ok(block, 'A held horn offers the valve block region');
assert.ok(Math.abs(block.press.x - dir.y) < 1e-6 &&
  Math.abs(block.press.y - -dir.x) < 1e-6,
  'Pressing travels from cap toward tube (down across the horn)');
assert.ok(Math.abs(block.span - 1.4 / VIEW_HEIGHT) < 1e-2,
  'The region carries the ear-span ruler as a height fraction');
assert.ok(Math.abs(block.alongSpans -
  (EAR_SPANS * (VALVE_FRACTIONS[2] - VALVE_FRACTIONS[0]) + 2 * BLOCK_PAD)) < 1e-6,
  'The block reaches from the first valve to the last, padded, in ear spans');
const capAcross = 1.4 * VALVE_HEIGHT * VALVE_UP;
const blockAlong = length * (VALVE_FRACTIONS[0] + VALVE_FRACTIONS[2]) / 2;
assert.ok(
  Math.abs(block.center.x -
    (MOUTH_WORLD.x + dir.x * blockAlong + perp.x * capAcross) / VIEW_HEIGHT) < 1e-6 &&
  Math.abs(block.center.y -
    (MOUTH_WORLD.y + dir.y * blockAlong + perp.y * capAcross) / VIEW_HEIGHT) < 1e-6,
  'The block centre sits on the caps row at mid-block along the horn, from the mouth');

// The HORN LINE probe: the mouth, the LIFTED GRIP (the horn is connected
// to the left hand), the PURE geometric screen aim, the ruler, and the
// fixed horn length to search.
let searched = probe();
assert.ok(searched, 'A held horn offers the horn line probe');
assert.ok(Math.abs(searched.aim.x - dir.x) < 1e-6 &&
  Math.abs(searched.aim.y - dir.y) < 1e-6,
  'The probe carries the geometric screen aim (angle-true at aspect 1)');
assert.ok(Math.abs(searched.mouth.x - MOUTH.x) < 1e-9 &&
  Math.abs(searched.mouth.y - MOUTH.y) < 1e-9,
  'The probe anchors on the tracked mouth');
assert.ok(Math.abs(searched.span - 1.4 / VIEW_HEIGHT) < 1e-2,
  'The probe carries the ear-span ruler as a height fraction');
assert.equal(searched.lengthSpans, EAR_SPANS,
  'The probe searches the full horn length');
assert.ok(Math.abs(searched.grip.x - lifted.x / VIEW_HEIGHT) < 1e-6 &&
  Math.abs(searched.grip.y - lifted.y / VIEW_HEIGHT) < 1e-6,
  'The probe carries the lifted grip: the horn connects to the left hand');

// THE DRAWN BELL, nominal: the line is seen but carries no measured bell,
// so the rim ring sits at the fixed length along the aim with the nominal
// radius — in the plane PERPENDICULAR to the horn's axis (the θ=0 rim
// point lies across the horn in the view plane; the θ=90° point lies in
// DEPTH, so a sideways horn shows its rim edge-on) — with the flare's
// throat on the axis a flare length back toward the mouth.
assert.ok(bellMesh.isEnabled(), 'A held, line-confirmed horn shows its bell');
{
  const rimRadius = BELL_RADIUS * 1.4;
  const rimCenter = {
    x: MOUTH_WORLD.x + dir.x * length,
    y: MOUTH_WORLD.y + dir.y * length,
  };
  assert.ok(hasBellVertexAt(rimCenter.x + perp.x * rimRadius,
    rimCenter.y + perp.y * rimRadius, 0),
    'The rim ring crosses the horn at the fixed length, nominal radius');
  assert.ok(hasBellVertexAt(rimCenter.x, rimCenter.y, rimRadius),
    "The ring lives in the axis-perpendicular plane: its θ=90° point is pure depth");
  assert.ok(hasBellVertexAt(rimCenter.x - dir.x * BELL_FLARE * 1.4,
    rimCenter.y - dir.y * BELL_FLARE * 1.4, 0),
    "The flare's throat sits on the axis a flare length before the rim");
}

// The size is STABLE: a turned head (smaller apparent span) and a jumping
// grip change the tracked size not at all beyond the slow settle — the
// block's distance from the mouth holds.
const heldDistance = Math.hypot(blockAlong, capAcross);
update(MOUTH, { x: -0.1, y: 0.1, z: 0 },
  faceWithEars({ x: -0.3, y: 0.3, z: 0 }, { x: -0.2, y: 0.3, z: 0 }));
block = region();
const movedDistance = Math.hypot(
  block.center.x * VIEW_HEIGHT - MOUTH_WORLD.x,
  block.center.y * VIEW_HEIGHT - MOUTH_WORLD.y);
assert.ok(Math.abs(movedDistance - heldDistance) < 0.02,
  "A turned head and a jumping grip cannot snap the tracked trumpet's size");

// A seen line fit ROTATES the aim onto the detected horn (the block region
// rides the corrected aim, so press detection samples the real caps row) —
// while the probe keeps the PURE geometric aim, so the search never chases
// its own correction. A wild angle rotates no farther than the bound.
fresh();
update(MOUTH, GRIP, ears);
const rotatedBy = angle => ({
  x: dir.x * Math.cos(angle) - dir.y * Math.sin(angle),
  y: dir.x * Math.sin(angle) + dir.y * Math.cos(angle),
});
const blockAt = aim => ({
  x: (MOUTH_WORLD.x + aim.x * blockAlong - aim.y * capAcross) / VIEW_HEIGHT,
  y: (MOUTH_WORLD.y + aim.y * blockAlong + aim.x * capAcross) / VIEW_HEIGHT,
});
update(MOUTH, GRIP, ears, 1, { seen: true, angleOffset: 0.2, lengthSpans: 4 });
block = region();
let expected = blockAt(rotatedBy(0.2));
assert.ok(Math.abs(block.center.x - expected.x) < 1e-6 &&
  Math.abs(block.center.y - expected.y) < 1e-6,
  'A seen line fit rotates the block region onto the detected horn, pivoting at the lips');
searched = probe();
assert.ok(Math.abs(searched.aim.x - dir.x) < 1e-6 &&
  Math.abs(searched.aim.y - dir.y) < 1e-6,
  'The probe keeps the pure geometric aim: the search never chases its own correction');
update(MOUTH, GRIP, ears, 1, { seen: true, angleOffset: 3, lengthSpans: 4 });
block = region();
expected = blockAt(rotatedBy(MAX_LINE_TILT));
assert.ok(Math.abs(block.center.x - expected.x) < 1e-6 &&
  Math.abs(block.center.y - expected.y) < 1e-6,
  'A wild line angle rotates the aim no farther than the bound');

// THE MEASURED BELL: a fit carrying the detected bell places the drawn rim
// at the fit's center — its distance ALONG and its offset ACROSS the line —
// with half the measured width as the radius; and the drawing rides the
// line-corrected aim like every sample region.
fresh();
update(MOUTH, GRIP, ears, 1, {
  seen: true, angleOffset: 0, lengthSpans: 4,
  bellSeen: true, bellAlongSpans: 4, bellOffsetSpans: 0.2, bellWidthSpans: 0.8,
});
{
  const along = 4 * 1.4;
  const across = 0.2 * 1.4;
  const rimRadius = (0.8 / 2) * 1.4;
  const center = {
    x: MOUTH_WORLD.x + dir.x * along + perp.x * across,
    y: MOUTH_WORLD.y + dir.y * along + perp.y * across,
  };
  assert.ok(bellMesh.isEnabled(), 'A measured bell shows');
  assert.ok(hasBellVertexAt(center.x + perp.x * rimRadius,
    center.y + perp.y * rimRadius, 0),
    'The drawn rim sits at the MEASURED bell: its distance along, its ' +
    'offset across, half its measured width');
  update(MOUTH, GRIP, ears, 1, {
    seen: true, angleOffset: 0.2, lengthSpans: 4,
    bellSeen: true, bellAlongSpans: 4, bellOffsetSpans: 0.2, bellWidthSpans: 0.8,
  });
  const aim = rotatedBy(0.2);
  const aimPerp = { x: -aim.y, y: aim.x };
  const turned = {
    x: MOUTH_WORLD.x + aim.x * along + aimPerp.x * across,
    y: MOUTH_WORLD.y + aim.y * along + aimPerp.y * across,
  };
  assert.ok(hasBellVertexAt(turned.x + aimPerp.x * rimRadius,
    turned.y + aimPerp.y * rimRadius, 0),
    'The drawn bell rides the line-corrected aim, pivoting at the lips');
}

// A DEPTH-TILTED horn registers the measured bell ON THE IMAGE: the fit's
// along distance is an image measurement (the detector's stations march
// across the screen), so the drawn center's SCREEN distance from the mouth
// is exactly bellAlongSpans ear spans — the 3D advance divides by the aim's
// planar fraction — while the center stays on the 3D axis in depth.
fresh();
update(MOUTH, { x: 0.1, y: 0.1, z: -0.15 }, ears, 1, {
  seen: true, angleOffset: 0, lengthSpans: 4,
  bellSeen: true, bellAlongSpans: 4, bellOffsetSpans: 0.2, bellWidthSpans: 0.8,
});
{
  const palm = { x: 0.7, y: 0.7, z: -1.05 };
  const liftedTilt = { x: palm.x, y: palm.y + 1.4 * GRIP_LIFT, z: palm.z };
  const axis = {
    x: liftedTilt.x - MOUTH_WORLD.x,
    y: liftedTilt.y - MOUTH_WORLD.y,
    z: liftedTilt.z,
  };
  const axisLength = Math.hypot(axis.x, axis.y, axis.z);
  const tilt = {
    x: axis.x / axisLength, y: axis.y / axisLength, z: axis.z / axisLength,
  };
  const tiltPlanar = Math.hypot(tilt.x, tilt.y);
  assert.ok(tilt.z < -0.2 && tiltPlanar < 0.98,
    'The test grip genuinely tilts the horn into depth');
  const screenDir = { x: tilt.x / tiltPlanar, y: tilt.y / tiltPlanar };
  const screenPerp = { x: -screenDir.y, y: screenDir.x };
  const alongScreen = 4 * 1.4;
  const acrossTotal = 0.2 * 1.4 + (0.8 / 2) * 1.4;
  assert.ok(hasBellVertexAt(
    MOUTH_WORLD.x + screenDir.x * alongScreen + screenPerp.x * acrossTotal,
    MOUTH_WORLD.y + screenDir.y * alongScreen + screenPerp.y * acrossTotal,
    tilt.z * (alongScreen / tiltPlanar)),
    "A depth-tilted horn's measured bell lands ON the image measurement: " +
    "the screen distance from the mouth is the fit's along spans exactly");
}

// The bell is drawn ONLY while the line confirms the held horn.
update(MOUTH, GRIP, ears, 1, { seen: false, angleOffset: 0, lengthSpans: 0 });
assert.ok(!bellMesh.isEnabled(),
  'A held horn whose line is not seen draws no bell');

// Aiming at the camera FLATTENS the depth tilt instead of shortening: the
// far end sits exactly at the nearest plane and the planar aim rescales,
// so the block's planar placement lengthens — never collapses.
fresh();
update(MOUTH, GRIP, ears); // settle the ruler (1.4) and length (6.16)
update(MOUTH, { x: -0.2, y: 0.1, z: -0.5 }, ears);
block = region();
{
  const palmWorld = { x: -1.4, y: 0.7, z: -3.5 }; // z clamped at NEAREST_Z
  const lift = 1.4 * GRIP_LIFT;
  const deepLifted = { x: palmWorld.x, y: palmWorld.y + lift, z: palmWorld.z };
  const axis = {
    x: deepLifted.x - MOUTH_WORLD.x,
    y: deepLifted.y - MOUTH_WORLD.y,
    z: deepLifted.z,
  };
  const axisLength = Math.hypot(axis.x, axis.y, axis.z);
  let aim = {
    x: axis.x / axisLength, y: axis.y / axisLength, z: axis.z / axisLength,
  };
  const limitZ = NEAREST_Z / length; // mouth world z is 0 here
  assert.ok(aim.z < limitZ, 'The test grip aims deep enough to need flattening');
  const planar = Math.hypot(aim.x, aim.y);
  const scale = Math.sqrt(1 - limitZ * limitZ) / planar;
  aim = { x: aim.x * scale, y: aim.y * scale, z: limitZ };
  const flatPerp = {
    x: -aim.y / Math.hypot(aim.x, aim.y),
    y: aim.x / Math.hypot(aim.x, aim.y),
  };
  assert.ok(
    Math.abs(block.center.x - (MOUTH_WORLD.x + aim.x * blockAlong +
      flatPerp.x * capAcross) / VIEW_HEIGHT) < 1e-6 &&
    Math.abs(block.center.y - (MOUTH_WORLD.y + aim.y * blockAlong +
      flatPerp.y * capAcross) / VIEW_HEIGHT) < 1e-6,
    'A camera-aimed horn flattens its depth tilt at the nearest plane, planar aim preserved');
  assert.ok(Math.abs(aim.z * length - NEAREST_Z) < 1e-9,
    'The flattened far end sits exactly at the depth clearance');
}

// The ruler falls back to a nominal span before any face is seen.
fresh();
update(MOUTH, { x: 0.05, y: 0.1, z: 0 }, null);
searched = probe();
assert.ok(searched && Math.abs(searched.span - 0.15) < 1e-9,
  'Before any face the ruler falls back to the nominal span fraction');

// NOT HELD places nothing: no mouth, no grip, a lowered (out-of-reach)
// hand, or a grip on the mouth (degenerate axis) — and an UNDETECTED line
// still leaves the regions placed, so detection can reacquire.
fresh();
update(null, GRIP);
assert.ok(region() === null && probe() === null,
  'No mouth: no valve block region and no probe');
update(MOUTH, null, ears);
assert.ok(region() === null && probe() === null,
  'An unheld horn has no sample regions: nobody is playing it');
assert.ok(!bellMesh.isEnabled(), 'An unheld horn draws no bell either');
update(MOUTH, { x: 0.3, y: -0.4, z: 0 }, ears);
assert.ok(region() === null && probe() === null,
  'A lowered hand is not a hold: no regions');
update(MOUTH, { ...MOUTH }, ears);
assert.ok(region() === null && probe() === null,
  'A grip on the mouth is a degenerate axis: no regions');
fresh();
update(MOUTH, GRIP, ears, 1, null);
assert.ok(region() !== null && probe() !== null,
  'An undetected line still places the region and probe, so detection can reacquire');
assert.ok(!bellMesh.isEnabled(),
  'An undetected line draws no bell while detection searches');

// reset() forgets everything.
update(MOUTH, GRIP, ears);
assert.ok(bellMesh.isEnabled(), 'The bell shows again before the reset');
fresh();
assert.ok(region() === null && probe() === null,
  'reset() clears the sample regions');
assert.ok(!bellMesh.isEnabled(), 'reset() hides the drawn bell');

console.log('Trumpet checks passed: the horn anchored at the mouth and aimed at the ' +
  'LIFTED LEFT PALM, the valve block region on the caps row at mid-block (cap-to-tube ' +
  'press, ear-span ruler, padded reach), the probe carrying the pure geometric aim, ' +
  'lifted grip, and fixed length, a stable settled size through head turns and grip ' +
  'jumps, the aim rotated onto the detected horn line (bounded) while the probe stays ' +
  'pure, depth tilt flattened at the nearest plane, the nominal ruler before any face, ' +
  'ONLY THE BELL drawn (one gold rim ring in the axis-perpendicular plane plus flare ' +
  'spokes — at the MEASURED bell riding the corrected aim, registered on the image ' +
  'under depth tilt, at the fixed length with the nominal radius otherwise, shown ' +
  'only while held AND line-confirmed), no ' +
  'regions and no bell while unheld (missing anchors, lowered hand, degenerate axis), ' +
  'regions kept but no bell while the line is merely undetected, and reset() ' +
  'forgetting all of it and hiding the bell.');
