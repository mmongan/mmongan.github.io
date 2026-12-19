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
  // Observed hand edges for aiming the crop, independent of the refitted arm.
  valveGrip?: ValveGrip;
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

export interface FacePose {
  keypoints: ScenePoint[];
  mouth: ScenePoint;
  timestampMs: number;
}

export function toScenePoint(landmark: ScenePoint): ScenePoint {
  return { x: 0.5 - landmark.x, y: 0.5 - landmark.y, z: landmark.z };
}

// THE AIM HAND: the GRIPPING HAND at the instrument's far end — the hand
// the valve crop centres on. Among the hands that can be SEEN this frame
// (never a coasted prediction, which saw nothing however confident its
// stale score, and never a zero- or un-scored hand, a memory-ridden
// wrist) and that sit FAR ENOUGH FROM THE FACE (at least
// AIM_HAND_MIN_EAR_SPANS from the mouth on the EAR RULER — an adult
// ear-to-ear span is about 5.5 inches, so the floor is about 12 inches; a
// hand nearer the face than that is a grip steadying the mouthpiece or a
// hand at the chin, not the instrument's far end), the one whose palm
// sits CLOSEST to the mouth in the aspect-corrected image plane; an exact
// distance tie breaks toward the higher confidence. Null when no hand
// qualifies, or when the face has no usable ear span to measure the floor
// with.
export const AIM_HAND_MIN_EAR_SPANS = 12 / 5.5;

export function aimHand(
  face: FacePose, arms: readonly ArmPose[], aspect: number,
): ArmPose | null {
  const rightEar = face.keypoints[FACE_RIGHT_EAR];
  const leftEar = face.keypoints[FACE_LEFT_EAR];
  if (!rightEar || !leftEar) return null;
  const earSpan = Math.hypot(
    (rightEar.x - leftEar.x) * aspect, rightEar.y - leftEar.y);
  const minDistance = AIM_HAND_MIN_EAR_SPANS * earSpan;
  if (!(minDistance > 0)) return null;
  let best: ArmPose | null = null;
  let bestDistance = Infinity;
  for (const arm of arms) {
    if (arm.coasted === true || (arm.handConfidence ?? 0) <= 0) continue;
    const distance = Math.hypot(
      (arm.palm.x - face.mouth.x) * aspect, arm.palm.y - face.mouth.y);
    if (distance < minDistance) continue;
    if (distance < bestDistance || (distance === bestDistance &&
        (arm.handConfidence ?? 0) > (best?.handConfidence ?? 0))) {
      best = arm;
      bestDistance = distance;
    }
  }
  return best;
}

// The valve crop uses measured hand edges, not the arm skeleton's palm:
// bending the wrist moves the fingers off the forearm's projected line.
export const VALVE_HAND_MIN_CONFIDENCE = 0.6;
export const VALVE_HAND_MIN_EAR_SPANS = 5 / 5.5;
export const VALVE_HAND_MAX_EAR_SPANS = 16 / 5.5;

interface ValveGrip {
  x: number;
  y: number;
  weight: number;
  index?: ScenePoint;
  pinky?: ScenePoint;
}

export function observedValveGrip(
  index: (ScenePoint & { visibility?: number }) | undefined,
  pinky: (ScenePoint & { visibility?: number }) | undefined,
): ValveGrip | undefined {
  let x = 0;
  let y = 0;
  let weight = 0;
  for (const edge of [index, pinky]) {
    if (!edge || (edge.visibility ?? 1) < VALVE_HAND_MIN_CONFIDENCE) continue;
    const confidence = edge.visibility ?? 1;
    const point = toScenePoint(edge);
    x += point.x * confidence;
    y += point.y * confidence;
    weight += confidence;
  }
  let indexPoint: ScenePoint | undefined;
  let pinkyPoint: ScenePoint | undefined;
  if (index && (index.visibility ?? 1) >= VALVE_HAND_MIN_CONFIDENCE) {
    indexPoint = toScenePoint(index);
  }
  if (pinky && (pinky.visibility ?? 1) >= VALVE_HAND_MIN_CONFIDENCE) {
    pinkyPoint = toScenePoint(pinky);
  }
  // One visible edge is evidence, but carries less weight than a pair.
  return weight > 0
    ? { x: x / weight, y: y / weight, weight: weight / 2,
        index: indexPoint, pinky: pinkyPoint }
    : undefined;
}

