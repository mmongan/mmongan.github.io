// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tracks and draws THE TRUMPET the player holds: a stylized gold line
// instrument anchored on the tracked body — the VALVE CASE riding the
// GRIP (the LEFT palm: the hand that holds a trumpet's valve casing, so
// the left hand targets the valves) from BELOW: the hand wraps the casing
// under the tube, lifted clear of the valve buttons so the grip never
// covers the button image regions. The mouthpiece end aims back at the
// MOUTH, with the axis FOLLOWING THE PLANE OF THE PALM: the mouth aim is
// projected onto the plane the gripping hand spans (wrist→index and
// wrist→pinky), so tilting the left hand tilts the horn. A flaring BELL
// ends in a rim ring, the whole horn a fixed
// 24 inches (~61 cm) with the middle valve above the grip. The
// scene has no absolute units, so the face is the real-world ruler (an
// ear-to-ear span is ~14 cm); the ruler keeps the recent MAXIMUM span (head
// yaw only shrinks the apparent span) and adapts down slowly. Sizes SETTLE
// with a slow blend so the trumpet keeps one shape and only its position
// and aim follow the player. Aiming at the camera FLATTENS the depth tilt
// (never shortens, and the on-screen aim is preserved) so the bell keeps a
// clearance in front of the view. The drawn components additionally ALIGN
// WITH THE IMAGE through the pipe fit (src/tracking/pipeTracker.ts): a line
// fitted through the measured offsets shifts and tilts the whole drawn horn
// onto the real instrument, the residuals bend it locally, and the rim
// station's band width sizes the bell — geometry stays the anchor, the
// image only refines it. Pure line work, created once and reposed per
// frame; hidden when an anchor is missing or the axis is degenerate.

import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { FacePose, ScenePoint } from '../tracking/bodyPose';
import { FACE_LEFT_EAR, FACE_RIGHT_EAR } from '../tracking/bodyPose';
import { NEAREST_Z, VIEW_HEIGHT, landmarkToWorld } from './armVisualization';

export const MIN_AXIS = 1e-4;

