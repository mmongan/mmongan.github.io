// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tracks THE TRUMPET the player holds — GEOMETRICALLY, from the tracked
// body alone — and DRAWS ONLY ITS BELL: the schematic gold trumpet
// rendering (tube, valve caps, trails, rests) was deliberately removed
// (the detection overlay on the camera preview, src/ui/poseOverlay.ts, is
// where the full detected instrument shows), and the one drawn part is the
// BELL — a gold rim ring in the plane perpendicular to the horn's axis
// (under the orthographic camera it projects like a real rim seen from the
// side) with flare spokes joining it to the tube — placed at the DETECTED
// bell (the fit's measured center and width) when the detector confirmed
// one, at the fixed length with the nominal radius otherwise, and drawn
// ONLY while the horn is HELD and the LINE CONFIRMS it (an unconfirmed
// horn draws nothing, but keeps its sample regions so detection can
// reacquire). Everything else this module keeps is the tracked geometry
// every pixel measurement anchors on. The MOUTHPIECE IS CONNECTED TO THE
// MOUTH while held (a real trumpet
// or an AIR TRUMPET held like one: the horn starts AT the lips and runs
// its fixed 24-inch length along the aim, the valve block landing at its
// fraction along the horn, at the hands when held naturally), AIMED AT THE
// LIFTED GRIP — the grip is the LEFT PALM, the hand that holds a trumpet's
// valve casing, and the gripped tube point is LIFTED above the palm across
// the horn so the gripping hand never covers the valve buttons or their
// sampled image regions — and the aim finally ROTATES ONTO THE DETECTED
// HORN LINE (src/tracking/hornLineTracker.ts), bounded: geometry stays the
// anchor, the image only refines it. The scene has no absolute units, so
// the face is the real-world ruler (an ear-to-ear span is ~14 cm); the
// ruler keeps the recent MAXIMUM span (head yaw only shrinks the apparent
// span) and adapts down slowly; the length SETTLES with a slow blend so
// the tracked trumpet keeps one shape. Aiming at the camera FLATTENS the
// depth tilt (never shortens; the on-screen aim is preserved) so the far
// end keeps a clearance in front of the view. A missing grip, a grip
// beyond holdable reach of the mouth (a lowered hand), or a degenerate
// axis is NOT a hold: there are no sample regions at all. Each update
// places the VALVE BLOCK region the press tracker samples
// (src/tracking/valveButtonTracker.ts) — riding the line-CORRECTED aim, so
// press detection samples the real caps row — and the HORN LINE probe,
// which always carries the PURE geometric aim, so the line search never
// chases its own correction.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { FacePose, ScenePoint } from '../tracking/bodyPose';
import { FACE_LEFT_EAR, FACE_RIGHT_EAR } from '../tracking/bodyPose';
import { NEAREST_Z, VIEW_HEIGHT, landmarkToWorld } from './armVisualization';

export const MIN_AXIS = 1e-4;

// Real-world proportions against the ~14 cm ear-to-ear span.
const TRUMPET_LENGTH_EAR_SPANS = 4.4; // 24 inches
const FALLBACK_FACE_SPAN_FRACTION = 0.15;
// Where the valves sit along the trumpet, as fractions of its length.
const VALVE_FRACTIONS: readonly number[] = [0.42, 0.48, 0.54];
// The hand holds the casing from BELOW the tube: the gripped tube point
// sits this far above the palm, across the horn toward the buttons' side,
// so the gripping hand stays clear of the valve buttons (and of the image
// regions the press tracker samples above the tube).
const GRIP_LIFT_EAR_SPANS = 0.55;
// A grip farther than this from the mouth is not HOLDING the horn (a
// lowered hand, say): an unheld horn places no sample regions.
const MAX_HOLD_EAR_SPANS = 3.2;
// The valve caps row rides this far across the tube (a released cap's
// height): where the block region samples the buttons and fingertips.
const VALVE_HEIGHT_EAR_SPANS = 0.3;
const VALVE_UP = 0.7;
// The valve block region reaches this far past the outer valves along the
// horn (ear spans), so the whole caps row with its fingertips is covered.
const VALVE_BLOCK_PAD_SPANS = 0.3;
// Stability: the size settles slowly; the ruler only drifts down slowly.
const SIZE_BLEND = 0.02;
const SPAN_ADAPT = 0.005;
// The horn's far end keeps this much depth clearance in front of the
// camera — the same nearest plane every tracked point is held behind.
const FAR_END_MIN_Z = NEAREST_Z;
// The detected HORN LINE may rotate the screen aim at most this far off the
// geometric mouth→grip aim (radians) — the image steers the horn onto the
// real instrument, it never takes it away from the player's hands.
const MAX_LINE_TILT_RADIANS = 0.45;
// THE DRAWN BELL: the rim ring's nominal radius (used while the line is
// seen but no bell was measured; a measured bell takes the fit's width),
// the flare's length along the axis from throat to rim, and the line-work
// resolution. The gold matches the detection overlay's.
const BELL_RADIUS_EAR_SPANS = 0.35;
const BELL_FLARE_SPANS = 0.9;
const BELL_RING_SEGMENTS = 24;
const BELL_FLARE_LINES = 4;
const BELL_COLOR = '#d9a441';

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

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