export function valveHeadSpan(face: FacePose, aspect: number): number {
  const rightEar = face.keypoints[FACE_RIGHT_EAR];
  const leftEar = face.keypoints[FACE_LEFT_EAR];
  if (!rightEar || !leftEar) return 0;
  const across = Math.hypot(
    (rightEar.x - leftEar.x) * aspect, rightEar.y - leftEar.y);
  const nose = face.keypoints[FACE_NOSE];
  if (!nose) return across;
  // As the ears overlap in profile, the nose-to-ear baseline turns into
  // view. Use it as a lower bound, not an extra length on a frontal head.
  return Math.max(across, Math.hypot(
    (nose.x - (rightEar.x + leftEar.x) / 2) * aspect,
    nose.y - (rightEar.y + leftEar.y) / 2));
}

export function valveCandidates(
  face: FacePose, arms: readonly ArmPose[], aspect: number,
  span = valveHeadSpan(face, aspect),
): (ArmPose & { valveGrip: ValveGrip })[] {
  if (!(span > 0)) return [];
  return arms.filter((arm): arm is ArmPose & { valveGrip: ValveGrip } => {
    if (arm.coasted === true || arm.wristSeen !== true ||
        !arm.valveGrip || (arm.handConfidence ?? 0) < VALVE_HAND_MIN_CONFIDENCE) return false;
    const distance = Math.hypot((arm.valveGrip.x - face.mouth.x) * aspect,
      arm.valveGrip.y - face.mouth.y);
    return distance >= VALVE_HAND_MIN_EAR_SPANS * span &&
      distance <= VALVE_HAND_MAX_EAR_SPANS * span;
  });
}

// THE FACING DIRECTION — where the face points: recovered from the RIGID
// HEAD GEOMETRY of five pose landmarks (two ears, two eyes, the nose
// tip), none of which a horn covers and none of which a profile loses
// (the pose model fits the whole head, so the far side of a side view
// still lands on it). The skull is symmetric about its midline plane, so
// the EYE PAIR runs parallel to the EAR AXIS — averaging the two
// per-model-unit pairs halves landmark jitter (the ears, often under
// hair, are the pose model's shakiest face points) without bending the
// axis — and the NOSE TIP and the EYE MIDPOINT both stand on the
// perpendicular plane through the ear midpoint: the nose FORWARD of the
// ear axis and BELOW it (on a level head the tip hangs well under the
// tragion line — reading that anatomical drop as head pitch was the old
// design's constant downward bias), the eye midpoint forward on the
// level. Under the orthographic view the fused lateral axis and the
// fused forward probe (each per MODEL unit) are two columns of ONE
// SCALED ROTATION, and the classic weak-perspective pose recovery
// returns the head's true image scale exactly: s² = (u + v +
// √((u − v)² + 4w²)) / 2 (u, v the squared column lengths, w their dot
// product — the larger root of (s² − u)(s² − v) = w², so s² ≥ max(u, v)
// and the foreshortening never overshoots unit). The recovered probe
// axis hangs a KNOWN fixed angle below the true facing (half the nose
// probe's droop — the eye probe runs level and the fused probe bisects),
// so the delivered facing is the probe rotated about the recovered ear
// axis by the deliberate downward pitch LESS that droop. EXACT under any
// yaw, pitch, and ROLL — no screen axis or eye line is assumed, and a
// full profile keeps its facing — then held under the NEVER-UP CEILING
// (see NORMAL_PITCH_DOWN_RADIANS). Null only on a missing landmark or a
// face collapsed to a point.
//
// THE RIGID HEAD TEMPLATE on the ear ruler (adult means: bitragion
// breadth about 14.5 cm): the nose tip stands about 8 cm toward the face
// and about 3.6 cm BELOW the ear axis (tragion-to-pronasale is about
// 11.5 cm, half the ear span of it lateral); the eye centres sit about
// 6.3 cm apart, about 6.5 cm forward of the ear axis on its level. Only
// the foreshortening and the fixed pitch correction lean on these — the
// projected facing's direction comes straight from the measured image
// offsets.
export const NOSE_FORWARD_EAR_SPANS = 0.55;
export const NOSE_DROP_EAR_SPANS = 0.25;
export const EYE_SPAN_EAR_SPANS = 0.43;
export const EYE_FORWARD_EAR_SPANS = 0.45;
// Derived: the nose probe's reach, and the FUSED probe's droop below the
// true facing — the mean of the unit nose and eye probes is their
// bisector (half the nose probe's droop) at the cosine of the half-angle.
const NOSE_REACH_EAR_SPANS =
  Math.hypot(NOSE_FORWARD_EAR_SPANS, NOSE_DROP_EAR_SPANS);
