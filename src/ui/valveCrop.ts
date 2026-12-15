// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE VALVE CROP — a small live inset that CAPTURES THE VALVE/FINGER
// STATES in a cropped image: each frame, a square of the camera frame
// HOLDING THE VALVES is drawn into its own canvas, LOCATED BY THE
// TRACKED LANDMARKS alone (no pixel search). THE VALVE BLOCK IS RIGID TO
// THE MOUTHPIECE, AND THE MOUTHPIECE IS PRESSED TO THE LIPS: the valves
// and the fingers on them sit at a FIXED DISTANCE FROM THE MOUTH no
// matter which way the horn points. So the seat needs NO LEARNING at
// all: it is placed VALVE_SEAT_EAR_SPANS from the delivered mouth along
// the FACING DIRECTION — no learned position, no spring; riding the
// mouth and turning with the face are exact and instant. THE REACH IS
// FORESHORTENED into the image by the face normal's planar magnitude
// (floored at VALVE_MIN_FORESHORTENING), so a bell pointed at the camera
// pulls the seat in toward the mouth. THE FACING
// DIRECTION comes from the drawn aim line (the scanned lead pipe when
// locked, the pitched face normal otherwise) — AND THE ARMS REFINE IT:
// the hands hang on the pipe, so the fused witness — each valve
// candidate (valveCandidates in bodyPose.ts — only hands confidently
// seen this frame, inside the valve annulus), using the observed hand
// edges on both sides, the fingering RIGHT hand down-weighted — measures
// the pipe's TRUE image direction out of the mouth, and the crop learns
// the quasi-static ANGLE BIAS between the drawn line's direction and
// the witnessed one (snap then slow blend, clamped to a quarter turn) —
// the horn's mounting angle against the face — so the frame follows the
// hands' measured direction while they are seen AND keeps turning with
// the head through the aim line while they are hidden; without a drawn
// line the witnessed direction orients the frame alone, and the
// direction itself is smoothed by its own slow blend so a near-frontal
// flicker never swings the seat. NO ARM IS EVER FOLLOWED: the hands can
// only TURN the frame about the mouth, never drag it along the pipe or
// away from it — with no witness the seat simply rides the mouth and
// the held direction through any occlusion. THE FINGERS ARE CAPTURED AT
// ANY ANGLE: the square follows the seat, shifted UP on screen by
// VALVE_CROP_UP_EAR_SPANS so the buttons and fingers stay in view. AN
// OPTIONAL VALVE READER (valveReader.ts) measures inside the same
// captured window — each valve's position as its distance from closed,
// the exposed stem between the button and the casing. THE STEMS ARE A
// FIXED DISTANCE FROM THE MOUTHPIECE: with a located lead pipe (a fresh
// scan fit or its short coast) the reader is told to look
// VALVE_STEM_REACH_EAR_SPANS out along that pipe from the mouthpiece
// contact — its offset from the square centre, including any
// frame-bounds clamp; without a pipe it reads nothing. Its detected
// stem segments are drawn over the inset; numeric estimates remain for
// dataset capture.
// The crop is sized on the
// EAR RULER (an adult ear-to-ear span is about 5.5 inches; camera
// distance cancels) and MIRRORED like the preview, so it reads like the
// screen. On-device like everything else: drawn video to canvas, never
// uploaded. Hidden until a facing direction has been seen, and without
// a face, an ear ruler, or video dimensions — a hidden frame forgets
// nothing; clear() (camera stop) hides it and forgets the direction and
// the bias.

import { faceNormal, toScenePoint, valveCandidates, valveHeadSpan }
  from '../tracking/bodyPose';
import type { ArmPose, FacePose } from '../tracking/bodyPose';
import type { PipeAim } from '../tracking/leadPipeScanner';
import { VALVE_READ_PIXELS } from '../tracking/valveReader';
import type { ValveEstimate, ValveReader } from '../tracking/valveReader';
import type { AimLine } from '../body/armVisualization';

