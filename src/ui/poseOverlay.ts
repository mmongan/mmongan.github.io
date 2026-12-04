// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Draws the BODY-POSE DETECTION AREA on the camera preview: a box around
// every point the body tracker currently delivers — arm joints and face
// keypoints, reaching above a tracked face to take in the top of the head
// (no keypoint marks the crown) — in video coordinates, so you can see at a
// glance what the pose detection is working with, plus the VALVE BUTTON
// POSITION: one gold
// box over the whole block of valve buttons, exactly where the press
// tracker samples the video (filled while the block reads pressed), the
// PIPE STATIONS: a fainter
// gold box where the pipe detector samples across the tube, and — while
// capture recording is on — the CAPTURE CROP: a dashed gold box exactly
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
import type { PipeStation, ValveBlockRegion } from '../body/trumpetVisualization';
import { REGION_HEIGHT_SPANS } from '../tracking/valveButtonTracker';
import { captureHand, captureRect, captureRegion } from './valveCapture';

// The arm visualization's cyan: this box belongs to the body tracking.
const STROKE_STYLE = 'rgba(79, 217, 224, 0.9)';
// The trumpet's gold: these boxes belong to the valve press tracking.
const VALVE_STROKE_STYLE = 'rgba(217, 164, 65, 0.9)';
const VALVE_FILL_STYLE = 'rgba(217, 164, 65, 0.35)';
// Fainter gold: the pipe stations, where the pipe detector samples.
const PIPE_STROKE_STYLE = 'rgba(217, 164, 65, 0.45)';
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
    pipeStations: PipeStation[] | null = null,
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
    this.drawPipeStations(context, pipeStations, width, height);
    if (captureRecording) {
      this.drawCaptureBox(context, valveRegion, arms, face, width, height);
    }
  }

  // The capture crop: a dashed gold box exactly where the capture tool will
  // crop its next image — the SAME captureRegion + captureHand + captureRect
  // the saved PNGs use (the region counts only with the left arm tracked
  // this frame; expanded over the tracked right hand, which alone anchors
  // the crop otherwise), so what the box frames is what the training image
  // shows. Drawn only while capture recording is on.
  private drawCaptureBox(
    context: CanvasRenderingContext2D, rawRegion: ValveBlockRegion | null,
    arms: ArmPose[], face: FacePose | null,
    width: number, height: number,
  ): void {
    const region = captureRegion(arms, rawRegion);
    const hand = captureHand(arms, face, region, width / height);
    const rect = captureRect(region, hand, width, height);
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
  // exactly the video region the press tracker samples (sized against the
  // ear-span ruler), filled while the block reads pressed.
  private drawValveBlock(
    context: CanvasRenderingContext2D, region: ValveBlockRegion | null,
    pressed: boolean, width: number, height: number,
  ): void {
    if (!region) return;
    context.lineWidth = Math.max(MIN_STROKE_PX, width * STROKE_FRACTION);
    context.strokeStyle = VALVE_STROKE_STYLE;
    context.fillStyle = VALVE_FILL_STYLE;
    const spanPixels = region.span * height;
    const boxWidth = spanPixels * region.alongSpans;
    const boxHeight = spanPixels * REGION_HEIGHT_SPANS;
    if (!(boxWidth > 0) || !(boxHeight > 0)) return;
    const image = toScenePoint(region.center);
    const left = image.x * width - boxWidth / 2;
    const top = image.y * height - boxHeight / 2;
    if (pressed) context.fillRect(left, top, boxWidth, boxHeight);
    context.strokeRect(left, top, boxWidth, boxHeight);
  }

  // The pipe stations: one fainter gold box per station, exactly the video
  // region the pipe detector samples across the tube.
  private drawPipeStations(
    context: CanvasRenderingContext2D, stations: PipeStation[] | null,
    width: number, height: number,
  ): void {
    if (!stations) return;
    context.lineWidth = Math.max(1, width * STROKE_FRACTION * 0.5);
    context.strokeStyle = PIPE_STROKE_STYLE;
    for (const station of stations) {
      const spanPixels = station.span * height;
      const boxWidth = spanPixels * station.alongSpans;
      const boxHeight = spanPixels * station.acrossSpans;
      if (!(boxWidth > 0) || !(boxHeight > 0)) continue;
      const image = toScenePoint(station.center);
      context.strokeRect(
        image.x * width - boxWidth / 2, image.y * height - boxHeight / 2,
        boxWidth, boxHeight);
    }
  }
}