const PROBE_DROOP_RADIANS =
  Math.atan2(NOSE_DROP_EAR_SPANS, NOSE_FORWARD_EAR_SPANS) / 2;
const PROBE_SCALE = Math.cos(PROBE_DROOP_RADIANS);
// The delivered facing is pitched toward the CHIN by this fixed angle
// below the TRUE (level) facing: a horn leaves the embouchure pointing
// markedly down, so the default aim sits 15 degrees below level, close
// enough to a real lead pipe that the tube follower's fan reaches it.
// Head-relative (about the recovered ear axis, toward the chin — not
// screen-down), so the pitch rides every turn, tilt, and roll of the
// head. It never limits azimuth: the facing follows the nose around the
// full circle, this is only the head-relative pitch component. The same
// angle is also the NEVER-UP CEILING: the delivered facing is clamped
// under a screen-relative ceiling this far below the horizontal, keeping
// its horizontal pointing and unit length — a playing face always points
// a little down, but a webcam above the face (or the pose model's rough
// landmarks) reads a neutral head as tilted up, and an above-level facing
// flips the drawn line and aims the valve window at the ceiling.
export const NORMAL_PITCH_DOWN_RADIANS = (15 * Math.PI) / 180;

// The shared eye-and-nose measurement under faceNormal and lipColumnDown:
// the aspect-corrected eye span, the nose's offset from the eye midpoint,
// and the face-down direction (the eye line's perpendicular signed toward
// the nose). Null on a degenerate eye span or a nose on the eye line.
interface EyeNoseFrame {
  span: number;
  noseX: number;
  noseY: number;
  downX: number;
  downY: number;
}

function eyeNoseFrame(face: FacePose, aspect: number): EyeNoseFrame | null {
  const rightEye = face.keypoints[FACE_RIGHT_EYE];
  const leftEye = face.keypoints[FACE_LEFT_EYE];
  const nose = face.keypoints[FACE_NOSE];
  if (!rightEye || !leftEye || !nose) return null;
  const ex = (leftEye.x - rightEye.x) * aspect;
  const ey = leftEye.y - rightEye.y;
  const span = Math.hypot(ex, ey);
  if (span < 1e-6) return null;
  const midX = ((leftEye.x + rightEye.x) / 2) * aspect;
  const midY = (leftEye.y + rightEye.y) / 2;
  let downX = -ey / span;
  let downY = ex / span;
  const noseX = nose.x * aspect - midX;
  const noseY = nose.y - midY;
  const drop = noseX * downX + noseY * downY;
  if (Math.abs(drop) < span * FACE_FRAME_MIN_NOSE_SPANS) return null;
  if (drop < 0) {
    downX = -downX;
    downY = -downY;
  }
  return { span, noseX, noseY, downX, downY };
}

// THE LIP COLUMN's direction: the face-down unit vector, in
// aspect-corrected scene axes, along which an embouchure must sit on the
// lips. The lead-pipe scan seeks the exact mouthpiece contact along it.
// Null on a degenerate face (no eye span, or the nose on the eye line).
export function lipColumnDown(
  face: FacePose, aspect: number,
): { x: number; y: number } | null {
  const frame = eyeNoseFrame(face, aspect);
  return frame ? { x: frame.downX, y: frame.downY } : null;
}