// Where the HORN LINE detector (src/tracking/hornLineTracker.ts) searches
// the image for the LONGEST STRAIGHT LINE CONNECTED TO THE MOUTH — the
// trumpet being played: the tracked MOUTH (scene convention), the LIFTED
// GRIP (the horn is CONNECTED TO THE LEFT HAND, so a line that misses the
// gripping hand is not the horn), the PURE GEOMETRIC aim as a unit screen
// direction (angle-true: x is a width fraction; never the line-corrected
// aim, so the search cannot chase its own correction), the ear-span ruler
// as a frame-height fraction, and how far along the horn to search (ear
// spans). Only a HELD horn is being played, so only a held horn probes.
export interface HornLineProbe {
  mouth: ScenePoint;
  grip: ScenePoint;
  aim: { x: number; y: number };
  span: number;
  lengthSpans: number;
}

// One detected TUBE of the trumpet's parallel bundle (a trumpet is not one
// line but several: the leadpipe from the lips, the tuning-slide return,
// the bell tube), measured by the horn line detector along the tracked
// line: where the tube's supported run starts and ends ALONG the line and
// its offsets ACROSS it at those ends (the robust line through its
// stations' measured offsets), all in ear spans.
export interface HornTube {
  startSpans: number;
  startOffsetSpans: number;
  endSpans: number;
  endOffsetSpans: number;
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
  // The BELL, when its ellipse was measured at the line's far end this
  // frame: its distance from the mouth ALONG the tracked line, its center's
  // offset ACROSS the line, and its measured width — the ellipse/circle's
  // diameter — all in ear spans. Absent or false when no bell was seen.
  bellSeen?: boolean;
  bellAlongSpans?: number;
  bellOffsetSpans?: number;
  bellWidthSpans?: number;
  // The TUBES measured across the tracked line this frame — the trumpet's
  // parallel bundle emanating from the mouth, the leadpipe among them — a
  // per-frame measurement like the bell: absent or empty while the line
  // was merely held, for the overlay to show while present.
  tubes?: readonly HornTube[];
}

export class TrumpetVisualization {
  private mouthWorld = new Vector3();
  private gripWorld = new Vector3();
  private earWorldA = new Vector3();
  private earWorldB = new Vector3();
  private settledLength = 0;
  private faceSpanMemory = 0;
  private blockRegion: ValveBlockRegion | null = null;
  private lineProbe: HornLineProbe | null = null;
  // THE DRAWN BELL: one gold line system — the rim ring (a closed polyline)
  // plus the flare spokes — created once and reposed per frame.
  private bell: LinesMesh;
  private bellLines: Vector3[][];

  constructor(private scene: Scene) {
    this.bellLines = [
      Array.from({ length: BELL_RING_SEGMENTS + 1 }, () => new Vector3()),
      ...Array.from({ length: BELL_FLARE_LINES },
        () => [new Vector3(), new Vector3()]),
    ];
    this.bell = CreateLineSystem('trumpet-bell', {
      lines: this.bellLines, updatable: true,
    }, scene);
    this.bell.color = Color3.FromHexString(BELL_COLOR);
    this.bell.isPickable = false;
    this.bell.setEnabled(false);
  }

