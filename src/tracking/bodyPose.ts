// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Scene-space body types and the single place MediaPipe's image coordinates
// are converted into them. There is deliberately NO hand or finger tracking
// in this app — a playing grip wrapped around an instrument is exactly what
// a hand tracker loses — so each arm is tracked from the body pose alone:
// SHOULDER, ELBOW, WRIST, and the PALM derived FROM THE ARM (its reach past
// the wrist along the forearm). MediaPipe image landmarks are normalized
// [0,1] with y DOWN and are NOT mirrored; the app shows a selfie view (the
// preview video is mirrored in CSS), so the x mirror happens here, once.
// Scene space is x right, y up, both centred in [-0.5, 0.5] across the
// mirrored camera view. This module stays dependency-free so the standalone
// checks can run it directly with synthetic frames.

export interface ScenePoint {
  x: number;
  y: number;
  z: number;
}

export type Side = 'left' | 'right';

export const ARM_POINT_KEYS = [
  'shoulder', 'elbow', 'wrist', 'palm',
] as const;

export interface ArmPose {
  side: Side;
  shoulder: ScenePoint;
  elbow: ScenePoint;
  wrist: ScenePoint;
  palm: ScenePoint;
  // True when the wrist landmark was actually SEEN this frame; false when
  // the wrist rides the remembered forearm offset (an instrument-obscured
  // hand). Consumers that need the hand genuinely IN VIEW check this
  // rather than mere tracked-ness.
  wristSeen?: boolean;
  // The tracker's confidence in the HAND this frame, in [0, 1]: the mean
  // visibility of the landmarks the palm came from — the wrist and both
  // hand edges when they were seen, the wrist alone under an extrapolated
  // palm — and 0 for a memory-ridden wrist (that hand cannot be seen).
  // Absent on predicted (coasted) poses: a prediction sees nothing.
  handConfidence?: number;
  timestampMs: number;
  // Set on poses predicted through a brief occlusion (see armCoasting.ts):
  // the tracker did not see this arm this frame. Consumers render these as
  // ghosts. Absent means tracked.
  coasted?: boolean;
}

// The tracked face: six canonical keypoints in the same scene convention as
// arm points, DERIVED from the Face Landmarker's mesh — right eye, left eye
// (the true IRIS centres), nose tip, mouth centre (the inner-lip midpoint),
// right ear, left ear (the face oval's ear-level edges, the old detector's
// tragions' counterparts, so the ear-span ruler keeps its meaning).
export const FACE_KEYPOINT_COUNT = 6;
export const FACE_RIGHT_EYE = 0;
export const FACE_LEFT_EYE = 1;
export const FACE_NOSE = 2;
export const FACE_MOUTH = 3;
export const FACE_RIGHT_EAR = 4;
export const FACE_LEFT_EAR = 5;

// The REAL outlines of the tracked face, traced from the face mesh: ordered
// closed rings in scene convention (the first point is not repeated), for
// the face drawing to lie exactly on the camera image.
export interface FaceContours {
  oval: ScenePoint[];
  rightEye: ScenePoint[];
  leftEye: ScenePoint[];
  // The lips come as rings (outer and inner).
  lips: ScenePoint[][];
}

export interface FacePose {
  keypoints: ScenePoint[];
  contours: FaceContours;
  mouth: ScenePoint;
  timestampMs: number;
}

export function toScenePoint(landmark: ScenePoint): ScenePoint {
  return { x: 0.5 - landmark.x, y: 0.5 - landmark.y, z: landmark.z };
}

// THE MOST CONFIDENT HAND THAT CAN BE SEEN: the pose with the highest
// handConfidence, skipping coasted predictions (they saw nothing this
// frame, however confident their stale score) and zero-confidence hands (a
// memory-ridden wrist is not a seen hand). Null when no hand qualifies.
export function mostConfidentHand(arms: readonly ArmPose[]): ArmPose | null {
  let best: ArmPose | null = null;
  for (const arm of arms) {
    if (arm.coasted === true) continue;
    const confidence = arm.handConfidence ?? 0;
    if (confidence <= 0) continue;
    if (!best || confidence > (best.handConfidence ?? 0)) best = arm;
  }
  return best;
}

