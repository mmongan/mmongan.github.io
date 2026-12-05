// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Custom PIXEL tracking of the VALVE BLOCK — one of the two deliberate
// pixel-level measurements in the app (the trumpet's position and shape
// stay geometric). Detection works on the WHOLE BLOCK of all the valve
// buttons together, never on single valves: single-valve discrimination is
// what the captured training images (src/ui/valveCapture.ts) are for. The
// fingertips of the valve hand rest ON the caps, so ONE image region over
// the whole caps row, anchored on the geometrically-tracked valve block,
// moves with the fingertips: pressing shifts the region's content along the
// valve axis. The region is collapsed to a vertical brightness PROFILE
// (rows ordered along the press direction), compared against a learned
// RELEASED reference by trying shifts — the best-matching shift IS the
// block's travel, REFINED BETWEEN BINS by the SAD valley's equiangular
// interpolation (exact for the V-shaped valley an L1 match makes), so the
// measured travel moves smoothly instead of stepping a whole bin at a
// time. One pressed finger moves only part of the block, so the
// averaged travel reads diluted and the thresholds sit lower than a full
// valve stroke. The reference adapts only while the block rests near zero
// shift, freezes while pressed, re-adopts when the content pegs the search
// range (the grip moved under the region) or after a frame gap.
// Press/release use hysteresis, in EAR-SPAN fractions so camera distance
// cancels (a full valve stroke is ~1.4 cm ≈ 0.1 ear spans). The detector
// core is pure so the standalone check can drive it with synthetic
// profiles; only the sampling wrapper touches the video and a canvas. All
// on-device.

import type { ValveBlockRegion } from '../body/trumpetVisualization';

// The profile resolution and search range (bins), and the thresholds in
// ear-span fractions. A single pressed finger shifts only its third of the
// block, so the block-wide travel reads well under the full ~0.1-span
// stroke: press and release sit low, with hysteresis between them.
export const PROFILE_BINS = 32;
export const MAX_SHIFT_BINS = 8;
export const PRESS_SPANS = 0.04;
export const RELEASE_SPANS = 0.025;
// The released reference adapts only while the content rests this close to
// zero shift, and then only slowly.
export const STILL_SPANS = 0.015;
export const REFERENCE_BLEND = 0.1;
// A frame gap re-adopts the reference instead of trusting a stale one.
export const RESET_GAP_MS = 1000;
// Shifts pegged at the search bound this many consecutive frames mean the
// scene moved under the region: re-adopt rather than stay stuck. The bound
// (MAX_SHIFT_BINS ≈ 0.15 spans) sits beyond any real press (~0.1 spans), so
// a quick re-adoption cannot swallow a press — it only recovers tracking
// faster when the horn moves under the region.
const PEG_LIMIT = 6;
// The sampled region's reach ACROSS the block (along the press travel), in
// ear spans; its reach along the horn comes with the region. Exported so
// the pose overlay can draw where the block is sampled on the preview.
export const REGION_HEIGHT_SPANS = 0.6;
const SAMPLE_COLUMNS = 16;
// Below this vertical fraction of the press direction the valve axis lies
// too flat in the image for a vertical profile to read travel.
const MIN_VERTICALITY = 0.4;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// The exact video rectangle the block region samples (scene → image is
// toScenePoint's own inverse: 0.5 − coordinate, then scaled to the frame),
// clamped inside it — or null when the region is too small or off the
// frame. The capture tool (src/ui/valveCapture.ts) crops its own rectangle
// from the tracked hands instead.
export interface RegionRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function valveBlockRect(
  region: ValveBlockRegion, videoWidth: number, videoHeight: number,
): RegionRect | null {
  const spanPixels = region.span * videoHeight;
  const width = Math.round(spanPixels * region.alongSpans);
  const height = Math.round(spanPixels * REGION_HEIGHT_SPANS);
  if (width < 12 || height < 12) return null;
  const centerX = (0.5 - region.center.x) * videoWidth;
  const centerY = (0.5 - region.center.y) * videoHeight;
  const left = Math.round(
    Math.max(0, Math.min(centerX - width / 2, videoWidth - width)));
  const top = Math.round(
    Math.max(0, Math.min(centerY - height / 2, videoHeight - height)));
  if (left + width > videoWidth || top + height > videoHeight) return null;
  return { left, top, width, height };
}

