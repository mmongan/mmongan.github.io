// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the trumpet drawing: a stylized gold line trumpet
// ANCHORED AT THE GRIP — the (left) hand wraps the valve casing from
// BELOW, the tube lifted a grip lift above the palm so the hand never
// covers the valve buttons — aimed along the mouth→lifted-grip ray with
// the mouthpiece end at the lips, the aim FOLLOWING THE PLANE OF THE PALM
// (projected onto the wrist/index/pinky plane; degenerate planes keep the
// raw aim), a fixed 24 inches long, scaled by the
// face's ear-to-ear ruler (recent maximum; nominal before any face) — with
// a STABLE settled shape, and hidden without anchors or on a degenerate
// axis. NullEngine and synthetic anchors — no webcam, no models.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';

const engine = new NullEngine();
const scene = new Scene(engine);
const VIEW_HEIGHT = 7;

const context = vm.createContext({
  Color3, Color4, Vector3, CreateLineSystem, scene,
  VIEW_HEIGHT,
  NEAREST_Z: -VIEW_HEIGHT / 2,
  FACE_RIGHT_EAR: 4,
  FACE_LEFT_EAR: 5,
  landmarkToWorld: (point, aspect, out) =>
    out.set(point.x * VIEW_HEIGHT * aspect, point.y * VIEW_HEIGHT,
      Math.max(point.z * VIEW_HEIGHT * aspect, -VIEW_HEIGHT / 2)),
});
const source = readFileSync(
  new URL('../src/body/trumpetVisualization.ts', import.meta.url), 'utf8');
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
  .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
vm.runInContext('globalThis.trumpet = new TrumpetVisualization(scene)', context);

const EAR_SPANS = vm.runInContext('TRUMPET_LENGTH_EAR_SPANS', context);
const BELL_SPANS = vm.runInContext('BELL_RADIUS_EAR_SPANS', context);
const RIM_SEGMENTS = vm.runInContext('RIM_SEGMENTS', context);

const lines = scene.meshes.find(mesh => mesh.name === 'trumpetLines');
assert.ok(lines, 'The trumpet line system exists');
assert.ok(!lines.isEnabled(), 'It starts hidden');

const update = (
  mouth, grip, face = null, valves = [false, false, false], aspect = 1,
  fit = null, line = null,
) => {
  context.mouthValue = mouth;
  context.gripValue = grip;
  context.faceValue = face;
  context.valvesValue = valves;
  context.fitValue = fit;
  context.lineValue = line;
  vm.runInContext(
    'trumpet.update(mouthValue, gripValue, faceValue, valvesValue, ' +
    `${aspect}, fitValue, lineValue)`,
    context);
};
const fresh = () => vm.runInContext('trumpet.reset()', context);
const faceWithEars = (rightEar, leftEar) => ({
  keypoints: [null, null, null, null, rightEar, leftEar],
  mouth: { x: 0, y: 0, z: 0 },
  timestampMs: 0,
});
// The rim ring is the LAST polyline: its vertices are the last
// (RIM_SEGMENTS + 1) points, the final one closing the ring on the first.
// The average of the DISTINCT points is the bell's centre.
const rimCentre = () => {
  const positions = lines.getVerticesData(VertexBuffer.PositionKind);
  const start = positions.length - (RIM_SEGMENTS + 1) * 3;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let point = 0; point < RIM_SEGMENTS; point++) {
    x += positions[start + point * 3];
    y += positions[start + point * 3 + 1];
    z += positions[start + point * 3 + 2];
  }
  return { x: x / RIM_SEGMENTS, y: y / RIM_SEGMENTS, z: z / RIM_SEGMENTS };
};

const MOUTH = { x: -0.4, y: 0.1, z: 0 }; // world (-2.8, 0.7)
// A grip whose palm plane IS the view plane (normal along z): the aim
// projects onto it unchanged, so the in-plane expectations hold exactly.
const flatGrip = palm => ({
  palm,
  wrist: { x: palm.x, y: palm.y - 0.05, z: palm.z },
  index: { x: palm.x + 0.05, y: palm.y + 0.02, z: palm.z },
  pinky: { x: palm.x - 0.05, y: palm.y + 0.02, z: palm.z },
});
const GRIP = flatGrip({ x: 0.2, y: 0.1, z: 0 }); // palm world (1.4, 0.7)
const ears = faceWithEars({ x: -0.35, y: 0.3, z: 0 }, { x: -0.15, y: 0.3, z: 0 });
// Ear span: worlds (-2.45, 2.1) to (-1.05, 2.1) = 1.4 across.

