// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Scene-space body types and the single place MediaPipe's image coordinates
// are converted into them. There is deliberately NO full hand tracking in
// this app — a playing grip wrapped around an instrument is exactly what
// hand tracking loses — so each arm is tracked as three points: ELBOW,
// WRIST, and PALM. MediaPipe image landmarks are normalized [0,1] with y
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

export const ARM_POINT_KEYS = ['elbow', 'wrist', 'palm'] as const;

export interface ArmPose {
  side: Side;
  elbow: ScenePoint;
  wrist: ScenePoint;
  palm: ScenePoint;
  timestampMs: number;
  // Set on poses predicted through a brief occlusion (see armCoasting.ts):
  // the tracker did not see this arm this frame. Consumers render these as
  // ghosts. Absent means tracked.
  coasted?: boolean;
}

// The detected face: BlazeFace's six keypoints in the same scene convention
// as arm points — right eye, left eye, nose tip, mouth centre, right ear
// tragion, left ear tragion — with the mouth centre doubling as the
// trumpet's anchor.
export const FACE_KEYPOINT_COUNT = 6;
export const FACE_NOSE = 2;
export const FACE_MOUTH = 3;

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