// Zero-mean, deviation-normalized copy: lighting and exposure changes
// cannot imitate motion, and a flat (textureless) profile becomes all
// zeros, which matches every shift equally and reads as no motion. Shared
// with the horn line detector, which normalizes its cross-ray profiles the
// same way.
export const normalizeProfile = (profile: readonly number[]): number[] => {
  let mean = 0;
  for (const value of profile) mean += value;
  mean /= profile.length;
  let deviation = 0;
  for (const value of profile) deviation += Math.abs(value - mean);
  deviation /= profile.length;
  const scale = deviation > 1e-6 ? 1 / deviation : 0;
  return profile.map(value => (value - mean) * scale);
};

// The valve block's travel detector, pure: feed it the region's brightness
// profile (rows ordered ALONG the press direction) and the ear-span
// fraction one bin covers; it reports pressed and the measured travel.
export class ValveTravelDetector {
  private reference: number[] | null = null;
  private lastTimestampMs = -1;
  private pegged = 0;
  pressed = false;
  // The content's travel along the press direction, in ear-span fractions
  // (positive = toward pressed).
  shiftSpans = 0;

  update(profile: readonly number[], binSpans: number, timestampMs: number): boolean {
    const gap = this.lastTimestampMs >= 0 ? timestampMs - this.lastTimestampMs : Infinity;
    this.lastTimestampMs = timestampMs;
    const current = normalizeProfile(profile);
    if (!this.reference || this.reference.length !== current.length ||
        gap > RESET_GAP_MS) {
      this.adopt(current);
      return false;
    }
    // The travel: the shift that best aligns the current profile onto the
    // released reference (content moved by s ⇒ current[i] ≈ reference[i−s]),
    // with a tiny cost on |s| so a flat landscape reads as no motion.
    const scores = new Float64Array(2 * MAX_SHIFT_BINS + 1).fill(Infinity);
    let bestShift = 0;
    let bestScore = Infinity;
    for (let shift = -MAX_SHIFT_BINS; shift <= MAX_SHIFT_BINS; shift++) {
      let sum = 0;
      let count = 0;
      for (let bin = 0; bin < current.length; bin++) {
        const referenceBin = bin - shift;
        if (referenceBin < 0 || referenceBin >= this.reference.length) continue;
        sum += Math.abs((current[bin] ?? 0) - (this.reference[referenceBin] ?? 0));
        count++;
      }
      if (count === 0) continue;
      const score = sum / count + Math.abs(shift) * 1e-6;
      scores[shift + MAX_SHIFT_BINS] = score;
      if (score < bestScore) {
        bestScore = score;
        bestShift = shift;
      }
    }
    // SUB-BIN REFINEMENT: the SAD landscape around the winning shift is a
    // V-shaped valley (an L1 match against shifted content), so the true
    // minimum between bins comes from EQUIANGULAR interpolation on the two
    // neighbours — exact for a V, and exactly ZERO at a perfect rest match,
    // where both neighbours score the same sum of adjacent differences. (A
    // parabola would misplace a V's vertex and wander at rest.) Pegging
    // detection below stays on the INTEGER winning shift.
    let refinedShift = bestShift;
    const valley = scores[bestShift + MAX_SHIFT_BINS] ?? Infinity;
    const below = scores[bestShift - 1 + MAX_SHIFT_BINS] ?? Infinity;
    const above = scores[bestShift + 1 + MAX_SHIFT_BINS] ?? Infinity;
    if (Number.isFinite(valley) && Number.isFinite(below) &&
        Number.isFinite(above)) {
      const denominator = 2 * (Math.max(below, above) - valley);
      if (denominator > 1e-12) {
        refinedShift +=
          Math.max(-0.5, Math.min(0.5, (below - above) / denominator));
      }
    }
    this.shiftSpans = refinedShift * binSpans;
    this.pressed = this.pressed
      ? this.shiftSpans > RELEASE_SPANS
      : this.shiftSpans > PRESS_SPANS;
    if (Math.abs(bestShift) >= MAX_SHIFT_BINS) {
      if (++this.pegged >= PEG_LIMIT) this.adopt(current);
    } else {
      this.pegged = 0;
    }
    // The released reference learns only at rest; a held press never
    // teaches it the pressed picture.
    if (!this.pressed && Math.abs(this.shiftSpans) < STILL_SPANS) {
      for (let bin = 0; bin < this.reference.length; bin++) {
        this.reference[bin] =
          lerp(this.reference[bin] ?? 0, current[bin] ?? 0, REFERENCE_BLEND);
      }
    }
    return this.pressed;
  }