// The trumpet is ANCHORED at the grip — the hand wraps the casing from
// BELOW, the gripped tube point lifted a grip lift above the palm — and
// runs the fixed 24-inch length along the mouth→lifted-grip ray, bell rim
// at the far end: (1 − grip fraction) of the horn past the grip.
update(MOUTH, GRIP, ears);
assert.ok(lines.isEnabled(), 'Anchors show the trumpet');
const length = 1.4 * EAR_SPANS;
const GRIP_FRACTION = vm.runInContext('GRIP_FRACTION', context);
const GRIP_LIFT = vm.runInContext('GRIP_LIFT_EAR_SPANS', context);
// Grip world (1.4, 0.7); the raw mouth→grip axis is horizontal, so the
// lift is straight up: the tube passes GRIP_LIFT ear spans above the palm.
const lifted = { x: 1.4, y: 0.7 + 1.4 * GRIP_LIFT };
const axisLen = Math.hypot(lifted.x - -2.8, lifted.y - 0.7);
const dir = { x: (lifted.x - -2.8) / axisLen, y: (lifted.y - 0.7) / axisLen };
const perp = { x: -dir.y, y: dir.x };
let rim = rimCentre();
assert.ok(Math.abs(rim.x - (lifted.x + dir.x * (1 - GRIP_FRACTION) * length)) < 1e-6 &&
  Math.abs(rim.y - (lifted.y + dir.y * (1 - GRIP_FRACTION) * length)) < 1e-6,
  'The bell rim sits the horn\'s remaining length past the lifted grip, on the axis');
// The highest vertex is the upper flare endpoint (also the rim ring's
// angle-0 vertex): one bell radius off the axis at the far end.
const positions = lines.getVerticesData(VertexBuffer.PositionKind);
let maxY = -Infinity;
for (let index = 1; index < positions.length; index += 3) {
  maxY = Math.max(maxY, positions[index]);
}
const bellRadius = 1.4 * BELL_SPANS;
assert.ok(Math.abs(maxY - (rim.y + bellRadius * perp.y)) < 1e-6,
  "The bell flares to the face-scaled bell radius");

// The valve BLOCK region for the pixel press tracker: ONE region over all
// the valves (never single ones), in scene convention, centred on the caps
// row at mid-block, with the press direction pointing from cap to tube
// (here: caps up, press down), the ear-span ruler as a height fraction, and
// the block's reach along the horn covering the outer valves plus padding.
const region = vm.runInContext('trumpet.valveBlockRegion()', context);
assert.ok(region, 'A held horn offers the valve block region');
assert.ok(Math.abs(region.press.x - dir.y) < 1e-6 &&
  Math.abs(region.press.y - -dir.x) < 1e-6,
  'Pressing travels from cap toward tube (down across the horn)');
assert.ok(Math.abs(region.span - 1.4 / VIEW_HEIGHT) < 1e-2,
  "The region carries the ear-span ruler as a height fraction");
const VALVE_FRACTIONS = vm.runInContext('VALVE_FRACTIONS', context);
const BLOCK_PAD = vm.runInContext('VALVE_BLOCK_PAD_SPANS', context);
assert.ok(Math.abs(region.alongSpans -
  (EAR_SPANS * (VALVE_FRACTIONS[2] - VALVE_FRACTIONS[0]) + 2 * BLOCK_PAD)) < 1e-6,
  'The block reaches from the first valve to the last, padded, in ear spans');
// Mid-block IS the grip fraction, so the block's centre — on the caps row —
// rides the lifted grip from above.
const VALVE_HEIGHT = vm.runInContext('VALVE_HEIGHT_EAR_SPANS', context);
const VALVE_UP = vm.runInContext('VALVE_UP', context);
const capAcross = 1.4 * VALVE_HEIGHT * VALVE_UP;
assert.ok(
  Math.abs(region.center.x - (lifted.x + perp.x * capAcross) / VIEW_HEIGHT) < 1e-6 &&
  Math.abs(region.center.y - (lifted.y + perp.y * capAcross) / VIEW_HEIGHT) < 1e-6,
  'The block centre rides the lifted grip: the left hand carries the valve case');
