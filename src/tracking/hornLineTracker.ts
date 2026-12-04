// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// PIXEL detection of the HORN LINE — the LONGEST STRAIGHT LINE CONNECTED TO
// THE MOUTH, which IS the trumpet being played: a trumpet is the one long
// straight tube that starts at the lips, so of all directions leaving the
// mouth, the one along which a tube-like contrast band extends farthest is
// the real horn's axis. The search is anchored on GEOMETRY (pixels only
// refine, never replace): a fan of rays around the geometric mouth→grip aim
// (from `trumpetVisualization.hornLineProbe()`), each ray probed at
// stations marching outward from the mouth in EAR-SPAN steps so camera
// distance cancels. At every station a small across-profile (zero-mean,
// deviation-normalized — lighting is not structure) is scanned for a
// contrast band near the ray, either polarity, like the pipe detector's. A
// station with a band SUPPORTS its ray; a run survives one unsupported
// station (a gripping hand crosses the tube) and ends at the second
// consecutive miss; the ray with the LONGEST supported run — at least
// LINE_MIN_STATIONS — is the horn. Its angle from the geometric aim is
// TRACKED (smoothed while seen, decaying to zero while not, forgotten on a
// frame gap) and handed back to the trumpet visualization, which rotates
// the drawn horn's screen aim onto the detected line, bounded. The
// `HornLineDetector` core is PURE — it reads a prebuilt luminance grid, so
// the standalone check drives it with synthetic images; only the
// `HornLineTracker` wrapper touches the video and a canvas (ONE downscaled
// frame read per video frame), on new video frames only. All on-device.

import type { HornLineFit, HornLineProbe } from '../body/trumpetVisualization';
import { normalizeProfile } from './valveButtonTracker';

// The fan of candidate rays around the geometric aim (radians, both ways).
export const LINE_FAN_RADIANS = 0.45;
export const LINE_FAN_STEP_RADIANS = 0.075;
// Stations along each ray, in ear spans: the first sits clear of the chin
// and the mouthpiece shadow; the rest march to the horn's far end.
export const LINE_FIRST_STATION_SPANS = 0.9;
export const LINE_STATION_SPANS = 0.45;
// Each station's across-profile: its reach across the ray, its resolution,
// and how far along the ray each bin averages (all but the bins in spans).
export const LINE_ACROSS_SPANS = 0.7;
export const LINE_PROFILE_BINS = 15;
const LINE_ALONG_SAMPLE_SPANS = 0.1;
// A band supports its station when it beats this contrast (deviation-
// normalized units), sits within this offset of the ray, and is a plausible
// tube width (ear spans).
export const LINE_MIN_CONTRAST = 0.6;
export const LINE_MAX_OFFSET_SPANS = 0.22;
export const LINE_MIN_WIDTH_SPANS = 0.04;
export const LINE_MAX_WIDTH_SPANS = 0.4;
// A run ends at this many CONSECUTIVE unsupported stations (one hand-sized
// occlusion is forgiven), and a ray must support at least this many
// stations in all to be the horn.
export const LINE_MISS_LIMIT = 2;
export const LINE_MIN_STATIONS = 3;
// Tracking: the angle follows a seen line quickly, decays back toward the
// geometric aim while no line is seen, and forgets after a frame gap.
export const LINE_ANGLE_BLEND = 0.25;
export const LINE_UNSEEN_DECAY = 0.2;
export const LINE_RESET_GAP_MS = 1000;
// The wrapper's downscaled luminance grid height (pixels): fine enough that
// the ~0.1-ear-span tube stays a few pixels wide.
const GRID_HEIGHT = 180;

// One luminance value per pixel, row-major.
export interface LuminanceGrid {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

// The probe in GRID PIXELS (the wrapper converts from scene convention):
// the mouth, the geometric aim as a unit direction in grid components, the
// ear-span ruler in grid pixels, and the search reach in ear spans. Grid
// and world planar components differ by a uniform scale, so a component
// rotation found here applies unchanged to the world aim.
export interface GridProbe {
  mouthX: number;
  mouthY: number;
  aimX: number;
  aimY: number;
  spanPixels: number;
  lengthSpans: number;
}

interface RayRun {
  count: number;
  contrast: number;
  reachSpans: number;
}

// The horn line detector, pure: feed it the frame's luminance grid and the
// geometric probe; it finds the longest supported ray in the fan and
// reports the tracked angle from the geometric aim.
export class HornLineDetector {
  private lastTimestampMs = -1;
  seen = false;
  angleOffset = 0;
  lengthSpans = 0;

