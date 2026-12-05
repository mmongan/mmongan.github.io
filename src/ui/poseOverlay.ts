// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Draws the BODY-POSE DETECTION AREA on the camera preview: a box around
// every point the body tracker currently delivers — arm joints and face
// keypoints, reaching above a tracked face to take in the top of the head
// (no keypoint marks the crown) — in video coordinates, so you can see at a
// glance what the pose detection is working with, plus the VALVE BUTTON
// POSITION: one gold
// box over the whole block of valve buttons, exactly where the press
// tracker samples the video (filled while the block reads pressed), plus
// the DETECTED INSTRUMENT: a gold CONE from the mouth to the bell — its
// apex at the mouth, its axis the detected horn line drawn as far as the
// detector saw it, its rim the measured bell while seen and the nominal
// bell width otherwise — plus the DETECTED TUBES (the trumpet's measured
// parallel bundle, each tube a fainter gold segment at its own offsets
// across the line) — with the BELL
// SEARCH PATCH outlined at the trumpet's fixed length along the line
// (exactly the end patch the detector
// hunts for the bell's ellipse in) — and —
// while capture recording is on — the CAPTURE CROP: a dashed gold box exactly
// where the capture tool crops its images (the same captureRect the saved
// PNGs use, so the preview box IS the saved image). The overlay
// canvas sits exactly on
// the mirrored preview and mirrors with it (everything is drawn unmirrored,
// in raw video coordinates), resizes to the video's pixel dimensions, and
// is cleared when there is nothing tracked. Pure drawing — no detection
// here.

import type { ArmPose, FacePose, ScenePoint } from '../tracking/bodyPose';
import {
  ARM_POINT_KEYS, FACE_LEFT_EAR, FACE_RIGHT_EAR, toScenePoint,
} from '../tracking/bodyPose';
import type {
  HornLineFit, HornLineProbe, ValveBlockRegion,
} from '../body/trumpetVisualization';
import {
  LINE_BELL_ACROSS_SPANS, LINE_BELL_SLICE_SPANS, LINE_BELL_SLICES,
} from '../tracking/hornLineTracker';
import { valveBlockRect } from '../tracking/valveButtonTracker';
import { captureRect } from './valveCapture';

// The arm visualization's cyan: this box belongs to the body tracking.
const STROKE_STYLE = 'rgba(79, 217, 224, 0.9)';
// The trumpet's gold: these boxes belong to the valve press tracking.
const VALVE_STROKE_STYLE = 'rgba(217, 164, 65, 0.9)';
const VALVE_FILL_STYLE = 'rgba(217, 164, 65, 0.35)';
// Gold line: the DETECTED INSTRUMENT, drawn from the mouth along the
// detected horn line as far as the detector saw it, with the DETECTED BELL
// as an ellipse ring at its far end — a rim seen from the side, squashed
// along the line.
const HORN_LINE_STROKE_STYLE = 'rgba(217, 164, 65, 0.8)';
// Fainter gold: the DETECTED TUBES — the trumpet's parallel bundle
// (leadpipe, tuning-slide return, bell tube) measured across the line,
// each drawn as a segment at its own offsets under the main cone.
const HORN_TUBE_STROKE_STYLE = 'rgba(217, 164, 65, 0.65)';
const HORN_BELL_SQUASH = 0.35;
// The cone rim's width when no bell was measured this frame: a trumpet
// bell's nominal diameter in ear spans (~12 cm against the ~14 cm span, and
// mid-range of the detector's LINE_BELL_MIN/MAX_WIDTH_SPANS gate).
const HORN_CONE_WIDTH_SPANS = 0.7;
// Dashed gold: the capture crop, exactly what a saved image will show.
const CAPTURE_STROKE_STYLE = 'rgba(217, 164, 65, 0.7)';
const CAPTURE_DASH: readonly number[] = [8, 6];
// Stroke width as a fraction of the frame width, with a pixel floor.
const STROKE_FRACTION = 0.004;
const MIN_STROKE_PX = 2;
// Breathing room around the outermost points, as a fraction of the height.
const PADDING_FRACTION = 0.03;
// No face keypoint marks the crown — the highest ones sit at eye level — so
// a tracked face extends the box upward past its topmost keypoint by this
// many ear-to-ear spans, taking in the top of the head.
const HEAD_TOP_EAR_SPANS = 0.8;

export class PoseOverlay {
  private context: CanvasRenderingContext2D | null;

  constructor(private canvas: HTMLCanvasElement, private video: HTMLVideoElement) {
    this.context = canvas.getContext('2d');
  }

  update(
    arms: ArmPose[], face: FacePose | null,
    valveRegion: ValveBlockRegion | null = null,
    valvePressed = false,
    hornProbe: HornLineProbe | null = null,
    hornFit: HornLineFit | null = null,
    captureRecording = false,
  ): void {
    const context = this.context;
    if (!context) return;
    const width = this.video.videoWidth;
    const height = this.video.videoHeight;
    if (!(width > 0) || !(height > 0)) return;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    context.clearRect(0, 0, width, height);
    this.drawBodyBox(context, arms, face, width, height);
    this.drawValveBlock(context, valveRegion, valvePressed, width, height);
    this.drawHornLine(context, hornProbe, hornFit, width, height);
    if (captureRecording) {
      this.drawCaptureBox(context, arms, face, hornProbe, hornFit, width, height);
    }
  }