// The crop's square side, on the ear ruler: about a hand and the valve
// block it works, with margin for a ruler that reads short in a
// three-quarter view.
export const VALVE_CROP_EAR_SPANS = 2.0;
// Move the capture square up in the camera image to include the valve
// buttons and curled fingers above the instrument pipe.
export const VALVE_CROP_UP_EAR_SPANS = 0.25;
// The inset canvas's backing resolution.
export const VALVE_CROP_PIXELS = 160;
// THE SEAT IS A FIXED DISTANCE FROM THE MOUTH: the valve block is rigid
// to the mouthpiece pressed on the lips, so the valves under the
// fingers sit this far from the mouth along the facing direction —
// about 9.6 inches on the 5.5-inch ear ruler.
export const VALVE_SEAT_EAR_SPANS = 1.75;
// THE STEMS ARE A FIXED DISTANCE FROM THE MOUTHPIECE: the valve reader
// looks for valve 2's stem this far out along the located lead pipe from
// the scan's mouthpiece contact — measured on recorded playing, where
// the bank stood about 0.94 to 1.27 ear spans out (the reader's
// tolerance absorbs the contact's lag behind the real mouthpiece).
export const VALVE_STEM_REACH_EAR_SPANS = 1.12;
// THE REACH FORESHORTENS toward the camera: the fixed reach is a real
// length along the horn, so its image length is that reach times the
// face normal's planar (in-image) magnitude — full in profile, short with
// the bell pointed at the camera. Floored because a frontal face reads
// only the normal's built-in downward pitch, and the face alone cannot
// tell a bell pointed at the camera from a horn angled off to the side
// with the face still frontal: on live footage the valves sat about 0.3
// of the full reach from the mouth head-on and about 0.55 angled, so the
// floor sits between them, both well inside the window.
export const VALVE_MIN_FORESHORTENING = 0.5;
// The cradling left hand wraps UNDER the valve block and the fingering
// right hand sits ON TOP of it, so equal weights put the fused witness
// between them — on the valves — instead of pulling the frame down
// toward the cradling hand.
export const VALVE_RIGHT_WITNESS_WEIGHT = 1;
// THE VALVES SIT ABOVE THE GRIP: the hands' observed index/pinky points
// hang below the pipe (the left hand wraps under the casings, the right
// hand's knuckles sit below the buttons its fingers press), so the fused
// witness is raised this far screen-up before it steers the direction —
// measured on live playing footage, where the valve block sat about one
// ear span above the hands' landmarks.
export const VALVE_GRIP_RAISE_EAR_SPANS = 0.8;
// A raised witness this close to the mouth has no usable angle: head-on,
// the foreshortened grip lands on the mouth itself, and its direction is
// pure noise that would slam the bias into its clamp. It teaches nothing.
export const VALVE_MIN_WITNESS_EAR_SPANS = 0.5;
// Fingertip evidence belongs above the cradling left hand, not on the
// palm/knuckles holding the valve block underneath.
export const FINGER_TIP_ABOVE_GRIP_EAR_SPANS = 0.15;
// THE WITNESSED BIAS LEARNS SLOWLY: a first measurement snaps, then
// each fused measurement blends in by this fraction — the horn's
// mounting angle against the face is quasi-static, so a wild
// reacquisition cannot swing the frame.
export const VALVE_BIAS_BLEND = 0.1;
// The facing direction is smoothed with its own slow blend
// (renormalized): a near-frontal face normal's horizontal flicker would
// otherwise swing the whole seat.
export const VALVE_DIRECTION_BLEND = 0.2;
// The learned angle bias between the drawn line and the witnessed pipe
// direction is clamped to a quarter turn: a horn points away from the
// face, never across it, so a larger reading is a bad witness.
const MAX_BIAS_RADIANS = Math.PI / 4;
export class ValveCrop {
  private context: CanvasRenderingContext2D | null;
  // The smoothed facing direction (unit, aspect-corrected scene axes):
  // the mouth-facing frame's axis. Remembered through frames without a
  // drawn line; forgotten by clear().
  private direction: { x: number; y: number } | null = null;
  // THE LEARNED ANGLE BIAS (radians) between the drawn aim line's
  // direction and the pipe direction the witnesses measure — the horn's
  // mounting angle against the face. Held through occlusion, forgotten
  // by clear().
  private bias: number | null = null;
  // The smoothed foreshortening of the reach (VALVE_MIN_FORESHORTENING
  // to 1); held through frames without a face normal, forgotten by clear().
  private foreshortening: number | null = null;
  // The valve reader's latest estimates (valve 1 first), for dataset
  // capture and other consumers; null while hidden or without a reader.
  private estimates: ValveEstimate[] | null = null;
  // Where the left hand holds under the valve block, converted into the
  // reader's 128-pixel window. Fingertip markers stay above this line.
  private leftGripReadY: number | null = null;
  private leftGripClearanceReadPx = 0;
  // The small left-hand patch used as the right-fingertip color
  // reference. Coordinates are in the reader's 128-pixel window.
  private skinSampleRead: {
    x: number;
    y: number;
    side: number;
  } | null = null;

