// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// PIXEL detection and tracking of the INSTRUMENT PIPES — the real trumpet
// seen in the camera. The drawn trumpet's position and aim stay GEOMETRIC
// (mouth→grip); this module reads the image only to make the drawn
// components MATCH the instrument: at a few STATIONS along the geometric
// axis (src/body/trumpetVisualization.ts `pipeStations()`), a small image
// region anchored on the station is collapsed to a brightness profile
// ACROSS the tube. A pipe reads as a BAND of contrast — bright metal or a
// dark silhouette, either polarity — against its surroundings, so the
// best-contrast band within the search range gives the real tube's OFFSET
// from the geometric axis and its WIDTH, both in EAR-SPAN fractions so
// camera distance cancels. The visualization bends the drawn tube through
// the offsets and sizes the bell from the rim station's width. Each
// station's fit is TRACKED: smoothed while seen, decaying back to pure
// geometry while the station loses the pipe, and reset after a frame gap.
// The `PipeRidgeDetector` core is pure (the standalone check drives it with
// synthetic profiles); only the `PipeTracker` wrapper touches the video and
// a canvas, on new video frames only. All on-device.

import type { PipeStation, PipeStationFit } from '../body/trumpetVisualization';
import { normalizeProfile } from './valveButtonTracker';

// The cross-tube profile resolution; regions resample onto this many rows.
export const PIPE_PROFILE_BINS = 48;
// The narrowest band accepted (ear spans) — the tube is ~0.09 spans wide.
export const PIPE_MIN_WIDTH_SPANS = 0.05;
// A band must beat this contrast (in deviation-normalized units, where the
// profile's mean absolute deviation is 1) to count as the pipe at all.
export const PIPE_MIN_CONTRAST = 0.6;
// Tracking: the fit follows a seen band quickly, the width more calmly, and
// an unseen station's offset decays back toward the geometric axis.
export const PIPE_OFFSET_BLEND = 0.3;
export const PIPE_WIDTH_BLEND = 0.15;
export const PIPE_UNSEEN_DECAY = 0.15;
// A frame gap forgets the tracked fit instead of trusting a stale one.
export const PIPE_RESET_GAP_MS = 1000;
// A slight preference for bands near the geometric axis (contrast units per
// ear span of offset): the geometry is almost right, so of two equal bands
// the nearer one is the pipe.
const PIPE_DISTANCE_COST = 0.3;
// Sampling: columns averaged along the tube; below this vertical fraction
// of the across direction the tube lies too upright in the image for a
// vertical profile to read a cross-tube offset.
const PIPE_SAMPLE_COLUMNS = 6;
const PIPE_MIN_VERTICALITY = 0.4;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// One station's pipe detector and tracker, pure: feed it the brightness
// profile across the tube (bins ordered along the station's +across
// direction), the ear-span fraction one bin covers, and the widest band the
// station accepts; it reports the tracked fit.
export class PipeRidgeDetector {
  private lastTimestampMs = -1;
  seen = false;
  offsetSpans = 0;
  widthSpans = 0;

  update(
    profile: readonly number[], binSpans: number, maxWidthSpans: number,
    timestampMs: number,
  ): PipeStationFit {
    const gap = this.lastTimestampMs >= 0
      ? timestampMs - this.lastTimestampMs : Infinity;
    this.lastTimestampMs = timestampMs;
    if (gap > PIPE_RESET_GAP_MS) {
      this.seen = false;
      this.offsetSpans = 0;
      this.widthSpans = 0;
    }
    if (!(binSpans > 0)) {
      this.fade();
      return this.fit();
    }
    // The best contrast band: for each candidate width and position, the
    // band's mean against the mean of equal flanks on both sides — polarity
    // ignored, so a dark pipe against a bright room reads like a bright one.
    const normalized = normalizeProfile(profile);
    const bins = normalized.length;
    const prefix = new Array<number>(bins + 1);
    prefix[0] = 0;
    for (let bin = 0; bin < bins; bin++) {
      prefix[bin + 1] = (prefix[bin] ?? 0) + (normalized[bin] ?? 0);
    }
    const sumRange = (from: number, to: number) =>
      (prefix[to] ?? 0) - (prefix[from] ?? 0);
    const minWidth = Math.max(2, Math.round(PIPE_MIN_WIDTH_SPANS / binSpans));
    const maxWidth = Math.min(
      Math.floor(bins / 2),
      Math.max(minWidth, Math.round(maxWidthSpans / binSpans)));
    let bestScore = -Infinity;
    let bestContrast = 0;
    let bestCenter = 0;
    let bestWidth = 0;
    for (let width = minWidth; width <= maxWidth; width++) {
      const flank = Math.max(2, Math.round(width / 2));
      for (let start = flank; start + width + flank <= bins; start++) {
        const inside = sumRange(start, start + width) / width;
        const outside = (sumRange(start - flank, start) +
          sumRange(start + width, start + width + flank)) / (2 * flank);
        const contrast = Math.abs(inside - outside);
        const center = start + width / 2;
        const offset = (center - bins / 2) * binSpans;
        const score = contrast - PIPE_DISTANCE_COST * Math.abs(offset);
        if (score > bestScore) {
          bestScore = score;
          bestContrast = contrast;
          bestCenter = center;
          bestWidth = width;
        }
      }
    }
    if (bestContrast >= PIPE_MIN_CONTRAST) {
      this.seen = true;
      const offset = (bestCenter - bins / 2) * binSpans;
      this.offsetSpans = mix(this.offsetSpans, offset, PIPE_OFFSET_BLEND);
      const width = bestWidth * binSpans;
      this.widthSpans = this.widthSpans > 0
        ? mix(this.widthSpans, width, PIPE_WIDTH_BLEND) : width;
    } else {
      this.fade();
    }
    return this.fit();
  }