// The arm intersection is the crossing of the two extended forearm lines
// (elbow -> palm). It is computed from ArmPose scene points, never from
// instrument pixels or the mouth. If the arms are parallel or both lines
// have no usable crossing, the face normal keeps its own plane estimate.
export function armIntersectionPoint(
  arms: readonly ArmPose[],
): ScenePoint | null {
  const left = arms.find(arm => arm.side === 'left');
  const right = arms.find(arm => arm.side === 'right');
  if (!left || !right || left.coasted || right.coasted) return null;
  const ax = left.palm.x - left.elbow.x;
  const ay = left.palm.y - left.elbow.y;
  const bx = right.palm.x - right.elbow.x;
  const by = right.palm.y - right.elbow.y;
  const denominator = ax * by - ay * bx;
  if (!(Math.abs(denominator) > 0.02)) return null;
  const cx = right.elbow.x - left.elbow.x;
  const cy = right.elbow.y - left.elbow.y;
  const t = (cx * by - cy * bx) / denominator;
  const u = (cx * ay - cy * ax) / denominator;
  if (!Number.isFinite(t) || !Number.isFinite(u)) return null;
  const leftX = left.elbow.x + ax * t;
  const leftY = left.elbow.y + ay * t;
  const rightX = right.elbow.x + bx * u;
  const rightY = right.elbow.y + by * u;
  const x = (leftX + rightX) / 2;
  const y = (leftY + rightY) / 2;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y, z: (left.elbow.z + left.palm.z +
    right.elbow.z + right.palm.z) / 4 };
}

