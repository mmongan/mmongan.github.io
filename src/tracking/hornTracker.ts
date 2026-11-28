// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tracks the REAL trumpet in the video, anchored on the detected MOUTH — not
// on hand landmarks, because a playing grip wrapped around a horn is exactly
// what hand tracking loses. A few times a second (on the video's own clock,
// never the wall clock) the frame is drawn into a small private analysis
// canvas and searched with the circle-plus-pipe shape model in
// hornImageAnalysis: the bell circle, and the pipe running back to the mouth
// where the mouthpiece sits while playing. Hits are converted into the
// scene's hand-landmark convention and blended into a smoothed estimate that
// expires after a moment without a sighting. Privacy: the analysis canvas is
// read on-device and never leaves the browser, exactly like the landmark
// pipeline.

import type { ScenePoint } from './bodyPose';
import { toScenePoint } from './bodyPose';
import type { HornFacing, HornMetal } from './hornImageAnalysis';
import { detectHorn, hornFacing } from './hornImageAnalysis';

export interface HornEstimate {
  // Bell centre in the normalized scene convention used by hand landmarks.
  bellCenter: ScenePoint;
  // Unit direction from the mouth toward the bell in the scene view plane
  // (the lead-pipe line).
  axis: { x: number; y: number };
  // Bell radius and mouthpiece-to-bell-rim span, in normalized-height units
  // (multiply by the view height for scene units).
  bellRadius: number;
  mouthToRim: number;
  // The anchoring mouth at the last confirming sample (scene convention).
  mouth: ScenePoint;
  // The detected finish — lacquered brass or silver plate — for rendering.
  metal: HornMetal;
  // Which way the bell points as the viewer sees it, from the blended axis.
  facing: HornFacing;
  // True when the shape model confirmed the horn in the tracked LEFT palm:
  // the lead pipe runs mouth → palm → bell with the palm on the pipe.
  held: boolean;
  // Video time of the last confirming sample.
  timestampMs: number;
}

const ANALYSIS_WIDTH = 160;
const SAMPLE_INTERVAL_MS = 120;
const HOLD_MS = 1500;
const BLEND = 0.4;
// Search region around the mouth, in normalized image units — wide in both
// directions, since the horn reaches well out from the face and may point
// steeply up or down: detection works in all in-plane orientations.
const ROI_HALF_WIDTH = 0.5;
const ROI_HALF_HEIGHT = 0.5;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class HornTracker {
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private estimate: HornEstimate | null = null;
  private lastSampleMs = -Infinity;

  constructor(private video: HTMLVideoElement) {}

  reset(): void {
    this.estimate = null;
    this.lastSampleMs = -Infinity;
  }

  // `mouth` is the face detector's mouth centre in scene coordinates; while
  // no face is visible the current estimate simply ages out. `leftPalm` is
  // the tracked left palm — a trumpet is held in the left hand, so when it
  // is known the shape model can confirm the horn is actually in that palm.
  update(
    mouth: ScenePoint | null, leftPalm: ScenePoint | null, timestampMs: number,
  ): HornEstimate | null {
    if (mouth && timestampMs - this.lastSampleMs >= SAMPLE_INTERVAL_MS) {
      this.sample(mouth, leftPalm, timestampMs);
    }
    if (this.estimate && timestampMs - this.estimate.timestampMs > HOLD_MS) {
      this.estimate = null;
    }
    return this.estimate;
  }

  private sample(mouth: ScenePoint, leftPalm: ScenePoint | null, timestampMs: number): void {
    const videoWidth = this.video.videoWidth;
    const videoHeight = this.video.videoHeight;
    if (!(videoWidth > 0) || !(videoHeight > 0)) return;
    this.lastSampleMs = timestampMs;
    const width = ANALYSIS_WIDTH;
    const height = Math.max(2, Math.round((videoHeight / videoWidth) * width));
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.context) return;
    this.canvas.width = width;
    this.canvas.height = height;
    let image: ImageData;
    try {
      this.context.drawImage(this.video, 0, 0, width, height);
      image = this.context.getImageData(0, 0, width, height);
    } catch {
      return; // The frame was not ready; try again next interval.
    }
    // toScenePoint is its own inverse: it maps the scene-space mouth back to
    // normalized image coordinates for the pixel search.
    const mouthImage = toScenePoint(mouth);
    const mouthX = mouthImage.x * width;
    const mouthY = mouthImage.y * height;
    const gripImage = leftPalm ? toScenePoint(leftPalm) : null;
    const result = detectHorn(image, {
      minX: mouthX - ROI_HALF_WIDTH * width,
      maxX: mouthX + ROI_HALF_WIDTH * width,
      minY: mouthY - ROI_HALF_HEIGHT * height,
      maxY: mouthY + ROI_HALF_HEIGHT * height,
    }, mouthX, mouthY, 2,
    gripImage ? { x: gripImage.x * width, y: gripImage.y * height } : null);
    if (!result) return;
    // Pixel to scene: the mirror and the y-flip negate both components, and
    // the scene view maps pixels uniformly, so a pixel-space unit axis is
    // already a scene unit axis; lengths normalize by the image height.
    const next: HornEstimate = {
      bellCenter: toScenePoint({
        x: result.bellCenterX / width, y: result.bellCenterY / height, z: 0,
      }),
      axis: { x: -result.axisX, y: -result.axisY },
      bellRadius: result.bellRadius / height,
      mouthToRim: result.frontLength / height,
      mouth: { x: mouth.x, y: mouth.y, z: mouth.z },
      metal: result.metal,
      facing: hornFacing(-result.axisX),
      held: result.held,
      timestampMs,
    };
    const prior = this.estimate;
    if (prior) {
      next.bellCenter.x = lerp(prior.bellCenter.x, next.bellCenter.x, BLEND);
      next.bellCenter.y = lerp(prior.bellCenter.y, next.bellCenter.y, BLEND);
      const axisX = lerp(prior.axis.x, next.axis.x, BLEND);
      const axisY = lerp(prior.axis.y, next.axis.y, BLEND);
      const length = Math.hypot(axisX, axisY);
      if (length > 1e-6) next.axis = { x: axisX / length, y: axisY / length };
      next.bellRadius = lerp(prior.bellRadius, next.bellRadius, BLEND);
      next.mouthToRim = lerp(prior.mouthToRim, next.mouthToRim, BLEND);
      next.mouth.x = lerp(prior.mouth.x, next.mouth.x, BLEND);
      next.mouth.y = lerp(prior.mouth.y, next.mouth.y, BLEND);
      // Facing follows the blended axis, so a single noisy sample cannot
      // flip the horn.
      next.facing = hornFacing(next.axis.x);
    }
    this.estimate = next;
  }
}