  update(grid: LuminanceGrid, probe: GridProbe, timestampMs: number): HornLineFit {
    const gap = this.lastTimestampMs >= 0
      ? timestampMs - this.lastTimestampMs : Infinity;
    this.lastTimestampMs = timestampMs;
    if (gap > LINE_RESET_GAP_MS) {
      this.seen = false;
      this.angleOffset = 0;
      this.lengthSpans = 0;
    }
    let best: RayRun = { count: 0, contrast: 0, reachSpans: 0 };
    let bestAngle = 0;
    if (probe.spanPixels > 1e-6) {
      for (let angle = -LINE_FAN_RADIANS; angle <= LINE_FAN_RADIANS + 1e-9;
           angle += LINE_FAN_STEP_RADIANS) {
        const run = this.probeRay(grid, probe, angle);
        if (run.count > best.count ||
            (run.count === best.count && run.contrast > best.contrast)) {
          best = run;
          bestAngle = angle;
        }
      }
    }
    if (best.count >= LINE_MIN_STATIONS) {
      this.seen = true;
      this.angleOffset += (bestAngle - this.angleOffset) * LINE_ANGLE_BLEND;
      this.lengthSpans = best.reachSpans;
    } else {
      this.seen = false;
      this.angleOffset *= 1 - LINE_UNSEEN_DECAY;
    }
    return {
      seen: this.seen,
      angleOffset: this.angleOffset,
      lengthSpans: this.lengthSpans,
    };
  }

  // One candidate ray: stations march from the mouth toward the horn's far
  // end; a station supports the ray when a contrast band sits under it.
  private probeRay(grid: LuminanceGrid, probe: GridProbe, angle: number): RayRun {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rayX = probe.aimX * cos - probe.aimY * sin;
    const rayY = probe.aimX * sin + probe.aimY * cos;
    const acrossX = -rayY;
    const acrossY = rayX;
    const run: RayRun = { count: 0, contrast: 0, reachSpans: 0 };
    let misses = 0;
    for (let spans = LINE_FIRST_STATION_SPANS;
         spans <= probe.lengthSpans + 1e-9; spans += LINE_STATION_SPANS) {
      const centerX = probe.mouthX + rayX * spans * probe.spanPixels;
      const centerY = probe.mouthY + rayY * spans * probe.spanPixels;
      const contrast = this.stationBand(
        grid, probe, centerX, centerY, rayX, rayY, acrossX, acrossY);
      if (contrast >= LINE_MIN_CONTRAST) {
        run.count++;
        run.contrast += contrast;
        run.reachSpans = spans;
        misses = 0;
      } else if (++misses >= LINE_MISS_LIMIT) {
        break;
      }
    }
    return run;
  }

  // One station: a small across-profile, averaged a little along the ray,
  // scanned for the best contrast band NEAR the ray — either polarity, the
  // same idea as the pipe detector's ridge. Returns the band's contrast, or
  // 0 when the station leaves the grid or no band qualifies.
  private stationBand(
    grid: LuminanceGrid, probe: GridProbe, centerX: number, centerY: number,
    rayX: number, rayY: number, acrossX: number, acrossY: number,
  ): number {
    const { width, height } = grid;
    if (centerX < 0 || centerY < 0 || centerX >= width || centerY >= height) {
      return 0;
    }
    const binSpans = LINE_ACROSS_SPANS / LINE_PROFILE_BINS;
    const profile: number[] = [];
    for (let bin = 0; bin < LINE_PROFILE_BINS; bin++) {
      const across =
        (bin + 0.5 - LINE_PROFILE_BINS / 2) * binSpans * probe.spanPixels;
      let sum = 0;
      for (const alongSpans of
           [-LINE_ALONG_SAMPLE_SPANS, 0, LINE_ALONG_SAMPLE_SPANS]) {
        const along = alongSpans * probe.spanPixels;
        const x = Math.min(width - 1, Math.max(0,
          Math.round(centerX + acrossX * across + rayX * along)));
        const y = Math.min(height - 1, Math.max(0,
          Math.round(centerY + acrossY * across + rayY * along)));
        sum += Number(grid.data[y * width + x] ?? 0);
      }
      profile.push(sum / 3);
    }
    const normalized = normalizeProfile(profile);
    const bins = normalized.length;
    const prefix = new Array<number>(bins + 1);
    prefix[0] = 0;
    for (let bin = 0; bin < bins; bin++) {
      prefix[bin + 1] = (prefix[bin] ?? 0) + (normalized[bin] ?? 0);
    }
    const sumRange = (from: number, to: number) =>
      (prefix[to] ?? 0) - (prefix[from] ?? 0);
    const minWidth = Math.max(2, Math.round(LINE_MIN_WIDTH_SPANS / binSpans));
    const maxWidth = Math.min(
      Math.floor(bins / 2),
      Math.max(minWidth, Math.round(LINE_MAX_WIDTH_SPANS / binSpans)));
    let best = 0;
    for (let bandWidth = minWidth; bandWidth <= maxWidth; bandWidth++) {
      const flank = Math.max(2, Math.round(bandWidth / 2));
      for (let start = flank; start + bandWidth + flank <= bins; start++) {
        const offset = (start + bandWidth / 2 - bins / 2) * binSpans;
        if (Math.abs(offset) > LINE_MAX_OFFSET_SPANS) continue;
        const inside = sumRange(start, start + bandWidth) / bandWidth;
        const outside = (sumRange(start - flank, start) +
          sumRange(start + bandWidth, start + bandWidth + flank)) / (2 * flank);
        const contrast = Math.abs(inside - outside);
        if (contrast > best) best = contrast;
      }
    }
    return best;
  }