export function faceNormal(
  face: FacePose,
  aspect: number,
): ScenePoint | null {
  const rightEar = face.keypoints[FACE_RIGHT_EAR];
  const leftEar = face.keypoints[FACE_LEFT_EAR];
  const rightEye = face.keypoints[FACE_RIGHT_EYE];
  const leftEye = face.keypoints[FACE_LEFT_EYE];
  const nose = face.keypoints[FACE_NOSE];
  if (!rightEar || !leftEar || !rightEye || !leftEye || !nose) return null;
  // THE LATERAL AXIS, per model unit (one ear span): the ear pair
  // corroborated by the eye pair over the model eye span — the skull
  // holds them parallel, so the average halves landmark jitter without
  // bending the axis. Swapping the subject's sides (both pairs together)
  // flips m1 and w together, and everything below uses them an even
  // number of times.
  const m1x = ((leftEar.x - rightEar.x) +
    (leftEye.x - rightEye.x) / EYE_SPAN_EAR_SPANS) * aspect / 2;
  const m1y = ((leftEar.y - rightEar.y) +
    (leftEye.y - rightEye.y) / EYE_SPAN_EAR_SPANS) / 2;
  // THE FORWARD PROBE, per model unit: the nose tip and the eye midpoint
  // each stand a known reach off the ear midpoint in the head's midline
  // plane, so the mean of their per-unit offsets is the image of the
  // fused unit probe (their bisector), PROBE_SCALE long.
  const earMidX = (leftEar.x + rightEar.x) / 2;
  const earMidY = (leftEar.y + rightEar.y) / 2;
  const eyeMidX = (leftEye.x + rightEye.x) / 2;
  const eyeMidY = (leftEye.y + rightEye.y) / 2;
  const m2x = ((nose.x - earMidX) / NOSE_REACH_EAR_SPANS +
    (eyeMidX - earMidX) / EYE_FORWARD_EAR_SPANS) * aspect /
    (2 * PROBE_SCALE);
  const m2y = ((nose.y - earMidY) / NOSE_REACH_EAR_SPANS +
    (eyeMidY - earMidY) / EYE_FORWARD_EAR_SPANS) /
    (2 * PROBE_SCALE);
  const u = m1x * m1x + m1y * m1y;
  const v = m2x * m2x + m2y * m2y;
  const w = m1x * m2x + m1y * m2y;
  // The weak-perspective scale: the larger root of (s² − u)(s² − v) =
  // w², so s² ≥ max(u, v) and the planar facing below never exceeds unit
  // length.
  const s2 = (u + v + Math.hypot(u - v, 2 * w)) / 2;
  if (!(s2 > 1e-12)) return null;
  const s = Math.sqrt(s2);
  // THE PROBE AXIS IS THE FUSED OFFSET AT THE RECOVERED SCALE; its z
  // closes the unit vector toward the camera (a tracked face points
  // at it).
  const fx = m2x / s;
  const fy = m2y / s;
  const fz = -Math.sqrt(Math.max(0, 1 - (fx * fx + fy * fy)));
  // The ear axis in 3D: its depth magnitude closes the first column, and
  // its sign comes from the rotation identity ez·fz = −w/s² (fz is never
  // positive). The recovered axes are exactly orthogonal — their dot is
  // w/s² + ez·fz = 0 — so their cross is the unit head-down/up axis:
  // orient it to project DOWNWARD on screen (a player's head is never
  // inverted) and pitch the facing toward the chin about the ear axis.
  const ex = m1x / s;
  const ey = m1y / s;
  const ez = (w >= 0 ? 1 : -1) * Math.sqrt(Math.max(0, 1 - u / s2));
  let dx = ey * fz - ez * fy;
  let dy = ez * fx - ex * fz;
  let dz = ex * fy - ey * fx;
  const dNorm = Math.hypot(dx, dy, dz);
  if (!(dNorm > 1e-9)) return { x: fx, y: fy, z: fz };
  const flip = dy > 0 ? -1 : 1;
  dx = (dx / dNorm) * flip;
  dy = (dy / dNorm) * flip;
  dz = (dz / dNorm) * flip;
  // The recovered probe hangs PROBE_DROOP below the true facing, so
  // rotating it toward the chin by the deliberate pitch LESS that droop
  // lands the delivered aim exactly NORMAL_PITCH_DOWN_RADIANS below
  // level.
  const net = NORMAL_PITCH_DOWN_RADIANS - PROBE_DROOP_RADIANS;
  const cos = Math.cos(net);
  const sin = Math.sin(net);
  let x = fx * cos + dx * sin;
  let y = fy * cos + dy * sin;
  let z = fz * cos + dz * sin;
  // NEVER POINTING UP: a head read as tilted up (a webcam above the face,
  // landmark noise) would deliver a facing above level — clamp it under
  // the screen-relative ceiling NORMAL_PITCH_DOWN_RADIANS below the
  // horizontal, keeping the horizontal pointing and unit length.
  const ceilingY = -Math.sin(NORMAL_PITCH_DOWN_RADIANS);
  if (y > ceilingY) {
    const level = Math.hypot(x, z);
    const reach = Math.cos(NORMAL_PITCH_DOWN_RADIANS);
    if (level > 1e-9) {
      x = (x / level) * reach;
      z = (z / level) * reach;
    } else {
      x = 0;
      z = -reach;
    }
    y = ceilingY;
  }
  return { x, y, z };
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
// place it — a horn pressing on the lips cannot move a mouth that was
// never measured.
export const NOMINAL_MOUTH_NOSE_FACTOR = 1.8;

export function nominalMouth(frame: HeadFrame, nose: ScenePoint): ScenePoint {
  const seat = toHeadSeat(frame, nose);
  return fromHeadSeat(frame, {
    along: seat.along,
    above: seat.above * NOMINAL_MOUTH_NOSE_FACTOR,
  }, nose.z);
}

// THE LIP CALIBRATION: the pose model DOES deliver mouth-corner landmarks,
// but they are exactly what a mouthpiece covers and drags, so they are
// never used directly — while they can be seen, their midpoint slowly
// TEACHES this calibration the subject's own LIP SEAT in the face frame
// (eye-span units, so the seat rides every turn, tilt, and camera
// distance), and the delivered mouth is always PLACED from the eyes and
// the nose through that learned seat; before anything is learned it falls
// back to the canonical nose drop (nominalMouth). A measurement only
// counts when it looks like lips — farther down the face than the nose,
// within MOUTH_SEAT_MAX_NOSE_FACTOR times the nose drop — and the slow
// blend (MOUTH_SEAT_BLEND per frame after the first snap) means a brief
// false reading barely moves the seat. Forgotten on camera start/stop.
export const MOUTH_SEAT_BLEND = 0.05;
export const MOUTH_SEAT_MAX_NOSE_FACTOR = 3;

export class MouthCalibration {
  private seat: HeadSeat | null = null;

  learn(frame: HeadFrame, measured: ScenePoint, nose: ScenePoint): void {
    const noseSeat = toHeadSeat(frame, nose);
    const seat = toHeadSeat(frame, measured);
    if (seat.above <= noseSeat.above ||
        seat.above > noseSeat.above * MOUTH_SEAT_MAX_NOSE_FACTOR) {
      return;
    }
    if (!this.seat) {
      this.seat = seat;
      return;
    }
    this.seat = {
      along: this.seat.along +
        (seat.along - this.seat.along) * MOUTH_SEAT_BLEND,
      above: this.seat.above +
        (seat.above - this.seat.above) * MOUTH_SEAT_BLEND,
    };
  }

  place(frame: HeadFrame, nose: ScenePoint): ScenePoint {
    return this.seat
      ? fromHeadSeat(frame, this.seat, nose.z)
      : nominalMouth(frame, nose);
  }

  forget(): void {
    this.seat = null;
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