assert.ok(region.center.y * VIEW_HEIGHT - 0.7 > 1.4 * GRIP_LIFT,
  'The caps row sits clear above the gripping palm: the hand cannot block it');

// A pressed valve's cap draws DEPRESSED: the valve lines are polylines
// 2–4, each knuckle-to-cap; valve 1's cap is vertex 5 (floats 15–17).
const capY = () => lines.getVerticesData(VertexBuffer.PositionKind)[16];
const releasedCap = capY();
update(MOUTH, GRIP, ears, [true, false, false]);
assert.ok(capY() < releasedCap - 0.1,
  "A pressed valve's cap sits visibly depressed");
update(MOUTH, GRIP, ears);
assert.ok(Math.abs(capY() - releasedCap) < 1e-6, 'Releasing restores the cap');

// Trailing images of the valve positions: each cap end leaves a fading
// trail of its recent spots, so after a press-and-release the first
// valve's trail (the FIRST trail polyline) spans the cap's travel.
const trails = scene.meshes.find(mesh => mesh.name === 'valveTrails');
assert.ok(trails, 'The valve trail system exists');
assert.ok(trails.isEnabled(), 'Trails show with the trumpet');
update(MOUTH, GRIP, ears, [true, false, false]);
update(MOUTH, GRIP, ears);
const TRAIL_POINTS = vm.runInContext('TRAIL_POINTS', context);
const trailPositions = trails.getVerticesData(VertexBuffer.PositionKind);
let trailMinY = Infinity;
let trailMaxY = -Infinity;
for (let point = 0; point < TRAIL_POINTS; point++) {
  const y = trailPositions[point * 3 + 1];
  trailMinY = Math.min(trailMinY, y);
  trailMaxY = Math.max(trailMaxY, y);
}
assert.ok(trailMaxY - trailMinY > 0.1, "The trail spans the cap's press travel");

// The shape is STABLE: a turned head (smaller apparent span) and a jumping
// grip change the size not at all beyond the slow settle.
update(MOUTH, flatGrip({ x: -0.1, y: 0.1, z: 0 }),
  faceWithEars({ x: -0.3, y: 0.3, z: 0 }, { x: -0.2, y: 0.3, z: 0 }));
rim = rimCentre();
// The new grip is world (-0.7, 0.7), the tube lifted above it; the rim
// stays the horn's remaining length past the lifted grip.
const settledLength = Math.hypot(rim.x - -0.7, rim.y - (0.7 + 1.4 * GRIP_LIFT)) /
  (1 - GRIP_FRACTION);
assert.ok(Math.abs(settledLength - length) < 1e-2,
  'A turned head and a jumping grip cannot snap the trumpet\'s size');

// The horn FOLLOWS THE PLANE OF THE PALM: a flat (horizontal) palm —
// wrist and fingers spanning x and z at one height — projects the upward
// mouth→grip aim level, so the horn runs in the palm's plane, still
// anchored at the lifted grip.
fresh();
const flatPalm = { x: 0.1, y: 0.25, z: 0 }; // world (0.7, 1.75)
update(MOUTH, {
  palm: flatPalm,
  wrist: { x: flatPalm.x, y: flatPalm.y, z: 0.05 },
  index: { x: flatPalm.x + 0.05, y: flatPalm.y, z: -0.02 },
  pinky: { x: flatPalm.x - 0.05, y: flatPalm.y, z: -0.02 },
}, ears);
rim = rimCentre();
const rawLen = Math.hypot(0.7 - -2.8, 1.75 - 0.7);
const liftedFlat = {
  x: 0.7 - ((1.75 - 0.7) / rawLen) * 1.4 * GRIP_LIFT,
  y: 1.75 + ((0.7 - -2.8) / rawLen) * 1.4 * GRIP_LIFT,
};
assert.ok(Math.abs(rim.y - liftedFlat.y) < 1e-6 &&
  Math.abs(rim.x - (liftedFlat.x + (1 - GRIP_FRACTION) * length)) < 1e-6,
  'A flat palm levels the horn: the axis lies in the palm plane');