  // The DETECTED INSTRUMENT: a gold CONE from the MOUTH to the BELL — its
  // apex at the mouth (the horn starts at the lips), its axis the probe's
  // geometric aim rotated by the fit's tracked angle (the same component
  // rotation the drawn horn applies) drawn as far as the detector saw the
  // line, and its rim the MEASURED BELL while seen (its center along and
  // across the line, its measured width) or the line's far end at the
  // nominal bell width otherwise — plus the DETECTED TUBES: the measured
  // parallel bundle, each a fainter gold segment at its own offsets across
  // the line — with the BELL SEARCH PATCH outlined at the far end. Drawn
  // only while a horn line is seen.
  private drawHornLine(
    context: CanvasRenderingContext2D, probe: HornLineProbe | null,
    fit: HornLineFit | null, width: number, height: number,
  ): void {
    if (!probe || !fit?.seen) return;
    const spanPixels = probe.span * height;
    const aimX = -probe.aim.x * width;
    const aimY = -probe.aim.y * height;
    const aimLength = Math.hypot(aimX, aimY);
    if (!(spanPixels > 0) || aimLength < 1e-6 || !(fit.lengthSpans > 0)) return;
    const cos = Math.cos(fit.angleOffset);
    const sin = Math.sin(fit.angleOffset);
    const dirX = (aimX * cos - aimY * sin) / aimLength;
    const dirY = (aimX * sin + aimY * cos) / aimLength;
    const mouth = toScenePoint(probe.mouth);
    const startX = mouth.x * width;
    const startY = mouth.y * height;
    const reach = fit.lengthSpans * spanPixels;
    context.lineWidth = Math.max(MIN_STROKE_PX, width * STROKE_FRACTION);
    context.strokeStyle = HORN_LINE_STROKE_STYLE;
    context.beginPath();
    context.moveTo(startX, startY);
    context.lineTo(startX + dirX * reach, startY + dirY * reach);
    context.stroke();
    // THE CONE: two edges from the mouth apex out to the bell rim's ends —
    // the rim is the MEASURED BELL while seen (its center sits
    // bellAlongSpans along and bellOffsetSpans across the line, its width
    // the measured diameter), and otherwise the line's far end at the
    // nominal bell width, so the cone always closes on the bell.
    const measured = fit.bellSeen === true &&
      (fit.bellAlongSpans ?? 0) > 0 && (fit.bellWidthSpans ?? 0) > 0;
    const rimAlong = (measured ? fit.bellAlongSpans ?? 0 : fit.lengthSpans) *
      spanPixels;
    const rimOffset = (measured ? fit.bellOffsetSpans ?? 0 : 0) * spanPixels;
    const rimHalf = ((measured ? fit.bellWidthSpans ?? 0
      : HORN_CONE_WIDTH_SPANS) / 2) * spanPixels;
    const rimX = startX + dirX * rimAlong - dirY * rimOffset;
    const rimY = startY + dirY * rimAlong + dirX * rimOffset;
    context.beginPath();
    context.moveTo(startX, startY);
    context.lineTo(rimX - dirY * rimHalf, rimY + dirX * rimHalf);
    context.moveTo(startX, startY);
    context.lineTo(rimX + dirY * rimHalf, rimY - dirX * rimHalf);
    context.stroke();
    // THE TUBES: the trumpet's measured parallel bundle emanating from the
    // mouth — each tube a fainter gold segment from its start to its end
    // along the line, at its measured offsets across it (+offset maps to
    // (−dirY, dirX), exactly like the bell rim's offset). Empty while the
    // line is merely held, so only fresh measurements draw.
    const tubes = fit.tubes ?? [];
    if (tubes.length > 0) {
      context.lineWidth =
        Math.max(MIN_STROKE_PX, width * STROKE_FRACTION * 0.75);
      context.strokeStyle = HORN_TUBE_STROKE_STYLE;
      context.beginPath();
      for (const tube of tubes) {
        context.moveTo(
          startX + (dirX * tube.startSpans -
            dirY * tube.startOffsetSpans) * spanPixels,
          startY + (dirY * tube.startSpans +
            dirX * tube.startOffsetSpans) * spanPixels);
        context.lineTo(
          startX + (dirX * tube.endSpans -
            dirY * tube.endOffsetSpans) * spanPixels,
          startY + (dirY * tube.endSpans +
            dirX * tube.endOffsetSpans) * spanPixels);
      }
      context.stroke();
      context.lineWidth = Math.max(MIN_STROKE_PX, width * STROKE_FRACTION);
      context.strokeStyle = HORN_LINE_STROKE_STYLE;
    }
    // THE BELL SEARCH PATCH: an outlined box at the trumpet's FIXED length
    // along the detected line, exactly the end patch the detector hunts for
    // the bell's ellipse in — the across-slices straddle the fixed length
    // (the bell's one possible place) along the line, the bell profile's
    // full reach across it — oriented along the detected line.
    const alongHalf =
      ((LINE_BELL_SLICES - 1) / 2) * LINE_BELL_SLICE_SPANS * spanPixels;
    const acrossHalf = (LINE_BELL_ACROSS_SPANS / 2) * spanPixels;
    const patchAlong = probe.lengthSpans * spanPixels;
    context.save();
    context.translate(startX + dirX * patchAlong, startY + dirY * patchAlong);
    context.rotate(Math.atan2(dirY, dirX));
    context.strokeRect(-alongHalf, -acrossHalf, 2 * alongHalf, 2 * acrossHalf);
    context.restore();
    // THE DETECTED BELL: an ellipse ring at the measured bell — the cone's
    // rim center and half-width, squashed along the line like a rim seen
    // from the side. The horn runs mouth → hands → bell.
    if (measured) {
      context.beginPath();
      context.ellipse(rimX, rimY, rimHalf * HORN_BELL_SQUASH, rimHalf,
        Math.atan2(dirY, dirX), 0, Math.PI * 2);
      context.stroke();
    }
  }

