// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE TUBE THE CYLINDER FOLLOWS, detected from the IMAGE: the closest long
// tube emanating from the MOUTH toward the HANDS. The detector probes a
// fan of rays around the geometric aim (mouth → the most confident seen
// hand's palm), CLOSEST RAY FIRST, each ray at stations marching out from
// the mouth in EAR SPANS (camera distance cancels). A station supports its
// ray when the across-profile shows a BAND: the core differing from BOTH
// flanks in the SAME direction (one strong edge is a shadow boundary, not
// a tube), either polarity but one polarity per run (one instrument, one
// finish). A ray QUALIFIES as the tube when its supported run is LONG —
// enough stations, reaching far enough from the mouth — and the first
// qualifying ray wins: the tube NEAREST the aim, not the strongest line in
// the scene. The tracked angle snaps to the first detection, then blends;
// an unseen frame reports unseen (the consumer falls back to its geometric
// aim) and a frame gap forgets the angle. The `TubeDetector` core is PURE
// (the standalone check drives it with synthetic luminance grids); only
// the `TubeTracker` wrapper touches the video/canvas.

import type { ArmPose, FacePose } from './bodyPose';
import {
  FACE_LEFT_EAR, FACE_RIGHT_EAR, mostConfidentHand, toScenePoint,
} from './bodyPose';

// The search fan around the geometric aim, and its angular resolution.
export const TUBE_FAN_RADIANS = 0.6;
export const TUBE_FAN_STEP_RADIANS = 0.05;
// Stations along a ray, in ear spans: the first clears the chin, then one
// every step out to the probe's length.
export const TUBE_FIRST_STATION_SPANS = 0.6;
export const TUBE_STATION_SPANS = 0.3;
// A LONG tube: the supported run must reach this far from the mouth and
// support this many stations — anything shorter is clutter, not the
// instrument.
export const TUBE_MIN_LENGTH_SPANS = 1.5;
export const TUBE_MIN_STATIONS = 4;
// Consecutive unsupported stations that end a run (one forgiven: a
// gripping hand crosses the tube).
export const TUBE_MISS_LIMIT = 2;
// The across-profile: its full reach in ear spans, its sample count, the
// core that must BE the band, and where the flanks begin.
export const TUBE_ACROSS_SPANS = 0.9;
export const TUBE_PROFILE_SAMPLES = 11;
export const TUBE_CORE_SPANS = 0.15;
export const TUBE_FLANK_SPANS = 0.3;
// Both edges must clear this many luminance levels, in the same direction.
export const TUBE_MIN_EDGE_LEVELS = 10;
// The tracked angle snaps to the first detection and then blends; a frame
// gap longer than the reset window forgets it.
export const TUBE_ANGLE_BLEND = 0.4;
export const TUBE_RESET_GAP_MS = 500;
// An ear span smaller than this many grid pixels cannot carry a profile.
export const TUBE_MIN_SPAN_PX = 4;
// The downscaled luminance grid's fixed width (height follows the video's
// aspect): tube-scale structure survives, sensor grain mostly does not.
const TUBE_GRID_WIDTH = 160;

// A luminance grid (0–255 per cell, row-major).
export interface TubeGrid {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

// The probe, in GRID PIXELS and grid axes (x right, y down): the mouth the
// rays emanate from, the aim toward the hand (any length), the ear span,
// and how far out to probe, in ear spans.
export interface TubeProbe {
  mouthX: number;
  mouthY: number;
  aimX: number;
  aimY: number;
  spanPx: number;
  lengthSpans: number;
}

// The fit: whether a tube is seen this frame, the tracked angle FROM the
// geometric aim (positive = the [cos −sin; sin cos] planar rotation, the
// same numeric rotation in grid and world axes — both frames scale x by
// the same aspect and world negates both axes, which is itself a rotation),
// and how far the supported run reached, in ear spans.
export interface TubeFit {
  seen: boolean;
  angle: number;
  lengthSpans: number;
}

const UNSEEN: TubeFit = { seen: false, angle: 0, lengthSpans: 0 };

export class TubeDetector {
  private trackedAngle: number | null = null;
  private lastTimestampMs = Number.NEGATIVE_INFINITY;