// Collapsed fingers span no plane: the raw mouth→lifted-grip aim holds.
fresh();
const point = { x: 0.2, y: 0.1, z: 0 };
update(MOUTH, { palm: point, wrist: point, index: point, pinky: point }, ears);
rim = rimCentre();
assert.ok(Math.abs(rim.x - (lifted.x + dir.x * (1 - GRIP_FRACTION) * length)) < 1e-6 &&
  Math.abs(rim.y - (lifted.y + dir.y * (1 - GRIP_FRACTION) * length)) < 1e-6,
  'A degenerate palm plane keeps the raw mouth aim');

// Aiming at the camera flattens the depth tilt: the rim keeps its
// clearance and the full length.
fresh();
update(MOUTH, flatGrip({ x: -0.2, y: 0.1, z: -0.5 }), ears);
rim = rimCentre();
assert.ok(rim.z >= -VIEW_HEIGHT / 2 - 1e-6,
  'The bell keeps its depth clearance in front of the camera');

// Hidden without a mouth; FLOATING in front (available, valves inactive)
// without a believable hold: no grip, a lowered hand, a grip on the mouth.
update(null, GRIP);
assert.ok(!lines.isEnabled(), 'No mouth, no trumpet');
assert.ok(!trails.isEnabled(), 'No trumpet, no trails');
assert.equal(vm.runInContext('trumpet.valveBlockRegion()', context), null,
  'A hidden trumpet offers no valve block region');
fresh();
const FLOAT_DROP = vm.runInContext('FLOAT_DROP_EAR_SPANS', context);
update(MOUTH, null, ears);
assert.ok(lines.isEnabled(), 'An unheld trumpet floats in front, available');
rim = rimCentre();
assert.ok(Math.abs(rim.y - (0.7 - 1.4 * FLOAT_DROP)) < 1e-6 &&
  Math.abs(rim.x - (-2.8 + 1.4 * EAR_SPANS / 2)) < 1e-6,
  'The floating horn hovers level below the face, centred on it');
assert.equal(vm.runInContext('trumpet.valveBlockRegion()', context), null,
  'A floating horn has no valve block region');
update(MOUTH, flatGrip({ x: 0.3, y: -0.4, z: 0 }), ears);
assert.ok(lines.isEnabled(), 'A lowered hand leaves the horn floating');
assert.equal(vm.runInContext('trumpet.valveBlockRegion()', context), null,
  'A lowered hand targets no valves');
update({ x: 0.1, y: 0.1, z: 0 }, flatGrip({ x: 0.1, y: 0.1, z: 0 }), ears);
assert.ok(lines.isEnabled(), 'A grip on the mouth floats the horn, not hides it');
assert.equal(vm.runInContext('trumpet.pipeStations()', context), null,
  'A floating horn offers no pipe stations: the real instrument is elsewhere');

// The INSTRUMENT PIPE stations: one per fraction, ON the geometric axis,
// the across direction the drawn perpendicular, flare stations reaching
// wider than tube stations.
fresh();
update(MOUTH, GRIP, ears);
const FRACTIONS = vm.runInContext('PIPE_STATION_FRACTIONS', context);
const FLARE_START = vm.runInContext('FLARE_START', context);
const stations = vm.runInContext('trumpet.pipeStations()', context);
assert.ok(stations && stations.length === FRACTIONS.length,
  'A held horn offers one pipe station per fraction');
const hornStart = {
  x: lifted.x - dir.x * length * GRIP_FRACTION,
  y: lifted.y - dir.y * length * GRIP_FRACTION,
};
stations.forEach((station, index) => {
  const along = length * FRACTIONS[index];
  assert.ok(
    Math.abs(station.center.x * VIEW_HEIGHT - (hornStart.x + dir.x * along)) < 1e-6 &&
    Math.abs(station.center.y * VIEW_HEIGHT - (hornStart.y + dir.y * along)) < 1e-6,
    `Station ${index} sits on the geometric axis at its fraction`);
  assert.equal(station.fraction, FRACTIONS[index], 'The station carries its fraction');
  assert.equal(station.acrossSpans > 1.5, FRACTIONS[index] > FLARE_START,
    'Flare stations reach wider across than tube stations');
});
assert.ok(Math.abs(stations[0].across.x - perp.x) < 1e-6 &&
  Math.abs(stations[0].across.y - perp.y) < 1e-6,
  'The station across direction is the drawn perpendicular (aspect 1)');
