// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Scene-space hand poses: the app's own hand model, and the single place
// MediaPipe's image coordinates are converted into it. MediaPipe image
// landmarks are normalized [0,1] with y DOWN and are NOT mirrored; the app
// shows a selfie view (the preview video is mirrored in CSS), so the x
// mirror happens here, once. Scene space is x right, y up, both centred in
// [-0.5, 0.5] across the mirrored camera view; z keeps MediaPipe's relative
// depth, more negative toward the camera. Everything downstream — rendering,
// gestures, checks — consumes these types, never raw MediaPipe results.
// This module stays dependency-free so the standalone checks can run it
// directly with synthetic frames.

export interface HandPoint {
  x: number;
  y: number;
  z: number;
}

export type Handedness = 'left' | 'right';

export interface HandPose {
  handedness: Handedness;
  landmarks: HandPoint[];
  timestampMs: number;
}

export const HAND_LANDMARK_COUNT = 21;
export const WRIST = 0;
export const THUMB_TIP = 4;
export const INDEX_TIP = 8;
export const MIDDLE_MCP = 9;

// Landmark index pairs forming the hand skeleton (MediaPipe's topology).
export const HAND_CONNECTIONS: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export function toScenePoint(landmark: HandPoint): HandPoint {
  return { x: 0.5 - landmark.x, y: 0.5 - landmark.y, z: landmark.z };
}

// MediaPipe's handedness category names ('Left'/'Right') already describe
// the user's own hand for a selfie-view feed, so the label passes through.
export function toScenePose(
  label: string,
  landmarks: readonly HandPoint[],
  timestampMs: number,
): HandPose {
  return {
    handedness: label.toLowerCase() === 'left' ? 'left' : 'right',
    landmarks: landmarks.map(toScenePoint),
    timestampMs,
  };
}

export function distance(a: HandPoint, b: HandPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

// Exponential smoothing keyed on frame timestamps, never the wall clock: the
// blend weight comes from the gap between consecutive frame timestamps, so
// identical frame sequences smooth identically, and a long gap (a paused tab,
// a lost hand) resets instead of launching the hand across the screen.
export class HandSmoother {
  private previous = new Map<Handedness, HandPose>();

  constructor(
    private timeConstantMs = 60,
    private resetGapMs = 500,
  ) {}

  smooth(pose: HandPose): HandPose {
    const last = this.previous.get(pose.handedness);
    const gap = last ? pose.timestampMs - last.timestampMs : Infinity;
    let result = pose;
    if (last && gap > 0 && gap < this.resetGapMs) {
      const alpha = 1 - Math.exp(-gap / this.timeConstantMs);
      result = {
        ...pose,
        landmarks: pose.landmarks.map((point, index) => {
          const prior = last.landmarks[index];
          if (!prior) return point;
          return {
            x: prior.x + (point.x - prior.x) * alpha,
            y: prior.y + (point.y - prior.y) * alpha,
            z: prior.z + (point.z - prior.z) * alpha,
          };
        }),
      };
    }
    this.previous.set(pose.handedness, result);
    return result;
  }

  forget(handedness?: Handedness): void {
    if (handedness) this.previous.delete(handedness);
    else this.previous.clear();
  }
}