const TRUMPET_COLOR = '#d9a441';
// Real-world proportions against the ~14 cm ear-to-ear span.
const TRUMPET_LENGTH_EAR_SPANS = 4.4; // 24 inches
const BELL_RADIUS_EAR_SPANS = 0.35;   // a ~5 cm bell radius
const FALLBACK_FACE_SPAN_FRACTION = 0.15;
// Shape proportions along the trumpet, as fractions of its length.
const FLARE_START = 0.72;
const VALVE_FRACTIONS: readonly number[] = [0.42, 0.48, 0.54];
// The GRIP holds the horn here: the middle valve rides the palm, so the
// valve case — and the valve-button regions — ride the left hand.
const GRIP_FRACTION = VALVE_FRACTIONS[1] ?? 0.48;
// The hand holds the casing from BELOW the tube: the gripped tube point
// sits this far above the palm, across the horn toward the buttons' side,
// so the gripping hand stays clear of the valve buttons (and of the image
// regions the press tracker samples above the tube).
const GRIP_LIFT_EAR_SPANS = 0.55;
// The palm plane: fingers spanning less than this sine of an angle are
// collapsed (no plane to follow), and an aim leaving less than this
// fraction in the plane lies too near the plane's normal to project —
// either keeps the raw mouth aim instead of swinging wildly.
const PALM_PLANE_MIN_SIN = 0.2;
const PALM_AIM_MIN_IN_PLANE = 0.3;
// A grip farther than this from the mouth is not HOLDING the horn (a
// lowered hand, say): the trumpet then FLOATS in front of the player,
// level below the face, available to pick up — valves inactive.
const MAX_HOLD_EAR_SPANS = 3.2;
const FLOAT_DROP_EAR_SPANS = 1.6;
const VALVE_HEIGHT_EAR_SPANS = 0.3;
// A valve's cap height above the tube: up when released, DOWN when its
// finger presses it.
const VALVE_UP = 0.7;
const VALVE_DOWN = 0.3;
// The valve block region reaches this far past the outer valves along the
// horn (ear spans), so the whole caps row with its fingertips is covered.
const VALVE_BLOCK_PAD_SPANS = 0.3;
const MOUTHPIECE_EAR_SPANS = 0.07;
// The bell rim ring: a circle seen at an angle, squashed along the axis.
const RIM_SEGMENTS = 16;
const RIM_SQUASH = 0.35;
// Stability: sizes settle slowly; the ruler only drifts down slowly.
const SIZE_BLEND = 0.02;
const SPAN_ADAPT = 0.005;
// The bell keeps this much depth clearance in front of the camera — the
// same nearest plane every tracked point is held behind.
const FAR_END_MIN_Z = NEAREST_Z;
// Trailing images of the VALVE POSITIONS: each cap end leaves a fading
// trail of its recent spots (press travel and horn motion) — this many
// frames deep, brightest at the newest end, fading to nothing.
const TRAIL_POINTS = 16;
const TRAIL_MAX_ALPHA = 0.5;
// Pipe-fit sampling geometry (ear spans): the profile's reach across the
// tube, the region's thickness along it, and the widest band accepted —
// all wider at the flare, where the bell can fill the whole region.
const PIPE_ACROSS_TUBE_SPANS = 1.0;
const PIPE_ACROSS_FLARE_SPANS = 1.8;
const PIPE_ALONG_SPANS = 0.18;
const PIPE_MAX_WIDTH_TUBE_SPANS = 0.35;
const PIPE_MAX_WIDTH_FLARE_SPANS = 1.2;
// The image fit may carry the drawn tube at most this far off the geometric
// axis (per station, and as the whole-horn alignment shift), tilt it at
// most this much (across spans per full horn length), and the bell matched
// from the rim station's band stays within these radii (ear spans) — a wild
// measurement never deforms the horn.
const MAX_BEND_SPANS = 0.5;
const MAX_ALIGN_TILT_SPANS = 0.6;
const BELL_MATCH_MIN_SPANS = 0.2;
const BELL_MATCH_MAX_SPANS = 0.6;
// The detected HORN LINE may rotate the screen aim at most this far off the
// geometric mouth→grip aim (radians) — the image steers the horn onto the
// real instrument, it never takes it away from the player's hands.
const MAX_LINE_TILT_RADIANS = 0.45;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const polyline = (points: number) =>
  Array.from({ length: points }, () => new Vector3());

// Where the VALVE BLOCK sits in the image, for the pixel-level press
// tracker (src/tracking/valveButtonTracker.ts): ONE region covering ALL the
// valve buttons — detection and training capture both work on the whole
// block, never on single valves. Its center sits on the caps row at
// mid-block in scene convention, `press` is the unit scene direction the
// caps travel when PRESSED (cap toward tube; x is a width fraction so pixel
// mapping stays angle-true), `span` the ear-span ruler as a fraction of the
// frame height, and `alongSpans` the block's reach ALONG the horn in ear
// spans (the across reach belongs to the tracker).
export interface ValveBlockRegion {
  center: ScenePoint;
  press: { x: number; y: number };
  span: number;
  alongSpans: number;
}

// Where the INSTRUMENT PIPE detector (src/tracking/pipeTracker.ts) samples
// the image: a station ON the GEOMETRIC axis (never the bent one — offsets
// are measured from the geometry, so bending the samples would chase their
// own correction), its unit +across direction in scene convention (the
// drawn perpendicular; x is a width fraction so pixel mapping stays
// angle-true), the ear-span ruler as a fraction of the frame height, the
// station's fraction along the horn, the sampled region's reach across and
// along the tube, and the widest band it accepts (all in ear spans).
export interface PipeStation {
  center: ScenePoint;
  across: { x: number; y: number };
  span: number;
  fraction: number;
  acrossSpans: number;
  alongSpans: number;
  maxWidthSpans: number;
}

// What the pipe detector reports back per station (parallel to
// PIPE_STATION_FRACTIONS): whether the real pipe was seen this frame, its
// tracked offset from the geometric axis across the horn, and its tracked
// band width — both in ear-span fractions.
export interface PipeStationFit {
  seen: boolean;
  offsetSpans: number;
  widthSpans: number;
}