assert.ok(Math.abs(stations[0].span - 1.4 / VIEW_HEIGHT) < 1e-2,
  'The stations carry the ear-span ruler as a height fraction');

// The pipe FIT ALIGNS the drawn horn with the detected instrument: a
// uniform offset SHIFTS the whole horn — mouthpiece included — across by
// offset × span, so the drawn tube lies ON the real one instead of leaning
// toward it; the stations stay on the UNSHIFTED geometric axis.
const leadPoint = index =>
  vm.runInContext(`trumpet.linePoints[0][${index}]`, context);
const plainLeadEnd = { x: leadPoint(1).x, y: leadPoint(1).y };
const plainMouthEnd = { x: leadPoint(0).x, y: leadPoint(0).y };
const uniformFit = FRACTIONS.map(() =>
  ({ seen: true, offsetSpans: 0.2, widthSpans: 0.1 }));
update(MOUTH, GRIP, ears, [false, false, false], 1, uniformFit);
const shift = 0.2 * 1.4;
assert.ok(Math.abs(leadPoint(1).x - (plainLeadEnd.x + perp.x * shift)) < 1e-6 &&
  Math.abs(leadPoint(1).y - (plainLeadEnd.y + perp.y * shift)) < 1e-6,
  'The fit carries the drawn tube across by the measured offset');
assert.ok(Math.abs(leadPoint(0).x - (plainMouthEnd.x + perp.x * shift)) < 1e-6 &&
  Math.abs(leadPoint(0).y - (plainMouthEnd.y + perp.y * shift)) < 1e-6,
  'The mouthpiece end moves WITH the alignment: the whole horn shifts');
const bentStations = vm.runInContext('trumpet.pipeStations()', context);
assert.ok(Math.abs(bentStations[0].center.x - stations[0].center.x) < 1e-9 &&
  Math.abs(bentStations[0].center.y - stations[0].center.y) < 1e-9,
  'The stations never ride their own alignment');
// Offsets growing linearly along the horn read as a TILT: the fitted line
// pivots the horn around the lips (zero at the mouthpiece), the flare end
// swinging by slope × fraction × span.
const tiltFit = FRACTIONS.map(fraction =>
  ({ seen: true, offsetSpans: 0.3 * fraction, widthSpans: 0.1 }));
update(MOUTH, GRIP, ears, [false, false, false], 1, tiltFit);
const FLARE_FRACTION = vm.runInContext('FLARE_START', context);
const swing = 0.3 * FLARE_FRACTION * 1.4;
assert.ok(Math.abs(leadPoint(1).x - (plainLeadEnd.x + perp.x * swing)) < 1e-6 &&
  Math.abs(leadPoint(1).y - (plainLeadEnd.y + perp.y * swing)) < 1e-6,
  'Linear offsets tilt the horn into the detected aim');
assert.ok(Math.abs(leadPoint(0).x - plainMouthEnd.x) < 1e-6 &&
  Math.abs(leadPoint(0).y - plainMouthEnd.y) < 1e-6,
  'A pure tilt pivots around the lips');
// A wild offset is bounded.
const MAX_BEND = vm.runInContext('MAX_BEND_SPANS', context);
update(MOUTH, GRIP, ears, [false, false, false], 1,
  FRACTIONS.map(() => ({ seen: true, offsetSpans: 5, widthSpans: 0.1 })));
assert.ok(Math.abs(leadPoint(1).x - (plainLeadEnd.x + perp.x * MAX_BEND * 1.4)) < 1e-6,
  'A wild offset carries the tube no farther than the bound');

// The RIM station's band width is the bell's diameter: a seen rim fit sizes
// the drawn bell (bounded), replacing the geometric radius.
fresh();
const rimSeen = FRACTIONS.map((_, index) => ({
  seen: index === FRACTIONS.length - 1,
  offsetSpans: 0,
  widthSpans: index === FRACTIONS.length - 1 ? 1.0 : 0,
}));
update(MOUTH, GRIP, ears, [false, false, false], 1, rimSeen);
assert.ok(Math.abs(vm.runInContext('trumpet.settledBell', context) - 0.5 * 1.4) < 1e-9,
  'A seen rim band sizes the bell at half its measured width');