  // `mouth` anchors and scales the horn (scene convention); without it
  // nothing is tracked. A `grip` — the LEFT PALM — within holdable reach
  // HOLDS the horn (the lifted valve casing riding the hand); an unheld
  // horn places no sample regions. `face` gives the real-world ruler.
  // `line` is the horn line detector's report: the LONGEST STRAIGHT LINE
  // connected to the mouth is the trumpet being played, and a seen line
  // rotates the screen aim onto it (bounded); null keeps the geometric aim.
  update(
    mouth: ScenePoint | null, grip: ScenePoint | null,
    face: FacePose | null, aspect: number,
    line: HornLineFit | null = null,
  ): void {
    if (!mouth) {
      this.blockRegion = null;
      this.lineProbe = null;
      this.bell.setEnabled(false);
      return;
    }
    landmarkToWorld(mouth, aspect, this.mouthWorld);
    if (grip) landmarkToWorld(grip, aspect, this.gripWorld);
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
    // The settled, stable length against the face ruler.
    const targetLength = span * TRUMPET_LENGTH_EAR_SPANS;
    this.settledLength = this.settledLength > 0
      ? lerp(this.settledLength, targetLength, SIZE_BLEND) : targetLength;
    const length = this.settledLength;
    // HELD when the grip sits within holdable reach of the mouth: the axis
    // runs mouth toward the lifted grip, rotated onto the detected horn
    // line, depth-flattened at the camera bound (screen aim preserved).
    // Otherwise (no grip, a lowered hand, a grip on the mouth) the horn is
    // NOT HELD: there are no sample regions.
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
        const limitZ = (FAR_END_MIN_Z - this.mouthWorld.z) / length;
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
    if (!held) {
      this.blockRegion = null;
      this.lineProbe = null;
      this.bell.setEnabled(false);
      return;
    }
    // Across the horn, in the view plane. THE MOUTHPIECE CONNECTS TO THE
    // MOUTH while playing: the horn starts AT the lips (mouthWorld) and
    // runs its fixed length along the aim.
    const planar = Math.hypot(dirX, dirY);
    let perpX = 0;
    let perpY = 1;
    if (planar > MIN_AXIS) {
      perpX = -dirY / planar;
      perpY = dirX / planar;
    }
    // The sample regions for the pixel trackers, in scene convention
    // (world → scene is the inverse of landmarkToWorld; image depth never
    // moves a point's x/y here).
    const spanFraction = span / VIEW_HEIGHT;
    const pressPlanarX = -perpX / aspect;
    const pressNorm = Math.hypot(pressPlanarX, perpY);
    const press = pressNorm > MIN_AXIS
      ? { x: pressPlanarX / pressNorm, y: -perpY / pressNorm }
      : { x: 0, y: -1 };
    // The VALVE BLOCK region: one region over all the caps at mid-block,
    // reaching past the outer valves along the horn — on the line-corrected
    // aim, so the press tracker samples the real caps row.
    const firstFraction = VALVE_FRACTIONS[0] ?? 0.42;
    const lastFraction = VALVE_FRACTIONS[VALVE_FRACTIONS.length - 1] ?? 0.54;
    const blockAlong = (length * (firstFraction + lastFraction)) / 2;
    const blockAcross = span * VALVE_HEIGHT_EAR_SPANS * VALVE_UP;
    this.blockRegion = {
      center: {
        x: (this.mouthWorld.x + dirX * blockAlong + perpX * blockAcross) /
          (VIEW_HEIGHT * aspect),
        y: (this.mouthWorld.y + dirY * blockAlong + perpY * blockAcross) /
          VIEW_HEIGHT,
        z: 0,
      },
      press,
      span: spanFraction,
      alongSpans: (length * (lastFraction - firstFraction)) / span +
        2 * VALVE_BLOCK_PAD_SPANS,
    };
    // The horn line probe: the mouth, the LIFTED GRIP (the horn is
    // connected to the left hand — the detector refuses lines that miss
    // it), and the PURE geometric screen aim (angle-true like `press`), so
    // the longest-line search is anchored on geometry and never chases its
    // own correction.
    const aimPlanarX = probeAimX / aspect;
    const aimNorm = Math.hypot(aimPlanarX, probeAimY);
    this.lineProbe = aimNorm > MIN_AXIS
      ? {
          mouth: { x: mouth.x, y: mouth.y, z: 0 },
          grip: {
            x: this.gripWorld.x / (VIEW_HEIGHT * aspect),
            y: this.gripWorld.y / VIEW_HEIGHT,
            z: 0,
          },
          aim: { x: aimPlanarX / aimNorm, y: probeAimY / aimNorm },
          span: spanFraction,
          lengthSpans: TRUMPET_LENGTH_EAR_SPANS,
        }
      : null;
    this.drawBell(line, dirX, dirY, dirZ, span, length);
  }