// Where the HORN LINE detector (src/tracking/hornLineTracker.ts) searches
// the image for the LONGEST STRAIGHT LINE CONNECTED TO THE MOUTH — the
// trumpet being played: the tracked MOUTH (scene convention), the PURE
// GEOMETRIC aim as a unit screen direction (angle-true: x is a width
// fraction; never the line-corrected aim, so the search cannot chase its
// own correction), the ear-span ruler as a frame-height fraction, and how
// far along the horn to search (ear spans). Only a HELD horn is being
// played, so only a held horn probes.
export interface HornLineProbe {
  mouth: ScenePoint;
  aim: { x: number; y: number };
  span: number;
  lengthSpans: number;
}

// What the horn line detector reports back: whether a line long enough to
// be the horn was found, its tracked angle from the geometric aim (radians,
// as a component rotation — grid and world planar components differ by a
// uniform scale, so the same rotation applies to both), and how far the
// line reached (ear spans).
export interface HornLineFit {
  seen: boolean;
  angleOffset: number;
  lengthSpans: number;
}

// The stations, as fractions along the horn: two on the leadpipe, one on
// the tube past the valves, one mid-flare, one at the bell rim (whose band
// width is the bell's diameter).
export const PIPE_STATION_FRACTIONS: readonly number[] =
  [0.15, 0.3, 0.63, 0.86, 0.97];

// The GRIP the horn rides: the left palm anchors it, and the hand's
// wrist/index/pinky span THE PLANE OF THE PALM, which the horn's axis
// follows (the hand wraps the casing, so the tube lies in the palm plane).
export interface GripPose {
  palm: ScenePoint;
  wrist: ScenePoint;
  index: ScenePoint;
  pinky: ScenePoint;
}

export class TrumpetVisualization {
  private lines: LinesMesh;
  private linePoints: Vector3[][];
  private trails: LinesMesh;
  private trailPoints: Vector3[][];
  private trailHistory: { x: number; y: number; z: number }[][] = [[], [], []];
  private mouthWorld = new Vector3();
  private gripWorld = new Vector3();
  private wristWorld = new Vector3();
  private indexWorld = new Vector3();
  private pinkyWorld = new Vector3();
  // The mouthpiece end of the horn: the grip minus the valve case's
  // distance along the axis (the trumpet is ANCHORED at the grip).
  private startWorld = new Vector3();
  private earWorldA = new Vector3();
  private earWorldB = new Vector3();
  private settledLength = 0;
  private settledBell = 0;
  private faceSpanMemory = 0;
  private blockRegion: ValveBlockRegion | null = null;
  private stations: PipeStation[] | null = null;
  private lineProbe: HornLineProbe | null = null;

  constructor(private scene: Scene) {
    // Leadpipe, mouthpiece bar, three valves, two flare lines, rim ring —
    // the rim LAST (the checks rely on that ordering).
    this.linePoints = [
      polyline(2), polyline(2),
      polyline(2), polyline(2), polyline(2),
      polyline(2), polyline(2),
      polyline(RIM_SEGMENTS + 1),
    ];
    this.lines = CreateLineSystem('trumpetLines', {
      lines: this.linePoints, updatable: true,
    }, this.scene);
    this.lines.color = Color3.FromHexString(TRUMPET_COLOR);
    this.lines.alpha = 0.9;
    this.lines.isPickable = false;
    this.lines.setEnabled(false);
    // The valve-position trails: one fading polyline per valve cap, vertex
    // colors graduated from transparent (oldest) to gold (newest).
    this.trailPoints = VALVE_FRACTIONS.map(() => polyline(TRAIL_POINTS));
    const gold = Color3.FromHexString(TRUMPET_COLOR);
    const fade = Array.from({ length: TRAIL_POINTS }, (_, index) => new Color4(
      gold.r, gold.g, gold.b,
      TRAIL_MAX_ALPHA * (index / (TRAIL_POINTS - 1))));
    this.trails = CreateLineSystem('valveTrails', {
      lines: this.trailPoints, updatable: true,
      colors: this.trailPoints.map(() => fade), useVertexAlpha: true,
    }, this.scene);
    this.trails.isPickable = false;
    this.trails.setEnabled(false);
  }