fresh();
update(MOUTH, GRIP, ears);
assert.ok(
  Math.abs(vm.runInContext('trumpet.settledBell', context) - BELL_SPANS * 1.4) < 1e-9,
  'Without a rim fit the bell keeps its geometric radius');

// The HORN LINE: the longest straight line connected to the mouth is the
// trumpet being played. A held horn offers the probe — the mouth and the
// PURE geometric screen aim — and a seen line fit ROTATES the drawn aim
// onto the detected line (bounded), still anchored at the lifted grip.
fresh();
update(MOUTH, GRIP, ears);
const probe = vm.runInContext('trumpet.hornLineProbe()', context);
assert.ok(probe, 'A held horn offers the horn line probe');
assert.ok(Math.abs(probe.aim.x - dir.x) < 1e-6 &&
  Math.abs(probe.aim.y - dir.y) < 1e-6,
  'The probe carries the geometric screen aim (angle-true at aspect 1)');
assert.ok(Math.abs(probe.mouth.x - MOUTH.x) < 1e-9 &&
  Math.abs(probe.mouth.y - MOUTH.y) < 1e-9,
  'The probe anchors on the tracked mouth');
assert.ok(Math.abs(probe.span - 1.4 / VIEW_HEIGHT) < 1e-2,
  'The probe carries the ear-span ruler as a height fraction');
assert.equal(probe.lengthSpans, EAR_SPANS,
  'The probe searches the full horn length');
const rotatedBy = angle => ({
  x: dir.x * Math.cos(angle) - dir.y * Math.sin(angle),
  y: dir.x * Math.sin(angle) + dir.y * Math.cos(angle),
});
update(MOUTH, GRIP, ears, [false, false, false], 1, null,
  { seen: true, angleOffset: 0.2, lengthSpans: 4 });
rim = rimCentre();
const lineAim = rotatedBy(0.2);
assert.ok(
  Math.abs(rim.x - (lifted.x + lineAim.x * (1 - GRIP_FRACTION) * length)) < 1e-6 &&
  Math.abs(rim.y - (lifted.y + lineAim.y * (1 - GRIP_FRACTION) * length)) < 1e-6,
  'A seen line fit rotates the aim onto the detected horn, anchored at the grip');
const probeAfter = vm.runInContext('trumpet.hornLineProbe()', context);
assert.ok(Math.abs(probeAfter.aim.x - dir.x) < 1e-6 &&
  Math.abs(probeAfter.aim.y - dir.y) < 1e-6,
  'The probe keeps the pure geometric aim: the search never chases its own correction');
const MAX_LINE_TILT = vm.runInContext('MAX_LINE_TILT_RADIANS', context);
update(MOUTH, GRIP, ears, [false, false, false], 1, null,
  { seen: true, angleOffset: 3, lengthSpans: 4 });
rim = rimCentre();
const boundedAim = rotatedBy(MAX_LINE_TILT);
assert.ok(
  Math.abs(rim.x - (lifted.x + boundedAim.x * (1 - GRIP_FRACTION) * length)) < 1e-6 &&
  Math.abs(rim.y - (lifted.y + boundedAim.y * (1 - GRIP_FRACTION) * length)) < 1e-6,
  'A wild line angle rotates the aim no farther than the bound');
update(MOUTH, null, ears);
assert.equal(vm.runInContext('trumpet.hornLineProbe()', context), null,
  'A floating horn probes no line: it is not being played');

scene.dispose();
engine.dispose();
console.log('Trumpet visualization checks passed: the stylized line trumpet is anchored ' +
  'at the grip with the hand wrapping the casing below the valve buttons, aimed ' +
  'mouth→lifted-grip following the plane of the palm, a fixed 24-inch length with a ' +
  'face-scaled bell, keeps a stable ' +
  'settled shape, respects the camera depth clearance, floats in front when unheld, ' +
  'leaves fading valve trails, hides without a face, offers pipe stations on the ' +
  'geometric axis, aligns the whole drawn horn with the measured pipe fit (shift and ' +
  'tilt, bounded), sizes the bell from the rim station\'s band, and rotates its aim ' +
  'onto the detected horn line (probe on the pure geometric aim, rotation bounded, ' +
  'no probe while floating).');