// One smoothed point, with a timestamp-keyed exponential blend: the weight
// comes from the gap between consecutive frame timestamps, never the wall
// clock, so identical frame sequences smooth identically, and a long gap (a
// paused tab, a lost detection) resets instead of gliding.
export class PointSmoother {
  private previous: { point: ScenePoint; timestampMs: number } | null = null;

  constructor(
    private timeConstantMs = 80,
    private resetGapMs = 500,
  ) {}

  smooth(point: ScenePoint, timestampMs: number): ScenePoint {
    const last = this.previous;
    const gap = last ? timestampMs - last.timestampMs : Infinity;
    let result = point;
    if (last && gap > 0 && gap < this.resetGapMs) {
      const alpha = 1 - Math.exp(-gap / this.timeConstantMs);
      result = {
        x: last.point.x + (point.x - last.point.x) * alpha,
        y: last.point.y + (point.y - last.point.y) * alpha,
        z: last.point.z + (point.z - last.point.z) * alpha,
      };
    }
    this.previous = { point: result, timestampMs };
    return result;
  }

  forget(): void {
    this.previous = null;
  }
}

// Holds a point STILL through tracker jitter: the stabilized point follows
// the raw one on a slack rope — raw motion inside the slack radius does not
// move it at all, and larger motion drags it with at most the slack as lag.
// Hands gripping an instrument barely move, while their landmarks jitter
// more than the real hands do; this pins them without the lag a heavy
// exponential blend would add to real movement. The in-plane (x/y) rope and
// the DEPTH rope are SEPARATE: BlazePose z is several times noisier than
// x/y, and on a shared 3D rope the depth noise alone would consume the
// whole slack budget and let planar jitter straight through. Depth gets its
// own, wider slack. Timestamp-keyed with a gap reset, like the smoothers.
export class PointStabilizer {
  private previous: { point: ScenePoint; timestampMs: number } | null = null;
  private depthSlack: number;

  constructor(
    private slack = 0.01,
    depthSlack?: number,
    private resetGapMs = 500,
  ) {
    this.depthSlack = depthSlack ?? slack * 3;
  }

  stabilize(point: ScenePoint, timestampMs: number): ScenePoint {
    const last = this.previous;
    let result = point;
    if (last && timestampMs - last.timestampMs < this.resetGapMs) {
      const dx = point.x - last.point.x;
      const dy = point.y - last.point.y;
      const planar = Math.hypot(dx, dy);
      let x = last.point.x;
      let y = last.point.y;
      if (planar > this.slack) {
        const pull = (planar - this.slack) / planar;
        x += dx * pull;
        y += dy * pull;
      }
      const dz = point.z - last.point.z;
      let z = last.point.z;
      if (Math.abs(dz) > this.depthSlack) {
        z += dz - Math.sign(dz) * this.depthSlack;
      }
      result = { x, y, z };
    }
    this.previous = { point: result, timestampMs };
    return result;
  }

  forget(): void {
    this.previous = null;
  }
}