  // The capture crop: a dashed gold box exactly where the capture tool will
  // crop its next image — the SAME captureRect the saved PNGs use (the
  // valve-caps window on the exact detected horn line while seen; the box
  // below an in-view right palm or above an in-view left palm otherwise),
  // so what the box frames is what the training image shows. Drawn only
  // while capture recording is on.
  private drawCaptureBox(
    context: CanvasRenderingContext2D,
    arms: ArmPose[], face: FacePose | null,
    hornProbe: HornLineProbe | null, hornFit: HornLineFit | null,
    width: number, height: number,
  ): void {
    const rect = captureRect(arms, face, hornProbe, hornFit, width, height);
    if (!rect) return;
    context.lineWidth = Math.max(MIN_STROKE_PX, width * STROKE_FRACTION * 0.75);
    context.strokeStyle = CAPTURE_STROKE_STYLE;
    context.setLineDash([...CAPTURE_DASH]);
    context.strokeRect(rect.left, rect.top, rect.width, rect.height);
    context.setLineDash([]);
  }

  private drawBodyBox(
    context: CanvasRenderingContext2D, arms: ArmPose[], face: FacePose | null,
    width: number, height: number,
  ): void {
    // The bounding box of every tracked point, in video pixels —
    // toScenePoint is its own inverse, so it maps scene points back to
    // normalized video coordinates.
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (point: ScenePoint) => {
      const image = toScenePoint(point);
      const x = image.x * width;
      const y = image.y * height;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };
    for (const arm of arms) {
      for (const key of ARM_POINT_KEYS) include(arm[key]);
    }
    if (face) {
      let faceTop = Infinity;
      for (const keypoint of face.keypoints) {
        include(keypoint);
        const y = toScenePoint(keypoint).y * height;
        if (y < faceTop) faceTop = y;
      }
      // Reach above the face for the (untracked) top of the head.
      const rightEar = face.keypoints[FACE_RIGHT_EAR];
      const leftEar = face.keypoints[FACE_LEFT_EAR];
      if (rightEar && leftEar && faceTop < Infinity) {
        const right = toScenePoint(rightEar);
        const left = toScenePoint(leftEar);
        const span = Math.hypot(
          (right.x - left.x) * width, (right.y - left.y) * height);
        const headTop = faceTop - span * HEAD_TOP_EAR_SPANS;
        if (headTop < minY) minY = headTop;
      }
    }
    if (!(minX <= maxX) || !(minY <= maxY)) return;
    const padding = height * PADDING_FRACTION;
    const left = Math.max(0, minX - padding);
    const top = Math.max(0, minY - padding);
    const right = Math.min(width, maxX + padding);
    const bottom = Math.min(height, maxY + padding);
    context.lineWidth = Math.max(MIN_STROKE_PX, width * STROKE_FRACTION);
    context.strokeStyle = STROKE_STYLE;
    context.strokeRect(left, top, right - left, bottom - top);
  }

  // The valve block position: ONE gold box over all the valve buttons,
  // exactly the video region the press tracker samples — THE SAME
  // valveBlockRect the tracker reads, rounding, edge clamping, and
  // too-small rejection included, so the box never shows a region the
  // tracker is not actually sampling — filled while the block reads
  // pressed.
  private drawValveBlock(
    context: CanvasRenderingContext2D, region: ValveBlockRegion | null,
    pressed: boolean, width: number, height: number,
  ): void {
    if (!region) return;
    const rect = valveBlockRect(region, width, height);
    if (!rect) return;
    context.lineWidth = Math.max(MIN_STROKE_PX, width * STROKE_FRACTION);
    context.strokeStyle = VALVE_STROKE_STYLE;
    context.fillStyle = VALVE_FILL_STYLE;
    if (pressed) context.fillRect(rect.left, rect.top, rect.width, rect.height);
    context.strokeRect(rect.left, rect.top, rect.width, rect.height);
  }

}