  // A station that could not be sampled this frame (region off the frame,
  // axis too upright) keeps time and decays like an unseen one.
  coast(timestampMs: number): PipeStationFit {
    this.lastTimestampMs = timestampMs;
    this.fade();
    return this.fit();
  }

  // Unseen: the offset decays back toward the geometric axis — the drawn
  // horn relaxes onto pure geometry instead of holding a stale bend.
  private fade(): void {
    this.seen = false;
    this.offsetSpans *= 1 - PIPE_UNSEEN_DECAY;
  }

  private fit(): PipeStationFit {
    return {
      seen: this.seen,
      offsetSpans: this.offsetSpans,
      widthSpans: this.widthSpans,
    };
  }

  reset(): void {
    this.lastTimestampMs = -1;
    this.seen = false;
    this.offsetSpans = 0;
    this.widthSpans = 0;
  }
}

// The sampling wrapper: maps each pipe station into video pixels, reads a
// cross-tube brightness profile off a small canvas, and feeds the per-
// station detectors. New video frames only — repeated render frames return
// the cached fits.
export class PipeTracker {
  private detectors = new Map<number, PipeRidgeDetector>();
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private lastVideoTime = -1;
  private fits: PipeStationFit[] | null = null;

  update(
    video: HTMLVideoElement, stations: PipeStation[] | null,
    timestampMs: number,
  ): PipeStationFit[] | null {
    if (!stations || stations.length === 0 ||
        video.videoWidth === 0 || video.readyState < 2) {
      this.fits = null;
      return null;
    }
    if (video.currentTime === this.lastVideoTime && this.fits) {
      return this.fits;
    }
    this.lastVideoTime = video.currentTime;
    const context = this.ensureContext();
    this.fits = stations.map((station, index) => {
      let detector = this.detectors.get(index);
      if (!detector) {
        detector = new PipeRidgeDetector();
        this.detectors.set(index, detector);
      }
      const profile = context && this.sampleProfile(context, video, station);
      return profile
        ? detector.update(
            profile.bins, profile.binSpans, station.maxWidthSpans, timestampMs)
        : detector.coast(timestampMs);
    });
    return this.fits;
  }

  // One station's cross-tube brightness profile: the region in video pixels
  // (scene → image is toScenePoint's own inverse: 0.5 − coordinate, then
  // scaled to the frame), rows ordered along the station's +across
  // direction, bin size corrected for the across direction's tilt from
  // image-vertical.
  private sampleProfile(
    context: CanvasRenderingContext2D, video: HTMLVideoElement,
    station: PipeStation,
  ): { bins: number[]; binSpans: number } | null {
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    const centerX = (0.5 - station.center.x) * videoWidth;
    const centerY = (0.5 - station.center.y) * videoHeight;
    // The across direction in pixels (scene → image negates both axes;
    // across.x is a width fraction, so the pixel direction is angle-true).
    const acrossX = -station.across.x * videoWidth;
    const acrossY = -station.across.y * videoHeight;
    const acrossLength = Math.hypot(acrossX, acrossY);
    if (acrossLength < 1e-6) return null;
    const verticality = Math.abs(acrossY) / acrossLength;
    if (verticality < PIPE_MIN_VERTICALITY) return null;
    const spanPixels = station.span * videoHeight;
    const width = Math.round(spanPixels * station.alongSpans);
    const height = Math.round(spanPixels * station.acrossSpans);
    if (width < 3 || height < 16) return null;
    const left = Math.round(
      Math.max(0, Math.min(centerX - width / 2, videoWidth - width)));
    const top = Math.round(
      Math.max(0, Math.min(centerY - height / 2, videoHeight - height)));
    if (left + width > videoWidth || top + height > videoHeight) return null;
    context.drawImage(
      video, left, top, width, height,
      0, 0, PIPE_SAMPLE_COLUMNS, PIPE_PROFILE_BINS);
    const data = context.getImageData(
      0, 0, PIPE_SAMPLE_COLUMNS, PIPE_PROFILE_BINS).data;
    const bins: number[] = [];
    for (let row = 0; row < PIPE_PROFILE_BINS; row++) {
      let sum = 0;
      for (let column = 0; column < PIPE_SAMPLE_COLUMNS; column++) {
        const offset = (row * PIPE_SAMPLE_COLUMNS + column) * 4;
        sum += (data[offset] ?? 0) + (data[offset + 1] ?? 0) + (data[offset + 2] ?? 0);
      }
      bins.push(sum / PIPE_SAMPLE_COLUMNS);
    }
    // Rows must increase ALONG the +across direction, so a positive offset
    // in the profile is a positive offset across the drawn horn.
    if (acrossY < 0) bins.reverse();
    const binSpans = (height / spanPixels) / PIPE_PROFILE_BINS / verticality;
    return { bins, binSpans };
  }

  private ensureContext(): CanvasRenderingContext2D | null {
    if (this.context) return this.context;
    this.canvas = document.createElement('canvas');
    this.canvas.width = PIPE_SAMPLE_COLUMNS;
    this.canvas.height = PIPE_PROFILE_BINS;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    return this.context;
  }

  reset(): void {
    this.detectors.forEach(detector => detector.reset());
    this.lastVideoTime = -1;
    this.fits = null;
  }
}