  reset(): void {
    this.trackedAngle = null;
    this.lastTimestampMs = Number.NEGATIVE_INFINITY;
  }

  update(grid: TubeGrid, probe: TubeProbe, timestampMs: number): TubeFit {
    const gap = timestampMs - this.lastTimestampMs;
    this.lastTimestampMs = timestampMs;
    if (!(gap > 0) || gap > TUBE_RESET_GAP_MS) this.trackedAngle = null;
    const aimLength = Math.hypot(probe.aimX, probe.aimY);
    if (probe.spanPx < TUBE_MIN_SPAN_PX || aimLength < 1e-6) {
      this.trackedAngle = null;
      return UNSEEN;
    }
    const aimX = probe.aimX / aimLength;
    const aimY = probe.aimY / aimLength;
    // CLOSEST RAY FIRST: the fan is walked outward from the aim, so the
    // first qualifying ray IS the closest long tube.
    const steps = Math.round(TUBE_FAN_RADIANS / TUBE_FAN_STEP_RADIANS);
    for (let step = 0; step <= steps; step++) {
      for (const sign of step === 0 ? [1] : [1, -1]) {
        const angle = step * TUBE_FAN_STEP_RADIANS * sign;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const reach = this.rayReach(grid, probe,
          aimX * cos - aimY * sin, aimX * sin + aimY * cos);
        if (reach > 0) {
          this.trackedAngle = this.trackedAngle === null ? angle
            : this.trackedAngle + (angle - this.trackedAngle) * TUBE_ANGLE_BLEND;
          return { seen: true, angle: this.trackedAngle, lengthSpans: reach };
        }
      }
    }
    return UNSEEN;
  }

  // How far the ray's supported run reaches, in ear spans — 0 unless it
  // qualifies as a LONG tube.
  private rayReach(
    grid: TubeGrid, probe: TubeProbe, dirX: number, dirY: number,
  ): number {
    const perpX = -dirY;
    const perpY = dirX;
    let polarity = 0;
    let supported = 0;
    let reach = 0;
    let misses = 0;
    for (let station = TUBE_FIRST_STATION_SPANS;
      station <= probe.lengthSpans + 1e-9; station += TUBE_STATION_SPANS) {
      const band = this.stationBand(grid,
        probe.mouthX + dirX * station * probe.spanPx,
        probe.mouthY + dirY * station * probe.spanPx,
        perpX, perpY, probe.spanPx);
      // One polarity per run: one instrument, one finish.
      if (band !== 0 && (polarity === 0 || band === polarity)) {
        if (polarity === 0) polarity = band;
        supported++;
        reach = station;
        misses = 0;
      } else {
        misses++;
        if (misses >= TUBE_MISS_LIMIT) break;
      }
    }
    return supported >= TUBE_MIN_STATIONS &&
      reach >= TUBE_MIN_LENGTH_SPANS ? reach : 0;
  }