  // `mouth` aims and scales the horn (scene convention); without it the
  // horn hides. A `grip` within holdable reach HOLDS the horn (valve case
  // riding the hand), the axis following the plane of its palm; otherwise
  // it FLOATS in front of the player, available. `face` gives the
  // real-world ruler, and `valves` which caps draw DEPRESSED — press
  // detection is BLOCK-level (never per valve), so the caller feeds the one
  // block state to every cap. `fit` is the pipe detector's
  // report (parallel to PIPE_STATION_FRACTIONS): the drawn horn ALIGNS with
  // its offsets — shifted and tilted onto the detected instrument, bent
  // locally through the residuals — and the bell takes the rim station's
  // measured width; null keeps the pure geometry. `line` is the horn line
  // detector's report: the LONGEST STRAIGHT LINE connected to the mouth is
  // the trumpet being played, and a seen line rotates the screen aim onto
  // it (bounded); null keeps the geometric aim.
  update(
    mouth: ScenePoint | null, grip: GripPose | null,
    face: FacePose | null, valves: readonly boolean[], aspect: number,
    fit: readonly PipeStationFit[] | null = null,
    line: HornLineFit | null = null,
  ): void {
    if (!mouth) {
      this.lines.setEnabled(false);
      this.blockRegion = null;
      this.stations = null;
      this.lineProbe = null;
      this.clearTrails();
      return;
    }
    landmarkToWorld(mouth, aspect, this.mouthWorld);
    if (grip) landmarkToWorld(grip.palm, aspect, this.gripWorld);
    // The ruler: the recent maximum ear-to-ear span.
    const rightEar = face?.keypoints[FACE_RIGHT_EAR];
    const leftEar = face?.keypoints[FACE_LEFT_EAR];
    if (rightEar && leftEar) {
      landmarkToWorld(rightEar, aspect, this.earWorldA);
      landmarkToWorld(leftEar, aspect, this.earWorldB);
      const span = Vector3.Distance(this.earWorldA, this.earWorldB);
      if (span > MIN_AXIS) {
        this.faceSpanMemory = this.faceSpanMemory > 0
          ? Math.max(span, lerp(this.faceSpanMemory, span, SPAN_ADAPT))
          : span;
      }
    }
    const span = this.faceSpanMemory > 0
      ? this.faceSpanMemory : VIEW_HEIGHT * FALLBACK_FACE_SPAN_FRACTION;
    // Settled, stable sizes. The drawn bell MATCHES THE IMAGE when the rim
    // station sees the real bell: the band width measured there is the
    // bell's diameter, bounded so a wild reading never deforms the horn.
    const rimFit = fit?.[PIPE_STATION_FRACTIONS.length - 1];
    const bellSpans = rimFit?.seen
      ? Math.min(BELL_MATCH_MAX_SPANS,
          Math.max(BELL_MATCH_MIN_SPANS, rimFit.widthSpans / 2))
      : BELL_RADIUS_EAR_SPANS;
    const targetLength = span * TRUMPET_LENGTH_EAR_SPANS;
    const targetBell = span * bellSpans;
    this.settledLength = this.settledLength > 0
      ? lerp(this.settledLength, targetLength, SIZE_BLEND) : targetLength;
    this.settledBell = this.settledBell > 0
      ? lerp(this.settledBell, targetBell, SIZE_BLEND) : targetBell;
    const length = this.settledLength;
    const bell = this.settledBell;
    // HELD when the grip sits within holdable reach of the mouth: the axis
    // runs mouth toward grip, depth-flattened at the camera bound (screen
    // aim preserved), and the horn is ANCHORED at the grip — the hand
    // wrapping the casing from below. Otherwise (no grip, a lowered hand,
    // a grip on the mouth) the horn FLOATS level in front of the player,
    // below the face, available to pick up.
    let dirX = 1;
    let dirY = 0;
    let dirZ = 0;
    let held = false;
    // The pure geometric screen aim (pre line correction), kept for the
    // horn line probe so the detector measures against geometry alone.
    let probeAimX = 1;
    let probeAimY = 0;
    if (grip) {
      // The hand grips the casing BELOW the tube: lift the anchored tube
      // point above the palm, across the raw mouth→palm axis, so the hand
      // never covers the valve buttons sampled above the tube.
      const rawX = this.gripWorld.x - this.mouthWorld.x;
      const rawY = this.gripWorld.y - this.mouthWorld.y;
      const rawPlanar = Math.hypot(rawX, rawY);
      if (rawPlanar > MIN_AXIS) {
        const lift = span * GRIP_LIFT_EAR_SPANS;
        this.gripWorld.x -= (rawY / rawPlanar) * lift;
        this.gripWorld.y += (rawX / rawPlanar) * lift;
      }
      const axisX = this.gripWorld.x - this.mouthWorld.x;
      const axisY = this.gripWorld.y - this.mouthWorld.y;
      const axisZ = this.gripWorld.z - this.mouthWorld.z;
      const axisLength = Math.hypot(axisX, axisY, axisZ);
      if (axisLength >= MIN_AXIS && axisLength <= span * MAX_HOLD_EAR_SPANS) {
        held = true;
        dirX = axisX / axisLength;
        dirY = axisY / axisLength;
        dirZ = axisZ / axisLength;
        // The horn FOLLOWS THE PLANE OF THE PALM: the hand wraps the
        // casing, so the tube lies in the palm's plane and tilting the
        // hand tilts the horn. The mouth aim projects onto the plane
        // spanned by the wrist→index and wrist→pinky edges; a degenerate
        // plane (collapsed fingers) or an aim too near the plane's normal
        // keeps the raw aim.
        landmarkToWorld(grip.wrist, aspect, this.wristWorld);
        landmarkToWorld(grip.index, aspect, this.indexWorld);
        landmarkToWorld(grip.pinky, aspect, this.pinkyWorld);
        const e1X = this.indexWorld.x - this.wristWorld.x;
        const e1Y = this.indexWorld.y - this.wristWorld.y;
        const e1Z = this.indexWorld.z - this.wristWorld.z;
        const e2X = this.pinkyWorld.x - this.wristWorld.x;
        const e2Y = this.pinkyWorld.y - this.wristWorld.y;
        const e2Z = this.pinkyWorld.z - this.wristWorld.z;
        const normalX = e1Y * e2Z - e1Z * e2Y;
        const normalY = e1Z * e2X - e1X * e2Z;
        const normalZ = e1X * e2Y - e1Y * e2X;
        const normalLength = Math.hypot(normalX, normalY, normalZ);
        const edges = Math.hypot(e1X, e1Y, e1Z) * Math.hypot(e2X, e2Y, e2Z);
        if (edges > MIN_AXIS * MIN_AXIS &&
            normalLength > PALM_PLANE_MIN_SIN * edges) {
          const unitX = normalX / normalLength;
          const unitY = normalY / normalLength;
          const unitZ = normalZ / normalLength;
          const out = dirX * unitX + dirY * unitY + dirZ * unitZ;
          const inPlaneX = dirX - out * unitX;
          const inPlaneY = dirY - out * unitY;
          const inPlaneZ = dirZ - out * unitZ;
          const inPlane = Math.hypot(inPlaneX, inPlaneY, inPlaneZ);
          if (inPlane > PALM_AIM_MIN_IN_PLANE) {
            dirX = inPlaneX / inPlane;
            dirY = inPlaneY / inPlane;
            dirZ = inPlaneZ / inPlane;
          }
        }
        probeAimX = dirX;
        probeAimY = dirY;
        // The LONGEST STRAIGHT LINE from the mouth IS the trumpet being
        // played: a seen line fit rotates the screen aim onto the detected
        // instrument, bounded — the image steers the geometric aim, it
        // never replaces it.
        if (line?.seen) {
          const angle = Math.max(-MAX_LINE_TILT_RADIANS,
            Math.min(MAX_LINE_TILT_RADIANS, line.angleOffset));
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          const planarX = dirX * cos - dirY * sin;
          const planarY = dirX * sin + dirY * cos;
          dirX = planarX;
          dirY = planarY;
        }
        const limitZ = (FAR_END_MIN_Z - this.gripWorld.z) /
          (length * (1 - GRIP_FRACTION));
        if (dirZ < limitZ && limitZ > -1) {
          const planar = Math.hypot(dirX, dirY);
          const planarTarget = Math.sqrt(Math.max(1 - limitZ * limitZ, 0));
          if (planar > MIN_AXIS) {
            const scale = planarTarget / planar;
            dirX *= scale;
            dirY *= scale;
            dirZ = limitZ;
          }
        }
      }
    }
    if (held) {
      this.startWorld.set(
        this.gripWorld.x - dirX * length * GRIP_FRACTION,
        this.gripWorld.y - dirY * length * GRIP_FRACTION,
        this.gripWorld.z - dirZ * length * GRIP_FRACTION);
    } else {
      this.startWorld.set(
        this.mouthWorld.x - length / 2,
        this.mouthWorld.y - span * FLOAT_DROP_EAR_SPANS,
        this.mouthWorld.z);
    }
    // Across the horn, in the view plane.
    const planar = Math.hypot(dirX, dirY);
    let perpX = 0;
    let perpY = 1;
    if (planar > MIN_AXIS) {
      perpX = -dirY / planar;
      perpY = dirX / planar;
    }
    // The IMAGE FIT ALIGNS the drawn horn with the DETECTED instrument: a
    // least-squares line through the stations' measured offsets carries the
    // WHOLE drawn tube — lips included — sideways and into the detected
    // tilt, so the drawn horn lies ON the real one instead of leaning
    // toward it from a pinned mouthpiece; the per-station RESIDUALS then
    // bend it locally (interpolated between stations, held at the ends).
    // Everything is bounded: a wild fit can nudge the horn, never throw it.
    const stationCount = PIPE_STATION_FRACTIONS.length;
    const bendOffsets = held && fit
      ? PIPE_STATION_FRACTIONS.map((_, station) => {
          const offset = fit[station]?.offsetSpans ?? 0;
          return Math.max(-MAX_BEND_SPANS, Math.min(MAX_BEND_SPANS, offset)) * span;
        })
      : null;
    let alignBase = 0;  // world across at the mouthpiece
    let alignSlope = 0; // world across per fraction along the horn
    if (bendOffsets) {
      let sumF = 0;
      let sumO = 0;
      let sumFF = 0;
      let sumFO = 0;
      PIPE_STATION_FRACTIONS.forEach((fraction, station) => {
        const offset = bendOffsets[station] ?? 0;
        sumF += fraction;
        sumO += offset;
        sumFF += fraction * fraction;
        sumFO += fraction * offset;
      });
      const denom = stationCount * sumFF - sumF * sumF;
      if (denom > 1e-9) {
        alignSlope = (stationCount * sumFO - sumF * sumO) / denom;
        alignBase = (sumO - alignSlope * sumF) / stationCount;
        const maxBase = MAX_BEND_SPANS * span;
        const maxSlope = MAX_ALIGN_TILT_SPANS * span;
        alignBase = Math.max(-maxBase, Math.min(maxBase, alignBase));
        alignSlope = Math.max(-maxSlope, Math.min(maxSlope, alignSlope));
      }
    }
    const bendAt = (along: number): number => {
      if (!bendOffsets) return 0;
      const fraction = along / length;
      const line = alignBase + alignSlope * fraction;
      const residual = (station: number) => (bendOffsets[station] ?? 0) -
        (alignBase + alignSlope * (PIPE_STATION_FRACTIONS[station] ?? 0));
      let previousFraction = PIPE_STATION_FRACTIONS[0] ?? 0;
      let previousResidual = residual(0);
      if (fraction <= previousFraction) return line + previousResidual;
      for (let station = 1; station < stationCount; station++) {
        const stationFraction = PIPE_STATION_FRACTIONS[station] ?? 1;
        const stationResidual = residual(station);
        if (fraction <= stationFraction) {
          const range = stationFraction - previousFraction;
          const t = range > 1e-6 ? (fraction - previousFraction) / range : 1;
          return line + previousResidual +
            (stationResidual - previousResidual) * t;
        }
        previousFraction = stationFraction;
        previousResidual = stationResidual;
      }
      return line + previousResidual;
    };
    const at = (
      target: Vector3 | undefined, along: number, across: number, depthAcross = 0,
    ) => {
      const bent = across + bendAt(along);
      return target?.set(
        this.startWorld.x + dirX * along + perpX * bent,
        this.startWorld.y + dirY * along + perpY * bent,
        this.startWorld.z + dirZ * along + depthAcross);
    };
    // Leadpipe: lips to the flare.
    at(this.linePoints[0]?.[0], 0, 0);
    at(this.linePoints[0]?.[1], length * FLARE_START, 0);
    // Mouthpiece bar across the lips.
    at(this.linePoints[1]?.[0], 0, -span * MOUTHPIECE_EAR_SPANS);
    at(this.linePoints[1]?.[1], 0, span * MOUTHPIECE_EAR_SPANS);
    // The valve block at the grip: a pressed valve's cap sits depressed.
    VALVE_FRACTIONS.forEach((fraction, valve) => {
      const points = this.linePoints[2 + valve];
      const cap = valves[valve] ? VALVE_DOWN : VALVE_UP;
      at(points?.[0], length * fraction, -span * VALVE_HEIGHT_EAR_SPANS * 0.3);
      at(points?.[1], length * fraction, span * VALVE_HEIGHT_EAR_SPANS * cap);
    });
    // The bell flare.
    at(this.linePoints[5]?.[0], length * FLARE_START, 0);
    at(this.linePoints[5]?.[1], length, bell);
    at(this.linePoints[6]?.[0], length * FLARE_START, 0);
    at(this.linePoints[6]?.[1], length, -bell);
    // The rim ring: a circle seen at an angle.
    const rim = this.linePoints[7];
    for (let segment = 0; segment <= RIM_SEGMENTS; segment++) {
      const angle = (segment / RIM_SEGMENTS) * Math.PI * 2;
      at(rim?.[segment],
        length + Math.sin(angle) * bell * RIM_SQUASH,
        Math.cos(angle) * bell);
    }
    CreateLineSystem(this.lines.name, {
      lines: this.linePoints, instance: this.lines,
    }, this.scene);
    this.lines.setEnabled(true);
    // Trailing images of the valve positions: each cap end's recent spots,
    // oldest first, padded with the oldest while the history fills.
    VALVE_FRACTIONS.forEach((_, valve) => {
      const cap = this.linePoints[2 + valve]?.[1];
      const history = this.trailHistory[valve];
      const points = this.trailPoints[valve];
      if (!cap || !history || !points) return;
      history.push({ x: cap.x, y: cap.y, z: cap.z });
      if (history.length > TRAIL_POINTS) history.shift();
      for (let index = 0; index < TRAIL_POINTS; index++) {
        const sample =
          history[Math.max(0, history.length - TRAIL_POINTS + index)];
        if (sample) points[index]?.set(sample.x, sample.y, sample.z);
      }
    });
    CreateLineSystem(this.trails.name, {
      lines: this.trailPoints, instance: this.trails,
    }, this.scene);
    this.trails.setEnabled(true);
    // The sample regions for the pixel trackers, back in scene convention
    // (world → scene is the inverse of landmarkToWorld; image depth never
    // moves a point's x/y here). A floating horn has neither: no fingers on
    // its buttons, and the real instrument is not where the drawn one is.
    if (!held) {
      this.blockRegion = null;
      this.stations = null;
      this.lineProbe = null;
      return;
    }
    const spanFraction = span / VIEW_HEIGHT;
    const pressPlanarX = -perpX / aspect;
    const pressNorm = Math.hypot(pressPlanarX, perpY);
    const press = pressNorm > MIN_AXIS
      ? { x: pressPlanarX / pressNorm, y: -perpY / pressNorm }
      : { x: 0, y: -1 };
    // The VALVE BLOCK region: one region over all the caps, riding the BENT
    // tube at mid-block (the fingertips rest on the real casing), reaching
    // past the outer valves along the horn.
    const firstFraction = VALVE_FRACTIONS[0] ?? 0.42;
    const lastFraction = VALVE_FRACTIONS[VALVE_FRACTIONS.length - 1] ?? 0.54;
    const blockAlong = (length * (firstFraction + lastFraction)) / 2;
    const blockAcross =
      span * VALVE_HEIGHT_EAR_SPANS * VALVE_UP + bendAt(blockAlong);
    this.blockRegion = {
      center: {
        x: (this.startWorld.x + dirX * blockAlong + perpX * blockAcross) /
          (VIEW_HEIGHT * aspect),
        y: (this.startWorld.y + dirY * blockAlong + perpY * blockAcross) /
          VIEW_HEIGHT,
        z: 0,
      },
      press,
      span: spanFraction,
      alongSpans: (length * (lastFraction - firstFraction)) / span +
        2 * VALVE_BLOCK_PAD_SPANS,
    };
    // The pipe stations sit ON the GEOMETRIC axis (never the bent one), the
    // +across direction the drawn perpendicular, angle-true in the image.
    const acrossPlanarX = perpX / aspect;
    const acrossNorm = Math.hypot(acrossPlanarX, perpY);
    const across = acrossNorm > MIN_AXIS
      ? { x: acrossPlanarX / acrossNorm, y: perpY / acrossNorm }
      : { x: 0, y: 1 };
    // The horn line probe: the mouth and the PURE geometric screen aim
    // (angle-true like `across`), so the longest-line search is anchored on
    // geometry and never chases its own correction.
    const aimPlanarX = probeAimX / aspect;
    const aimNorm = Math.hypot(aimPlanarX, probeAimY);
    this.lineProbe = aimNorm > MIN_AXIS
      ? {
          mouth: { x: mouth.x, y: mouth.y, z: 0 },
          aim: { x: aimPlanarX / aimNorm, y: probeAimY / aimNorm },
          span: spanFraction,
          lengthSpans: TRUMPET_LENGTH_EAR_SPANS,
        }
      : null;
    this.stations = PIPE_STATION_FRACTIONS.map(fraction => {
      const along = length * fraction;
      const flare = fraction > FLARE_START;
      return {
        center: {
          x: (this.startWorld.x + dirX * along) / (VIEW_HEIGHT * aspect),
          y: (this.startWorld.y + dirY * along) / VIEW_HEIGHT,
          z: 0,
        },
        across,
        span: spanFraction,
        fraction,
        acrossSpans: flare ? PIPE_ACROSS_FLARE_SPANS : PIPE_ACROSS_TUBE_SPANS,
        alongSpans: PIPE_ALONG_SPANS,
        maxWidthSpans: flare
          ? PIPE_MAX_WIDTH_FLARE_SPANS : PIPE_MAX_WIDTH_TUBE_SPANS,
      };
    });
  }