// Orders a face feature's connection list into closed rings, so no
// contour's landmark indices are ever hardcoded. The landmarker's static
// lists are DIRECTED EDGES, and not every feature is listed as one cycle:
// each eye and each lip ring come as TWO open arcs sharing their endpoints
// (upper and lower lid, upper and lower lip), which a directed walk would
// split — dropping one arc and leaving the other open. The walk is
// therefore UNDIRECTED, consuming each edge once: shared-endpoint arcs
// merge into one closed ring, while true cycles (the face oval, the iris
// rims) walk unchanged. Each ring is ordered edge-to-edge and closes back
// onto its first point (which is not repeated).
export const connectionRings = (
  connections: ReadonlyArray<{ start: number; end: number }>,
): number[][] => {
  const adjacency = new Map<number, number[]>();
  const add = (a: number, b: number): void => {
    const list = adjacency.get(a);
    if (list) list.push(b);
    else adjacency.set(a, [b]);
  };
  for (const edge of connections) {
    add(edge.start, edge.end);
    add(edge.end, edge.start);
  }
  const edgeKey = (a: number, b: number): string =>
    a <= b ? `${a}:${b}` : `${b}:${a}`;
  const used = new Set<string>();
  const visited = new Set<number>();
  const rings: number[][] = [];
  for (const edge of connections) {
    if (visited.has(edge.start)) continue;
    const ring: number[] = [];
    let node = edge.start;
    while (!visited.has(node)) {
      visited.add(node);
      ring.push(node);
      const neighbour = (adjacency.get(node) ?? [])
        .find(other => !used.has(edgeKey(node, other)));
      if (neighbour === undefined) break;
      used.add(edgeKey(node, neighbour));
      node = neighbour;
    }
    if (ring.length > 1) rings.push(ring);
  }
  return rings;
};

// THE FACE FRAME: eye-and-nose-anchored coordinates for the face points an
// instrument can cover — THE EYES AND THE NOSE are the features a horn at
// the lips never hides and the trackers hold most reliably, so FACE
// ORIENTATION NEVER REQUIRES THE MOUTH OR THE EARS. Origin at the eye
// midpoint, the first axis along the eye line, the second its perpendicular
// SIGNED TOWARD THE NOSE (+above is always face-down — the nose orients the
// frame, so no sign convention, latch, or deadband is needed), both scaled
// by the eye span — a seat expressed here survives the head turning,
// tilting, and scaling. Null when the eyes merge (a profile view) or the
// nose projects onto the eye line (an unorientable extreme pitch).
export interface HeadFrame {
  originX: number;
  originY: number;
  axisX: number;
  axisY: number;
  span: number;
}

// The least perpendicular nose offset (in eye spans) that still orients the
// frame: a real nose sits well over half a span below the eye line, so only
// an extreme pitch ever comes near this.
export const FACE_FRAME_MIN_NOSE_SPANS = 0.02;

export function faceFrame(
  rightEye: ScenePoint, leftEye: ScenePoint, nose: ScenePoint,
): HeadFrame | null {
  const dx = leftEye.x - rightEye.x;
  const dy = leftEye.y - rightEye.y;
  const span = Math.hypot(dx, dy);
  if (span < 1e-6) return null;
  const originX = (rightEye.x + leftEye.x) / 2;
  const originY = (rightEye.y + leftEye.y) / 2;
  let axisX = dx / span;
  let axisY = dy / span;
  // The nose's perpendicular offset in the unflipped frame decides the
  // sign: +above must point from the eye line toward the nose (face-down).
  const noseAbove =
    -(nose.x - originX) * axisY + (nose.y - originY) * axisX;
  if (Math.abs(noseAbove) < span * FACE_FRAME_MIN_NOSE_SPANS) return null;
  if (noseAbove < 0) {
    axisX = -axisX;
    axisY = -axisY;
  }
  return { originX, originY, axisX, axisY, span };
}

// A point's SEAT in the head frame — ear-span units along the ear line and
// its perpendicular — and the seat placed back into scene space.
export interface HeadSeat {
  along: number;
  above: number;
}

export function toHeadSeat(frame: HeadFrame, point: ScenePoint): HeadSeat {
  const px = point.x - frame.originX;
  const py = point.y - frame.originY;
  return {
    along: (px * frame.axisX + py * frame.axisY) / frame.span,
    above: (-px * frame.axisY + py * frame.axisX) / frame.span,
  };
}

export function fromHeadSeat(
  frame: HeadFrame, seat: HeadSeat, z: number,
): ScenePoint {
  return {
    x: frame.originX + (seat.along * frame.axisX - seat.above * frame.axisY) *
      frame.span,
    y: frame.originY + (seat.along * frame.axisY + seat.above * frame.axisX) *
      frame.span,
    z,
  };
}