  // Each valve's position as its distance from closed, measured inside
  // the captured window — null entries while that valve's lane has
  // nothing to read; null entirely while nothing is being read.
  get valveEstimates(): readonly ValveEstimate[] | null {
    return this.estimates;
  }

  constructor(
    private canvas: HTMLCanvasElement,
    private video: HTMLVideoElement,
  ) {
    this.canvas.width = VALVE_CROP_PIXELS;
    this.canvas.height = VALVE_CROP_PIXELS;
    this.context = this.canvas.getContext('2d');
  }

  private hide(): void {
    this.canvas.classList.remove('live');
    this.context?.clearRect(0, 0, VALVE_CROP_PIXELS, VALVE_CROP_PIXELS);
    this.estimates = null;
    this.leftGripReadY = null;
    this.leftGripClearanceReadPx = 0;
    this.skinSampleRead = null;
  }

  // Hides the inset and forgets the direction and the bias (camera
  // stop, cleared tracking).
  clear(): void {
    this.direction = null;
    this.bias = null;
    this.foreshortening = null;
    this.hide();
  }

  // Crops the live frame around the valves — the square raised above the
  // seat at its fixed distance from the mouth along the facing
  // direction, so the three valves stay in view at any angle. `aspect`
  // is the video's width/height; `aim`
  // is the drawn instrument line (the face-normal line following the
  // lead pipe from the mouth, in world coordinates) — only its DIRECTION
  // is used: it orients the mouth-facing frame, corrected by the learned
  // witness bias, and the delivered mouth anchors it.
  update(
    face: FacePose | null, arms: readonly ArmPose[], aspect: number,
    aim: AimLine | null = null, reader: ValveReader | null = null,
    _pipeAim: PipeAim | null = null,
  ): void {
    const context = this.context;
    if (!context) return;
    const videoWidth = this.video.videoWidth;
    const videoHeight = this.video.videoHeight;
    const leftPalmFallback = arms.find(arm =>
      arm.side === 'left' &&
      arm.wristSeen === true &&
      arm.coasted !== true &&
      (arm.handConfidence ?? 0) >= 0.4 &&
      arm.palm);
    const earSpan = face ? valveHeadSpan(face, aspect) : 0.18;
    if (!(earSpan > 0) || !(videoWidth > 0) || !(videoHeight > 0) ||
        (!face && !leftPalmFallback)) {
      this.hide();
      return;
    }
    const mouthX = face ? face.mouth.x * aspect
      : leftPalmFallback ? (0.5 - leftPalmFallback.palm.x) * aspect : 0;
    const mouthY = face ? face.mouth.y
      : leftPalmFallback ? 0.5 - leftPalmFallback.palm.y : 0;
    const candidates = face
      ? valveCandidates(face, arms, aspect, earSpan)
      : [];
    let weightSum = 0;
    let witnessX = 0;
    let witnessY = 0;
    let leftGripY: number | null = null;
    let leftGripWeight = 0;
    let leftPalmX = 0;
    let leftPalmY = 0;
    let leftPalmWeight = 0;
    for (const candidate of candidates) {
      const grip = candidate.valveGrip;
      const weight = grip.weight *
        (candidate.side === 'right' ? VALVE_RIGHT_WITNESS_WEIGHT : 1);
      weightSum += weight;
      witnessX += grip.x * aspect * weight;
      witnessY += grip.y * weight;
      if (candidate.side === 'left') {
        const palmWeight = (candidate.handConfidence ?? 0) *
          Math.max(grip.weight, 0.1);
        leftPalmX += candidate.palm.x * palmWeight;
        leftPalmY += candidate.palm.y * palmWeight;
        leftPalmWeight += palmWeight;
        leftGripY = leftGripY === null
          ? grip.y
          : leftGripY + (grip.y - leftGripY) *
            grip.weight / (leftGripWeight + grip.weight);
        leftGripWeight += grip.weight;
      }
    }
    let witnessRelX = 0;
    let witnessRelY = 0;
    let witnessNorm = 0;
    if (weightSum > 0) {
      witnessRelX = witnessX / weightSum - mouthX;
      witnessRelY = witnessY / weightSum - mouthY +
        VALVE_GRIP_RAISE_EAR_SPANS * earSpan;
      witnessNorm = Math.hypot(witnessRelX, witnessRelY);
      if (witnessNorm < VALVE_MIN_WITNESS_EAR_SPANS * earSpan) witnessNorm = 0;
    }
    // THE ARMS REFINE THE FACING DIRECTION: the hands hang on the pipe,
    // so the fused witness measures the pipe's TRUE image direction out
    // of the mouth. The crop learns the quasi-static ANGLE BIAS between
    // the drawn line's direction and the witnessed one — the horn's
    // mounting angle against the face (snap, then the resting blend;
    // clamped to a quarter turn: a horn never points across the face).
    // The bias is held through occlusion, so losing the hands never
    // snaps the frame back to the uncorrected line, while head turns
    // keep riding the aim.
    if (aim && witnessNorm > 1e-6) {
      let measured = Math.atan2(witnessRelY, witnessRelX) -
        Math.atan2(aim.dirY, aim.dirX);
      if (measured > Math.PI) measured -= 2 * Math.PI;
      else if (measured < -Math.PI) measured += 2 * Math.PI;
      measured = Math.min(
        Math.max(measured, -MAX_BIAS_RADIANS), MAX_BIAS_RADIANS);
      this.bias = this.bias === null ? measured
        : this.bias + VALVE_BIAS_BLEND * (measured - this.bias);
    }
    // THE FACING DIRECTION: the drawn line's direction rotated by the
    // learned bias; the witnessed direction alone when no line is drawn.
    // Blended slowly into the remembered direction (and renormalized) so
    // jitter and a near-frontal flicker never swing the seat. Without a
    // direction the mouth-facing frame does not exist yet: nothing can
    // be taught or drawn.
    let targetX: number | null = face ? null : 0;
    let targetY = face ? 0 : -1;
    if (aim) {
      const bias = this.bias ?? 0;
      const cos = Math.cos(bias);
      const sin = Math.sin(bias);
      targetX = aim.dirX * cos - aim.dirY * sin;
      targetY = aim.dirX * sin + aim.dirY * cos;
    } else if (witnessNorm > 1e-6) {
      targetX = witnessRelX / witnessNorm;
      targetY = witnessRelY / witnessNorm;
    }
    if (targetX !== null) {
      if (this.direction === null) {
        this.direction = { x: targetX, y: targetY };
      } else {
        const blendedX = this.direction.x +
          VALVE_DIRECTION_BLEND * (targetX - this.direction.x);
        const blendedY = this.direction.y +
          VALVE_DIRECTION_BLEND * (targetY - this.direction.y);
        const norm = Math.hypot(blendedX, blendedY);
        if (norm > 1e-6) {
          this.direction = { x: blendedX / norm, y: blendedY / norm };
        }
      }
    }
    const direction = this.direction;
    if (direction === null) {
      this.hide();
      return;
    }
    // THE FORESHORTENING: the face normal's planar magnitude, floored and
    // smoothed with the direction's blend (a near-frontal normal flickers).
    const normal = face ? faceNormal(face, aspect) : null;
    if (normal) {
      const target = Math.max(
        Math.hypot(normal.x, normal.y), VALVE_MIN_FORESHORTENING);
      this.foreshortening = this.foreshortening === null ? target
        : this.foreshortening +
          VALVE_DIRECTION_BLEND * (target - this.foreshortening);
    }
    // THE SEAT: the fixed reach from the mouth along the facing
    // direction, foreshortened into the image — the valve block is rigid
    // to the mouthpiece on the lips, so the valves and the fingers on
    // them sit here no matter which way the horn points.
    const reach = VALVE_SEAT_EAR_SPANS * (this.foreshortening ?? 1) * earSpan;
    const seatX = mouthX + direction.x * reach;
    const seatY = mouthY + direction.y * reach;
    // Keep the seat geometry anchored to the mouth, but place the captured
    // square higher on screen to leave more room for the buttons/fingers.
    // The preview can ride a pose prediction; the reader instead looks a
    // Valve stems are located by the left hand and bell line, not by
    // lead-pipe detection. The reader seat uses the crop's own mouth/block
    // frame and the smoothed facing direction.
    const cropCenterVideo01 = toScenePoint({
      x: seatX / aspect,
      y: seatY + VALVE_CROP_UP_EAR_SPANS * earSpan,
      z: 0,
    });
    const crop = Math.min(VALVE_CROP_EAR_SPANS * earSpan * videoHeight,
      videoWidth, videoHeight);
    const sourceX = Math.min(
      Math.max(cropCenterVideo01.x * videoWidth - crop / 2, 0), videoWidth - crop);
    const sourceY = Math.min(
      Math.max(cropCenterVideo01.y * videoHeight - crop / 2, 0),
      videoHeight - crop);
    if (leftGripY !== null) {
      const leftGripVideoY = (0.5 - leftGripY) * videoHeight;
      this.leftGripReadY =
        (leftGripVideoY - sourceY) * (VALVE_READ_PIXELS / crop);
      this.leftGripClearanceReadPx =
        FINGER_TIP_ABOVE_GRIP_EAR_SPANS * earSpan *
        videoHeight * (VALVE_READ_PIXELS / crop);
    } else {
      this.leftGripReadY = null;
      this.leftGripClearanceReadPx = 0;
    }
    // The frame-boundary clamp can change how far the actual seat is from
    // the square centre, so give the reader its measured in-window offset.
    this.canvas.classList.add('live');
    const fingerWitness = leftPalmWeight > 0
      ? {
          left: {
            x: 0.5 - leftPalmX / leftPalmWeight,
            y: 0.5 - leftPalmY / leftPalmWeight,
          },
        }
      : null;
    if (fingerWitness) {
      const readX = (fingerWitness.left.x * videoWidth - sourceX) *
        VALVE_READ_PIXELS / crop;
      const readY = (fingerWitness.left.y * videoHeight - sourceY) *
        VALVE_READ_PIXELS / crop;
      this.skinSampleRead = {
        x: Math.max(0, Math.min(VALVE_READ_PIXELS - 1, readX)),
        y: Math.max(0, Math.min(VALVE_READ_PIXELS - 1, readY)),
        side: 9,
      };
    } else {
      this.skinSampleRead = null;
    }
    // THE VALVE READER measures inside this same captured window: per
    // valve, the button's distance from closed — the exposed stem
    // (null while the lane has nothing to read). The estimates never
    // move the window.
    this.estimates = reader
      ? reader.scan(this.video, sourceX, sourceY, crop,
        earSpan, fingerWitness)
      : null;
    // Mirrored like the preview, so the crop reads like the screen.
    context.setTransform(-1, 0, 0, 1, VALVE_CROP_PIXELS, 0);
    context.drawImage(this.video, sourceX, sourceY, crop, crop,
      0, 0, VALVE_CROP_PIXELS, VALVE_CROP_PIXELS);
    context.setTransform(1, 0, 0, 1, 0, 0);
    this.drawValveMeasurements(context);
  }

