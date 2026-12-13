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
// VALVE_CROP_UP_EAR_SPANS so the buttons and fingers stay in view. The
// reader is given the seat's actual offset from the square centre,
// including any frame-bounds clamp. AN OPTIONAL VALVE READER
// (valveReader.ts) measures inside the same captured window — each
// valve's position as its distance from closed, the exposed stem
// between the button and the casing — and every measured valve draws
// a GAUGE bar riding its own lane at the inset's bottom, its height
// the reading. The crop is sized on the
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
import { VALVE_SPACING_EAR_SPANS } from '../tracking/valveReader';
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
// THE GAUGES: a measured valve's estimate draws as a bar riding its
// lane at the inset's bottom — the bar's height IS the reading, the
// button's distance from closed, this tall at full travel.
export const VALVE_GAUGE_PIXELS = 28;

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
  // The valve reader's latest estimates (valve 1 first), for the gauges
  // and any consumer; null while the crop is hidden or has no reader.
  private estimates: ValveEstimate[] | null = null;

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
  ): void {
    const context = this.context;
    if (!context) return;
    const videoWidth = this.video.videoWidth;
    const videoHeight = this.video.videoHeight;
    const earSpan = face ? valveHeadSpan(face, aspect) : 0;
    if (!face || !(earSpan > 0) || !(videoWidth > 0) || !(videoHeight > 0)) {
      this.hide();
      return;
    }
    const mouthX = face.mouth.x * aspect;
    const mouthY = face.mouth.y;
    const candidates = valveCandidates(face, arms, aspect, earSpan);
    let weightSum = 0;
    let witnessX = 0;
    let witnessY = 0;
    for (const candidate of candidates) {
      const grip = candidate.valveGrip;
      const weight = grip.weight *
        (candidate.side === 'right' ? VALVE_RIGHT_WITNESS_WEIGHT : 1);
      weightSum += weight;
      witnessX += grip.x * aspect * weight;
      witnessY += grip.y * weight;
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
    let targetX: number | null = null;
    let targetY = 0;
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
    const normal = faceNormal(face, aspect);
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
    const seatVideo01 = toScenePoint({
      x: seatX / aspect,
      y: seatY,
      z: 0,
    });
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
    // The frame-boundary clamp can change how far the actual seat is from
    // the square centre, so give the reader its measured in-window offset.
    const seatOffsetY = (seatVideo01.y * videoHeight -
      (sourceY + crop / 2)) / (earSpan * videoHeight);
    this.canvas.classList.add('live');
    // THE VALVE READER measures inside this same captured window: per
    // valve, the button's distance from closed — the exposed stem
    // (null while the lane has nothing to read). The estimates never
    // move the window.
    this.estimates = reader
      ? reader.scan(this.video, sourceX, sourceY, crop,
        direction.x, direction.y, earSpan, 0, seatOffsetY)
      : null;
    // Mirrored like the preview, so the crop reads like the screen.
    context.setTransform(-1, 0, 0, 1, VALVE_CROP_PIXELS, 0);
    context.drawImage(this.video, sourceX, sourceY, crop, crop,
      0, 0, VALVE_CROP_PIXELS, VALVE_CROP_PIXELS);
    // THE GAUGES: one bar per measured valve, riding its own lane —
    // the bar's height is the estimate, the button's height above its
    // closed seat (a 1-pixel tick marks a fully pressed valve). Drawn
    // inside the mirror transform at source-window coordinates scaled to
    // the inset, so each bar lands under its valve on screen.
    if (this.estimates) {
      const toInset = VALVE_CROP_PIXELS / crop;
      const spacingPx = VALVE_SPACING_EAR_SPANS * earSpan * videoHeight;
      const seatPixelX = seatVideo01.x * videoWidth;
      // The facing direction in video pixels: aspect-corrected scene
      // axes map into pixels by negating both (the same point reflection
      // the reader and the lead-pipe scan document).
      const pipeX = -direction.x;
      context.fillStyle = 'rgba(255, 80, 255, 0.9)';
      for (let i = 0; i < this.estimates.length; i += 1) {
        const fraction = this.estimates[i]?.fraction;
        if (fraction === null || fraction === undefined) continue;
        const gaugeX =
          (seatPixelX + pipeX * (i - 1) * spacingPx - sourceX) * toInset;
        const barHeight = VALVE_GAUGE_PIXELS * fraction + 1;
        context.fillRect(gaugeX - 1.5,
          VALVE_CROP_PIXELS - 6 - barHeight, 3, barHeight);
      }
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
  }
}