// THE MOUTH CALCULATED FROM THE EYES AND THE NOSE: anatomically, the
// nose-tip→mouth drop is a fixed fraction of the eye-line→nose-tip drop, so
// the canonical mouth is the nose's seat with its drop below the eye line
// scaled by this factor — the along-offset preserved (a turned head's nose
// swings farther sideways than the lip column under it). The factor is the
// PROJECTED proportion under a real webcam: the nose TIP rides well above
// the nose's base, and a typical camera looks slightly up at the face —
// both shrink the projected eye→nose drop relative to the in-plane
// eye→mouth drop, so the ratio runs higher than ruler anthropometry
// suggests. No mouth measurement is ever needed: the eyes and the nose
// place it, and the seat memory refines the placement per face while the
// lips are seen clear.
export const NOMINAL_MOUTH_NOSE_FACTOR = 1.8;

export function nominalMouth(frame: HeadFrame, nose: ScenePoint): ScenePoint {
  const seat = toHeadSeat(frame, nose);
  return fromHeadSeat(frame, {
    along: seat.along,
    above: seat.above * NOMINAL_MOUTH_NOSE_FACTOR,
  }, nose.z);
}

// SEAT MEMORY for the face points a held instrument covers: while a point
// is CLEAR, learn() blends its head-frame seat slowly and passes the live
// measurement through; while it is OCCLUDED (a mouthpiece on the lips),
// place() returns the remembered seat in the CURRENT head frame — the point
// rides the head, which the upper face keeps tracking reliably, instead of
// wobbling with the occluder. A point never seen clear passes through
// unchanged.
export class HeadSeatMemory {
  private seats = new Map<string, HeadSeat>();

  constructor(private blend = 0.2) {}

  learn(key: string, frame: HeadFrame, point: ScenePoint): ScenePoint {
    const seat = toHeadSeat(frame, point);
    const held = this.seats.get(key);
    if (held) {
      held.along += (seat.along - held.along) * this.blend;
      held.above += (seat.above - held.above) * this.blend;
    } else {
      this.seats.set(key, seat);
    }
    return point;
  }

  place(key: string, frame: HeadFrame, point: ScenePoint): ScenePoint {
    const held = this.seats.get(key);
    return held ? fromHeadSeat(frame, held, point.z) : point;
  }

  // Whether a seat was ever learned: callers with a better prior than the
  // live point (the nose-derived nominal mouth) check before place().
  has(key: string): boolean {
    return this.seats.has(key);
  }

  forget(): void {
    this.seats.clear();
  }
}

// Per-side smoothing of a whole arm, with the same timestamp-keyed blend.
export class ArmSmoother {
  private previous = new Map<Side, ArmPose>();

  constructor(
    private timeConstantMs = 60,
    private resetGapMs = 500,
  ) {}

  smooth(pose: ArmPose): ArmPose {
    const last = this.previous.get(pose.side);
    const gap = last ? pose.timestampMs - last.timestampMs : Infinity;
    let result = pose;
    if (last && gap > 0 && gap < this.resetGapMs) {
      const alpha = 1 - Math.exp(-gap / this.timeConstantMs);
      const blend = (point: ScenePoint, prior: ScenePoint): ScenePoint => ({
        x: prior.x + (point.x - prior.x) * alpha,
        y: prior.y + (point.y - prior.y) * alpha,
        z: prior.z + (point.z - prior.z) * alpha,
      });
      result = {
        ...pose,
        shoulder: blend(pose.shoulder, last.shoulder),
        elbow: blend(pose.elbow, last.elbow),
        wrist: blend(pose.wrist, last.wrist),
        palm: blend(pose.palm, last.palm),
      };
    }
    this.previous.set(pose.side, result);
    return result;
  }

  forget(): void {
    this.previous.clear();
  }
}