  private drawValveMeasurements(context: CanvasRenderingContext2D): void {
    if (!this.estimates?.some(estimate =>
      estimate.measurement || estimate.fingerTipPoint ||
      estimate.orthogonalReference)) return;
    const scale = VALVE_CROP_PIXELS / VALVE_READ_PIXELS;
    const reference = this.estimates
      .map(estimate => estimate.orthogonalReference)
      .find(value => value !== undefined);
    if (reference) {
      const startX = VALVE_CROP_PIXELS - reference.startX * scale;
      const startY = reference.startY * scale;
      const endX = VALVE_CROP_PIXELS - reference.endX * scale;
      const endY = reference.endY * scale;
      context.beginPath();
      context.moveTo(startX, startY);
      context.lineTo(endX, endY);
      context.lineCap = 'round';
      context.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      context.lineWidth = 5;
      context.stroke();
      context.beginPath();
      context.moveTo(startX, startY);
      context.lineTo(endX, endY);
      context.strokeStyle = '#ffb000';
      context.lineWidth = 2;
      context.stroke();
      const bellX = (startX + endX) / 2;
      const bellY = (startY + endY) / 2;
      const lineDX = endX - startX;
      const lineDY = endY - startY;
      const lineLength = Math.hypot(lineDX, lineDY);
      if (lineLength > 1) {
        const normalX = -lineDY / lineLength;
        const normalY = lineDX / lineLength;
        context.beginPath();
        context.arc(bellX, bellY, 7.5, 0, Math.PI * 2);
        context.fillStyle = 'rgba(0, 0, 0, 0.95)';
        context.fill();
        context.beginPath();
        context.arc(bellX, bellY, 5, 0, Math.PI * 2);
        context.fillStyle = '#ffb000';
        context.fill();
        context.beginPath();
        context.moveTo(
          bellX - normalX * 9,
          bellY - normalY * 9);
        context.lineTo(
          bellX + normalX * 9,
          bellY + normalY * 9);
        context.strokeStyle = '#ffffff';
        context.lineWidth = 1.5;
        context.stroke();
      }
    }
    if (this.skinSampleRead) {
      const patch = this.skinSampleRead;
      const patchSide = patch.side * scale;
      const x = VALVE_CROP_PIXELS -
        (patch.x * scale) - patchSide / 2;
      const y = patch.y * scale - patchSide / 2;
      let sampleColor = '#ffffff';
      if (typeof context.getImageData === 'function') {
        const left = Math.max(0, Math.floor(x));
        const top = Math.max(0, Math.floor(y));
        const side = Math.max(1, Math.min(
          VALVE_CROP_PIXELS - left,
          Math.ceil(patchSide)));
        const pixels = context.getImageData(left, top, side, side).data;
        let r = 0;
        let g = 0;
        let b = 0;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          r += pixels[i] ?? 0;
          g += pixels[i + 1] ?? 0;
          b += pixels[i + 2] ?? 0;
          count += 1;
        }
        if (count > 0) {
          sampleColor =
            `rgb(${Math.round(r / count)}, ${Math.round(g / count)}, ` +
            `${Math.round(b / count)})`;
        }
      }
      context.save();
      context.globalAlpha = 0.72;
      context.fillStyle = sampleColor;
      context.fillRect(x, y, patchSide, patchSide);
      context.globalAlpha = 1;
      context.strokeStyle = 'rgba(0, 0, 0, 0.95)';
      context.lineWidth = 4;
      context.strokeRect(x, y, patchSide, patchSide);
      context.strokeStyle = '#ffb000';
      context.lineWidth = 2;
      context.strokeRect(x, y, patchSide, patchSide);
      context.restore();
    }
    context.beginPath();
    for (const estimate of this.estimates) {
      const measurement = estimate.measurement;
      if (!measurement) continue;
      const topX = VALVE_CROP_PIXELS - measurement.topX * scale;
      const topY = measurement.topY * scale;
      const bottomX = VALVE_CROP_PIXELS - measurement.bottomX * scale;
      const bottomY = measurement.bottomY * scale;
      const length = Math.hypot(bottomX - topX, bottomY - topY);
      if (!length) continue;
      const tickX = 2 * (bottomY - topY) / length;
      const tickY = 2 * (topX - bottomX) / length;
      context.moveTo(topX, topY);
      context.lineTo(bottomX, bottomY);
      context.moveTo(topX - tickX, topY - tickY);
      context.lineTo(topX + tickX, topY + tickY);
      context.moveTo(bottomX - tickX, bottomY - tickY);
      context.lineTo(bottomX + tickX, bottomY + tickY);
    }
    context.lineCap = 'round';
    context.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    context.lineWidth = 5;
    context.stroke();
    context.strokeStyle = '#00ffff';
    context.lineWidth = 2.5;
    context.stroke();
    for (const estimate of this.estimates) {
      const point = estimate.fingerTipPoint;
      if (!point) continue;
      if (estimate.fingerTipMatched === false) continue;
      const x = VALVE_CROP_PIXELS - point.x * scale;
      let y = point.y * scale;
      if (this.leftGripReadY !== null) {
        const gripLimit = this.leftGripReadY * scale -
          this.leftGripClearanceReadPx * scale;
        y = Math.min(y, gripLimit);
      }
      context.beginPath();
      context.arc(x, y, 5.5, 0, Math.PI * 2);
      context.fillStyle = 'rgba(0, 0, 0, 0.9)';
      context.fill();
      context.beginPath();
      context.arc(x, y, 3.5, 0, Math.PI * 2);
      context.fillStyle = '#ffb000';
      context.fill();
    }
  }
}