  // Where the valve block sits in the image (scene convention), or null
  // while the trumpet is hidden or floating. The pixel press tracker
  // samples the video here: the fingertips of the valve hand rest ON the
  // caps, so the patch's travel along `press` IS fingertip travel — read
  // for the block as a whole, never per valve.
  valveBlockRegion(): ValveBlockRegion | null {
    return this.blockRegion;
  }

  // Where the pipe detector samples the image (scene convention, parallel
  // to PIPE_STATION_FRACTIONS), or null while the trumpet is hidden or
  // floating. The tracker reads a cross-tube profile at each and reports
  // the fit the next update applies.
  pipeStations(): PipeStation[] | null {
    return this.stations;
  }

  // Where the horn line detector searches the image (scene convention), or
  // null while the trumpet is hidden or floating — an unheld horn is not
  // being played, so there is no line to find. The tracker probes a fan of
  // rays from the mouth around this aim and reports the fit the next
  // update applies.
  hornLineProbe(): HornLineProbe | null {
    return this.lineProbe;
  }

  private clearTrails(): void {
    this.trailHistory = [[], [], []];
    this.trails.setEnabled(false);
  }

  // Forgets the settled shape, the face ruler, the pipe stations, and the
  // valve trails (camera stop).
  reset(): void {
    this.settledLength = 0;
    this.settledBell = 0;
    this.faceSpanMemory = 0;
    this.blockRegion = null;
    this.stations = null;
    this.lineProbe = null;
    this.clearTrails();
  }
}