  reset(): void {
    this.lastTimestampMs = -1;
    this.seen = false;
    this.angleOffset = 0;
    this.lengthSpans = 0;
  }
}

// The sampling wrapper: reads ONE downscaled frame per video frame into a
// luminance grid, maps the probe from scene convention into grid pixels
// (scene → image is toScenePoint's own inverse; the aim is angle-true, so
// its grid direction is the negated components scaled by the dimensions),
// and feeds the pure detector. New video frames only.
export class HornLineTracker {
  private detector = new HornLineDetector();
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private luminance: number[] = [];
  private lastVideoTime = -1;
  private lastFit: HornLineFit | null = null;

  update(
    video: HTMLVideoElement, probe: HornLineProbe | null, timestampMs: number,
  ): HornLineFit | null {
    if (!probe || video.videoWidth === 0 || video.readyState < 2) {
      this.lastFit = null;
      return null;
    }
    if (video.currentTime === this.lastVideoTime && this.lastFit) {
      return this.lastFit;
    }
    const gridWidth = Math.max(16,
      Math.round(GRID_HEIGHT * (video.videoWidth / video.videoHeight)));
    const context = this.ensureContext(gridWidth);
    const aimX = -probe.aim.x * gridWidth;
    const aimY = -probe.aim.y * GRID_HEIGHT;
    const aimLength = Math.hypot(aimX, aimY);
    if (!context || aimLength < 1e-6) {
      this.lastFit = null;
      return null;
    }
    this.lastVideoTime = video.currentTime;
    context.drawImage(video, 0, 0, gridWidth, GRID_HEIGHT);
    const data = context.getImageData(0, 0, gridWidth, GRID_HEIGHT).data;
    const pixels = gridWidth * GRID_HEIGHT;
    if (this.luminance.length !== pixels) {
      this.luminance = new Array<number>(pixels);
    }
    for (let pixel = 0; pixel < pixels; pixel++) {
      const offset = pixel * 4;
      this.luminance[pixel] = (data[offset] ?? 0) +
        (data[offset + 1] ?? 0) + (data[offset + 2] ?? 0);
    }
    this.lastFit = this.detector.update(
      { data: this.luminance, width: gridWidth, height: GRID_HEIGHT },
      {
        mouthX: (0.5 - probe.mouth.x) * gridWidth,
        mouthY: (0.5 - probe.mouth.y) * GRID_HEIGHT,
        aimX: aimX / aimLength,
        aimY: aimY / aimLength,
        spanPixels: probe.span * GRID_HEIGHT,
        lengthSpans: probe.lengthSpans,
      }, timestampMs);
    return this.lastFit;
  }

  private ensureContext(gridWidth: number): CanvasRenderingContext2D | null {
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (this.canvas.width !== gridWidth || this.canvas.height !== GRID_HEIGHT) {
      this.canvas.width = gridWidth;
      this.canvas.height = GRID_HEIGHT;
    }
    return this.context;
  }

  reset(): void {
    this.detector.reset();
    this.lastVideoTime = -1;
    this.lastFit = null;
  }
}
