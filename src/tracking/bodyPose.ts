// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Scene-space body types and the single place MediaPipe's image coordinates
// are converted into them. There is deliberately NO separate hand-tracking
// model in this app — a playing grip wrapped around an instrument is
// exactly what a hand tracker loses — so each arm is tracked from the body
// pose alone: SHOULDER, ELBOW, WRIST, PALM, plus the THUMB, INDEX, and
// PINKY finger points BlazePose itself provides. MediaPipe image landmarks are normalized [0,1] with y
// DOWN and are NOT mirrored; the app shows a selfie view (the preview video
// is mirrored in CSS), so the x mirror happens here, once. Scene space is x
// right, y up, both centred in [-0.5, 0.5] across the mirrored camera view.
// This module stays dependency-free so the standalone checks can run it
// directly with synthetic frames.

export interface ScenePoint {
  x: number;
  y: number;
  z: number;
}

export type Side = 'left' | 'right';

export const ARM_POINT_KEYS = [
  'shoulder', 'elbow', 'wrist', 'palm', 'thumb', 'index', 'pinky',
] as const;

export interface ArmPose {
  side: Side;
  shoulder: ScenePoint;
  elbow: ScenePoint;
  wrist: ScenePoint;
  palm: ScenePoint;
  thumb: ScenePoint;
  index: ScenePoint;
  pinky: ScenePoint;
  // The FULL tracked hand when the Hand Landmarker sees it: all 21 hand
  // landmarks in scene convention (Hand Landmarker indexing), so the
  // visualization can draw real fingers. Absent when only the body pose
  // sees the hand (or while coasting).
  hand?: ScenePoint[];
  timestampMs: number;
  // Set on poses predicted through a brief occlusion (see armCoasting.ts):
  // the tracker did not see this arm this frame. Consumers render these as
  // ghosts. Absent means tracked.
  coasted?: boolean;
}

// The detected face: BlazeFace's six keypoints in the same scene convention
// as arm points — right eye, left eye, nose tip, mouth centre, right ear
// tragion, left ear tragion.
export const FACE_KEYPOINT_COUNT = 6;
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
      const wrist = blend(pose.wrist, last.wrist);
      // The full tracked hand rides the wrist's smoothing correction instead
      // of blending per landmark: its points arrive as stabilized offsets
      // planted on the wrist, so translating the whole hand keeps its own
      // wrist landmark EXACTLY on the smoothed wrist.
      const dx = wrist.x - pose.wrist.x;
      const dy = wrist.y - pose.wrist.y;
      const dz = wrist.z - pose.wrist.z;
      result = {
        ...pose,
        shoulder: blend(pose.shoulder, last.shoulder),
        elbow: blend(pose.elbow, last.elbow),
        wrist,
        palm: blend(pose.palm, last.palm),
        thumb: blend(pose.thumb, last.thumb),
        index: blend(pose.index, last.index),
        pinky: blend(pose.pinky, last.pinky),
        hand: pose.hand?.map(point =>
          ({ x: point.x + dx, y: point.y + dy, z: point.z + dz })),
      };
    }
    this.previous.set(pose.side, result);
    return result;
  }

  forget(): void {
    this.previous.clear();
  }
}