  private adopt(profile: number[]): void {
    this.reference = profile;
    this.pressed = false;
    this.shiftSpans = 0;
    this.pegged = 0;
  }

  reset(): void {
    this.reference = null;
    this.lastTimestampMs = -1;
    this.pegged = 0;
    this.pressed = false;
    this.shiftSpans = 0;
  }
}

// What the last update saw, for the on-page readout: whether the block was
// sampled at all, and its measured travel in ear-span fractions (pressed
// past PRESS_SPANS).
export interface ValveDiagnostics {
  seen: boolean;
  shiftSpans: number;
}

// The sampling wrapper: maps the block region into video pixels, reads its
// brightness profile off a small canvas, and feeds the detector. New video
// frames only — repeated render frames return the cached state.
export class ValveBlockTracker {
  private detector = new ValveTravelDetector();
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private lastVideoTime = -1;
  private pressed = false;
  private seen = false;

  get diagnostics(): ValveDiagnostics {
    return { seen: this.seen, shiftSpans: this.detector.shiftSpans };
  }

  update(
    video: HTMLVideoElement, region: ValveBlockRegion | null,
    timestampMs: number,
  ): boolean {
    if (!region || video.videoWidth === 0 || video.readyState < 2) {
      this.seen = false;
      this.pressed = false;
      return false;
    }
    if (video.currentTime === this.lastVideoTime) return this.pressed;
    this.lastVideoTime = video.currentTime;
    const context = this.ensureContext();
    const profile = context && this.sampleProfile(context, video, region);
    if (!profile) {
      this.seen = false;
      this.pressed = false;
      return false;
    }
    this.seen = true;
    this.pressed = this.detector.update(profile.bins, profile.binSpans, timestampMs);
    return this.pressed;
  }

  // The block's brightness profile: the region in video pixels, rows
  // ordered along the press direction, travel corrected for the valve
  // axis's tilt from image-vertical.
  private sampleProfile(
    context: CanvasRenderingContext2D, video: HTMLVideoElement,
    region: ValveBlockRegion,
  ): { bins: number[]; binSpans: number } | null {
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    // The press direction in pixels (scene → image negates both axes;
    // press.x is a width fraction, so the pixel direction is angle-true).
    const pressX = -region.press.x * videoWidth;
    const pressY = -region.press.y * videoHeight;
    const pressLength = Math.hypot(pressX, pressY);
    if (pressLength < 1e-6) return null;
    const verticality = Math.abs(pressY) / pressLength;
    if (verticality < MIN_VERTICALITY) return null;
    const rect = valveBlockRect(region, videoWidth, videoHeight);
    if (!rect) return null;
    const { left, top, width, height } = rect;
    const spanPixels = region.span * videoHeight;
    context.drawImage(
      video, left, top, width, height, 0, 0, SAMPLE_COLUMNS, PROFILE_BINS);
    const data = context.getImageData(0, 0, SAMPLE_COLUMNS, PROFILE_BINS).data;
    const bins: number[] = [];
    for (let row = 0; row < PROFILE_BINS; row++) {
      let sum = 0;
      for (let column = 0; column < SAMPLE_COLUMNS; column++) {
        const offset = (row * SAMPLE_COLUMNS + column) * 4;
        sum += (data[offset] ?? 0) + (data[offset + 1] ?? 0) + (data[offset + 2] ?? 0);
      }
      bins.push(sum / SAMPLE_COLUMNS);
    }
    // Rows must increase ALONG the press direction: pressing moves content
    // toward image-down when the buttons sit above the tube.
    if (pressY < 0) bins.reverse();
    const binSpans = (height / spanPixels) / PROFILE_BINS / verticality;
    return { bins, binSpans };
  }

  private ensureContext(): CanvasRenderingContext2D | null {
    if (this.context) return this.context;
    this.canvas = document.createElement('canvas');
    this.canvas.width = SAMPLE_COLUMNS;
    this.canvas.height = PROFILE_BINS;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    return this.context;
  }

  reset(): void {
    this.detector.reset();
    this.lastVideoTime = -1;
    this.pressed = false;
    this.seen = false;
  }
}
