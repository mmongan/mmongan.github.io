// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE MOTION-ENERGY GATE — the second of the app's two narrow pixel
// measurements (the lead-pipe scan is the other), built on the same
// opposite design to the removed detectors: it never searches the frame
// and never finds anything. It only answers, for an arm the tracker has
// LOST, whether the image is HOLDING STILL around the arm's last tracked
// hand. A lost arm sitting in a still window is not gone — the player is
// holding the pose while the instrument hides the limb — so occlusion
// coasting freezes its clock on a still answer and the arm stays held
// instead of expiring; any real motion in the window ages the coast
// normally. Mechanics: the live frame is read DOWNSCALED into a private
// canvas (on-device like everything else, never uploaded), at most once
// per video frame and ONLY while something asks — a fully tracked body
// reads nothing. The window spans MOTION_WINDOW_FOREARMS of the arm's own
// forearm either side of the hand (the limb's own ruler: camera distance
// cancels), and the window's mean |luma change| against the PREVIOUS read
// must stay at or under STILL_MAX_LUMA to read still — webcam noise
// averages out at the downscale, while fingers or a limb moving through
// the window read as motion. NO USABLE ANSWER IS MOVING, never still: a
// first read with no previous frame, a previous frame staler than
// MOTION_STALE_MS, a dimensionless video, a degenerate forearm, and a
// window clamped away all gate nothing, and coasting proceeds as if the
// gate were not there. reset() forgets the held frames (camera
// stop/start).

import { toScenePoint } from './bodyPose';
import type { ArmPose } from './bodyPose';

// A window's mean absolute luma change at or under this reads as STILL.
export const STILL_MAX_LUMA = 5;
// The window's half-size around the hand, in the arm's own forearm
// lengths.
export const MOTION_WINDOW_FOREARMS = 0.75;
// A previous frame older than this is no comparison: the answer is
// moving.
export const MOTION_STALE_MS = 250;
// The frame is read at this width (height follows the aspect): motion
// energy needs no detail, and a static scene's sensor noise averages away
// in the downscale.
const MOTION_SCAN_WIDTH = 96;
// The window never collapses below this half-size in pixels.
const MIN_WINDOW_PIXELS = 2;

export class MotionGate {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null;
  private width = 0;
  private height = 0;
  private pixels: Uint8ClampedArray | null = null;
  private pixelsTimestampMs = -1;
  private previous: Uint8ClampedArray | null = null;
  private previousTimestampMs = -1;

  constructor(doc: Document = document) {
    this.canvas = doc.createElement('canvas');
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  // Forgets the held frames (camera stop/start).
  reset(): void {
    this.pixels = null;
    this.pixelsTimestampMs = -1;
    this.previous = null;
    this.previousTimestampMs = -1;
  }

  // True only when the window around the lost arm's hand PROVABLY held
  // still between the previous read and this frame; every unusable case
  // reads as moving. `pose` is the arm's last tracked pose in raw scene
  // convention.
  still(video: HTMLVideoElement, pose: ArmPose, timestampMs: number): boolean {
    const context = this.context;
    if (!context) return false;
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    if (!(videoWidth > 0) || !(videoHeight > 0)) return false;
    const aspect = videoWidth / videoHeight;
    this.read(context, video, aspect, timestampMs);
    const pixels = this.pixels;
    const previous = this.previous;
    if (!pixels || !previous ||
        this.pixelsTimestampMs - this.previousTimestampMs > MOTION_STALE_MS) {
      return false;
    }
    // The window: the hand's spot on the arm's own forearm ruler, in
    // downscaled pixels (one scene unit spans the frame's height;
    // toScenePoint is its own inverse, mapping the scene palm back to
    // video-normalized coordinates).
    const forearm = Math.hypot(
      (pose.wrist.x - pose.elbow.x) * aspect, pose.wrist.y - pose.elbow.y);
    const half = MOTION_WINDOW_FOREARMS * forearm * this.height;
    if (!(half > 0)) return false;
    const halfPixels = Math.max(MIN_WINDOW_PIXELS, Math.round(half));
    const centre = toScenePoint(pose.palm);
    const centreX = Math.round(centre.x * this.width);
    const centreY = Math.round(centre.y * this.height);
    const left = Math.max(0, centreX - halfPixels);
    const right = Math.min(this.width - 1, centreX + halfPixels);
    const top = Math.max(0, centreY - halfPixels);
    const bottom = Math.min(this.height - 1, centreY + halfPixels);
    if (left > right || top > bottom) return false;
    let energy = 0;
    let count = 0;
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) {
        const index = (y * this.width + x) * 4;
        const now = ((pixels[index] ?? 0) + (pixels[index + 1] ?? 0) +
          (pixels[index + 2] ?? 0)) / 3;
        const then = ((previous[index] ?? 0) + (previous[index + 1] ?? 0) +
          (previous[index + 2] ?? 0)) / 3;
        energy += Math.abs(now - then);
        count += 1;
      }
    }
    return count > 0 && energy / count <= STILL_MAX_LUMA;
  }

  // Reads the downscaled frame at most once per video frame, rotating the
  // last read into the previous slot; a dimension change forgets both
  // (the buffers no longer align).
  private read(
    context: CanvasRenderingContext2D, video: HTMLVideoElement,
    aspect: number, timestampMs: number,
  ): void {
    if (this.pixels && timestampMs === this.pixelsTimestampMs) return;
    const height = Math.max(1, Math.round(MOTION_SCAN_WIDTH / aspect));
    if (this.canvas.width !== MOTION_SCAN_WIDTH ||
        this.canvas.height !== height) {
      this.canvas.width = MOTION_SCAN_WIDTH;
      this.canvas.height = height;
      this.reset();
    }
    this.width = MOTION_SCAN_WIDTH;
    this.height = height;
    this.previous = this.pixels;
    this.previousTimestampMs = this.pixelsTimestampMs;
    context.drawImage(video, 0, 0, this.width, this.height);
    this.pixels = context.getImageData(0, 0, this.width, this.height).data;
    this.pixelsTimestampMs = timestampMs;
  }
}