  // THE DRAWN BELL: gold line work on the line-corrected aim — the rim RING
  // in the plane perpendicular to the horn's axis (the orthographic camera
  // sees it like a real rim: edge-on for a sideways horn, opening as the
  // horn turns toward the camera) plus FLARE spokes from the tube's throat
  // to the rim. The rim sits at the MEASURED bell — the fit's center along
  // and across the line and its measured width — when the detector
  // confirmed one, and at the trumpet's fixed length with the nominal
  // radius otherwise. Drawn only while the LINE CONFIRMS the held horn.
  private drawBell(
    line: HornLineFit | null, dirX: number, dirY: number, dirZ: number,
    span: number, length: number,
  ): void {
    if (!line?.seen) {
      this.bell.setEnabled(false);
      return;
    }
    const measured = line.bellSeen === true &&
      (line.bellAlongSpans ?? 0) > 0 && (line.bellWidthSpans ?? 0) > 0;
    const radius = (measured ? (line.bellWidthSpans ?? 0) / 2
      : BELL_RADIUS_EAR_SPANS) * span;
    const planar = Math.hypot(dirX, dirY);
    if (planar < MIN_AXIS || radius < MIN_AXIS) {
      this.bell.setEnabled(false);
      return;
    }
    // The measured along distance is an IMAGE measurement (the detector's
    // stations march across the screen), so the 3D advance divides by the
    // aim's planar fraction: the drawn center then projects exactly onto
    // the measured image bell at any depth tilt. The nominal path advances
    // the true 3D length — a camera-aimed horn genuinely foreshortens.
    const along = measured
      ? (line.bellAlongSpans ?? 0) * span / planar : length;
    const offset = measured ? (line.bellOffsetSpans ?? 0) * span : 0;
    // The rim ring's plane: u across the horn in the view plane (the
    // measured bell's offset is across the IMAGE line, so it rides u), and
    // v = dir × u completing the axis-perpendicular basis (unit, since dir
    // and u are orthonormal), mostly depth for an in-plane horn.
    const ux = -dirY / planar;
    const uy = dirX / planar;
    const vx = -dirZ * (dirX / planar);
    const vy = -dirZ * (dirY / planar);
    const vz = planar;
    const cx = this.mouthWorld.x + dirX * along + ux * offset;
    const cy = this.mouthWorld.y + dirY * along + uy * offset;
    const cz = this.mouthWorld.z + dirZ * along;
    const ring = this.bellLines[0] ?? [];
    for (let segment = 0; segment < ring.length; segment++) {
      const theta = (segment / BELL_RING_SEGMENTS) * Math.PI * 2;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      ring[segment]?.set(
        cx + (cos * ux + sin * vx) * radius,
        cy + (cos * uy + sin * vy) * radius,
        Math.max(cz + sin * vz * radius, NEAREST_Z));
    }
    // The flare: spokes from the throat (on the axis, a flare length back
    // toward the mouth) out to evenly spaced rim points.
    const flare = BELL_FLARE_SPANS * span;
    const tx = cx - dirX * flare;
    const ty = cy - dirY * flare;
    const tz = Math.max(cz - dirZ * flare, NEAREST_Z);
    for (let spoke = 0; spoke < BELL_FLARE_LINES; spoke++) {
      const points = this.bellLines[spoke + 1];
      const theta = (spoke / BELL_FLARE_LINES) * Math.PI * 2;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      points?.[0]?.set(tx, ty, tz);
      points?.[1]?.set(
        cx + (cos * ux + sin * vx) * radius,
        cy + (cos * uy + sin * vy) * radius,
        Math.max(cz + sin * vz * radius, NEAREST_Z));
    }
    CreateLineSystem(this.bell.name, {
      lines: this.bellLines, instance: this.bell,
    }, this.scene);
    this.bell.setEnabled(true);
  }

  // Where the valve block sits in the image (scene convention), or null
  // while the horn is not held. The pixel press tracker samples the video
  // here: the fingertips of the valve hand rest ON the caps, so the patch's
  // travel along `press` IS fingertip travel — read for the block as a
  // whole, never per valve.
  valveBlockRegion(): ValveBlockRegion | null {
    return this.blockRegion;
  }

  // Where the horn line detector searches the image (scene convention), or
  // null while the horn is not held — an unheld horn is not being played,
  // so there is no line to find. The tracker probes a fan of rays from the
  // mouth around this aim and reports the fit the next update applies.
  hornLineProbe(): HornLineProbe | null {
    return this.lineProbe;
  }

  // Forgets the settled shape, the face ruler, and the sample regions, and
  // hides the drawn bell (camera stop).
  reset(): void {
    this.settledLength = 0;
    this.faceSpanMemory = 0;
    this.blockRegion = null;
    this.lineProbe = null;
    this.bell.setEnabled(false);
  }
}