  // +1 for a bright band on the ray, −1 for a dark one, 0 for none: the
  // core must differ from BOTH flanks by the edge floor in the SAME
  // direction — one strong edge is a boundary, not a tube.
  private stationBand(
    grid: TubeGrid, x: number, y: number,
    perpX: number, perpY: number, spanPx: number,
  ): number {
    let core = 0;
    let coreCount = 0;
    let left = 0;
    let leftCount = 0;
    let right = 0;
    let rightCount = 0;
    for (let index = 0; index < TUBE_PROFILE_SAMPLES; index++) {
      const offset =
        (index / (TUBE_PROFILE_SAMPLES - 1) - 0.5) * TUBE_ACROSS_SPANS;
      const value = this.sample(grid,
        x + perpX * offset * spanPx, y + perpY * offset * spanPx);
      // A profile leaving the frame measures nothing.
      if (value === null) return 0;
      if (Math.abs(offset) <= TUBE_CORE_SPANS + 1e-9) {
        core += value;
        coreCount++;
      } else if (offset <= -TUBE_FLANK_SPANS) {
        left += value;
        leftCount++;
      } else if (offset >= TUBE_FLANK_SPANS) {
        right += value;
        rightCount++;
      }
    }
    if (coreCount === 0 || leftCount === 0 || rightCount === 0) return 0;
    const edgeLeft = core / coreCount - left / leftCount;
    const edgeRight = core / coreCount - right / rightCount;
    if (Math.abs(edgeLeft) < TUBE_MIN_EDGE_LEVELS ||
        Math.abs(edgeRight) < TUBE_MIN_EDGE_LEVELS ||
        edgeLeft * edgeRight <= 0) {
      return 0;
    }
    return edgeLeft > 0 ? 1 : -1;
  }

  private sample(grid: TubeGrid, x: number, y: number): number | null {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 + 1 >= grid.width || y0 + 1 >= grid.height) {
      return null;
    }
    const fx = x - x0;
    const fy = y - y0;
    const row = y0 * grid.width + x0;
    const topLeft = grid.data[row] ?? 0;
    const topRight = grid.data[row + 1] ?? 0;
    const bottomLeft = grid.data[row + grid.width] ?? 0;
    const bottomRight = grid.data[row + grid.width + 1] ?? 0;
    return topLeft * (1 - fx) * (1 - fy) + topRight * fx * (1 - fy) +
      bottomLeft * (1 - fx) * fy + bottomRight * fx * fy;
  }
}

// The wrapper: downscales the video into a luminance grid, builds the
// probe from the tracked face and the most confident seen hand (scene →
// video coordinates is toScenePoint's own inverse), and runs the pure
// detector. Returns null without a face, a seen hand, or video dimensions.
export class TubeTracker {
  private detector = new TubeDetector();
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private luminance = new Float32Array(0);

  update(
    video: HTMLVideoElement, face: FacePose | null,
    arms: readonly ArmPose[], lengthSpans: number, timestampMs: number,
  ): TubeFit | null {
    const hand = mostConfidentHand(arms);
    const rightEar = face?.keypoints[FACE_RIGHT_EAR];
    const leftEar = face?.keypoints[FACE_LEFT_EAR];
    if (!face || !hand || !rightEar || !leftEar) return null;
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    if (!(videoWidth > 0) || !(videoHeight > 0)) return null;
    const width = TUBE_GRID_WIDTH;
    const height = Math.max(2, Math.round(videoHeight / videoWidth * width));
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    const context = this.context;
    if (!context) return null;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    context.drawImage(video, 0, 0, width, height);
    const image = context.getImageData(0, 0, width, height).data;
    if (this.luminance.length !== width * height) {
      this.luminance = new Float32Array(width * height);
    }
    for (let index = 0; index < this.luminance.length; index++) {
      const base = index * 4;
      this.luminance[index] = 0.299 * (image[base] ?? 0) +
        0.587 * (image[base + 1] ?? 0) + 0.114 * (image[base + 2] ?? 0);
    }
    const mouth = toScenePoint(face.mouth);
    const palm = toScenePoint(hand.palm);
    const rightEarVideo = toScenePoint(rightEar);
    const leftEarVideo = toScenePoint(leftEar);
    const mouthX = mouth.x * width;
    const mouthY = mouth.y * height;
    return this.detector.update({ data: this.luminance, width, height }, {
      mouthX,
      mouthY,
      aimX: palm.x * width - mouthX,
      aimY: palm.y * height - mouthY,
      spanPx: Math.hypot((rightEarVideo.x - leftEarVideo.x) * width,
        (rightEarVideo.y - leftEarVideo.y) * height),
      lengthSpans,
    }, timestampMs);
  }

  reset(): void {
    this.detector.reset();
  }
}
