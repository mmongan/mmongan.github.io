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
// DIRECTION comes from the pose-facing normal and visible elbows — AND THE ARMS REFINE IT:
// the hands hang on the pipe, so the fused witness — each valve
// candidate (valveCandidates in bodyPose.ts — only hands confidently
// seen this frame, inside the valve annulus), using the observed hand
// edges on both sides, the fingering RIGHT hand down-weighted, AND THE
// ARM ARROWS: the crossing of the two extended forearm lines
// (armIntersectionPoint), which still lands on the gripping hands while
// the horn hides every hand landmark, fused at a reduced weight —
// measures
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
// FIXED DISTANCE FROM THE MOUTHPIECE: the reader is told to look
// VALVE_STEM_REACH_EAR_SPANS out along the pose-facing direction.
// The crop is sized on the
// EAR RULER (an adult ear-to-ear span is about 5.5 inches; camera
// distance cancels) and MIRRORED like the preview, so it reads like the
// screen. On-device like everything else: drawn video to canvas, never
// uploaded. Hidden until a facing direction has been seen, and without
// a face, an ear ruler, or video dimensions — a hidden frame forgets
// nothing; clear() (camera stop) hides it and forgets the direction and
// the bias.

import {
  armIntersectionPoint,
  faceNormal,
  toScenePoint,
  valveCandidates,
  valveHeadSpan,
  VALVE_HAND_MAX_EAR_SPANS,
  VALVE_HAND_MIN_EAR_SPANS,
}
  from '../tracking/bodyPose';
import type { ArmPose, FacePose } from '../tracking/bodyPose';
import type { ValveEstimate, ValveReader } from '../tracking/valveReader';
import {
  FacingDirectionEstimator,
} from '../tracking/facingDirection';
import type { PipeAim } from '../tracking/tubeFollower';
import type { AimLine } from '../body/armVisualization';

// The crop's square side, on the ear ruler: about a hand and the valve
// block it works, with margin for a ruler that reads short in a
// three-quarter view.
export const VALVE_CROP_EAR_SPANS = 2.0;
// Mouthpiece-to-bell span for the expanded horn inset. The crop includes
// both ends of the instrument, not only the valve block.
export const HORN_CROP_EAR_SPANS = 4.5;
// The capture square around the valve stem block, drawn over the
// expanded horn inset to show exactly where the stem reader is sampling.
// Centred on the stem seat, it spans the WHOLE WORKING VALVE: the
// fingertips pressing the buttons (and the arch of the fingers above
// them) through the bottom valve caps below the casings — about 8 inches
// on the 5.5-inch ear ruler (the casings run about 3.5 inches below the
// stems, the fingertips and their arch ride a few inches above).
export const VALVE_STEM_WINDOW_EAR_SPANS = 1.5;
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
// looks for valve 2's stem this far out along the pose-facing direction —
// measured on recorded playing, where
// the bank stood about 0.94 to 1.27 ear spans out (the reader's
// tolerance absorbs the contact's lag behind the real mouthpiece).
export const VALVE_STEM_REACH_EAR_SPANS = 1.12;
export const VALVE_STEM_REACH_MIN_EAR_SPANS = 0.94;
export const VALVE_STEM_REACH_MAX_EAR_SPANS = 1.27;
export const VALVE_STEM_REACH_BLEND = 0.15;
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
// THE ARM ARROWS HELP POINT TO THE VALVE BLOCK: both forearm lines
// converge on the grip, so their crossing (armIntersectionPoint in
// bodyPose.ts — the extended elbow→palm lines, both arms tracked and
// uncoasted) lands on the hands holding the valve block even while the
// horn hides every hand landmark (the palms ride the forearm memory).
// Inside the same valve annulus as the hand grips it joins the fused
// witness at this reduced weight — seen hands (grip weights up to one
// each) outvote it, obscured hands leave it to turn the frame alone —
// and carries this modest confidence when it is the only witness. Like
// every witness it only TURNS the frame about the mouth, never drags it.
export const ARM_CROSSING_WITNESS_WEIGHT = 0.5;
export const ARM_CROSSING_CONFIDENCE = 0.3;
// THE WITNESSED BIAS LEARNS SLOWLY: a first measurement snaps, then
// each fused measurement blends in by this fraction — the horn's
// mounting angle against the face is quasi-static, so a wild
// reacquisition cannot swing the frame.
export const VALVE_BIAS_BLEND = 0.1;
// The facing direction is smoothed with its own slow blend
// (renormalized): a near-frontal face normal's horizontal flicker would
// otherwise swing the whole seat.
export const VALVE_DIRECTION_BLEND = 0.2;
// The witnessed direction can rotate through a full turn; do not constrain
// the facing bias to a quarter circle.
const MAX_BIAS_RADIANS = 2 * Math.PI;
export class ValveCrop {
  private context: CanvasRenderingContext2D | null;
  private facing = new FacingDirectionEstimator();
  private facingScore = 0;
  private stemReachEarSpans: number = VALVE_STEM_REACH_EAR_SPANS;
  private facingRay: {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  } | null = null;
  private leftValveRay: {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  } | null = null;
  private rightHandRay: {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  } | null = null;
  private valveStemWindow: {
    centerX: number;
    centerY: number;
    side: number;
  } | null = null;
  // The valve reader's latest estimates (valve 1 first), for dataset
  // capture and other consumers; null while hidden or without a reader.
  private estimates: ValveEstimate[] | null = null;
  private leftHandLandmarks: {
    wrist: { x: number; y: number };
    palm: { x: number; y: number };
    index: { x: number; y: number } | null;
    pinky: { x: number; y: number } | null;
  } | null = null;

  // Each valve's position as its distance from closed, measured inside
  // the captured window — null entries while that valve's lane has
  // nothing to read; null entirely while nothing is being read.
  get valveEstimates(): readonly ValveEstimate[] | null {
    return this.estimates;
  }

  get facingConfidence(): number {
    return this.facingScore;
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
    this.leftHandLandmarks = null;
    this.facingRay = null;
    this.leftValveRay = null;
    this.rightHandRay = null;
    this.valveStemWindow = null;
  }

  // Hides the inset and forgets the direction and the bias (camera
  // stop, cleared tracking).
  clear(): void {
    this.facing.reset();
    this.facingScore = 0;
    this.facingRay = null;
    this.leftValveRay = null;
    this.rightHandRay = null;
    this.valveStemWindow = null;
    this.stemReachEarSpans = VALVE_STEM_REACH_EAR_SPANS;
    this.hide();
  }

  // Crops the live frame around the valves — the square raised above the
  // seat at its fixed distance from the mouth along the facing
  // direction, so the three valves stay in view at any angle. `aspect`
  // is the video's width/height; `_aim` is the drawn instrument line
  // (kept for compatibility, unused); `pipe` is THE FOLLOWED TUBE (the
  // tube follower's held aim) — when one is located it IS the facing
  // direction, the stem window rides its measured contact and angle, and
  // its followed reach refines the held stem reach inside the bounds;
  // without one the face normal (bias-corrected by what the measurements
  // taught) and the hand witness orient the frame, and the delivered
  // mouth anchors it.
  update(
    face: FacePose | null, arms: readonly ArmPose[], aspect: number,
    _aim: AimLine | null = null, reader: ValveReader | null = null,
    pipe: PipeAim | null = null,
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
    const leftCandidates = candidates
      .filter(candidate => candidate.side === 'left');
    const rawLeftArm = arms.find(arm =>
      arm.side === 'left');
    const rawRightArm = arms.find(arm =>
      arm.side === 'right' &&
      arm.coasted !== true &&
      arm.wristSeen === true &&
      (arm.handConfidence ?? 0) >= 0.6 &&
      arm.palm);
    const visibleElbow = arms.find(arm =>
      arm.coasted !== true && arm.elbow)?.elbow ?? null;
    let leftGripY: number | null = null;
    let leftGripWeight = 0;
    let leftPalmX = 0;
    let leftPalmY = 0;
    let leftPalmWeight = 0;
    let leftWrist: ArmPose['wrist'] | null = null;
    let leftPalm: ArmPose['palm'] | null = null;
    let leftIndex: { x: number; y: number } | null = null;
    let leftPinky: { x: number; y: number } | null = null;
    for (const candidate of leftCandidates) {
      const grip = candidate.valveGrip;
      if (candidate.side === 'left') {
        const palmWeight = (candidate.handConfidence ?? 0) *
          Math.max(grip.weight, 0.1);
        leftWrist = leftWrist ?? candidate.wrist;
        leftPalm = leftPalm ?? candidate.palm;
        if (grip.index) {
          leftIndex = { x: grip.index.x, y: grip.index.y };
        }
        if (grip.pinky) {
          leftPinky = { x: grip.pinky.x, y: grip.pinky.y };
        }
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
    // THE FACING DIRECTION: fused by the dedicated estimator from the
    // followed tube (the truth when located), the hand witness (the
    // fused valve-candidate grips, both hands counting, raised onto the
    // valve block inside the estimator), and the face normal — the prior
    // the measurements calibrate, so occlusion holds the learned bias.
    // It adds no model or extra frame: the tube follower already ran and
    // every other input comes from the pose inference.
    const normal = face ? faceNormal(face, aspect) : null;
    const witness = (() => {
      let sumX = 0;
      let sumY = 0;
      let sumWeight = 0;
      let best = 0;
      for (const candidate of candidates) {
        const grip = candidate.valveGrip;
        const weight = grip.weight *
          (candidate.side === 'right' ? VALVE_RIGHT_WITNESS_WEIGHT : 1);
        sumX += grip.x * aspect * weight;
        sumY += grip.y * weight;
        sumWeight += weight;
        best = Math.max(best, candidate.handConfidence ?? 0);
      }
      // THE ARM ARROWS HELP POINT TO THE VALVE BLOCK: the crossing of the
      // two extended forearm lines lands on the gripping hands even while
      // the horn hides every hand landmark, so inside the valve annulus
      // it joins the fusion at its reduced weight (see
      // ARM_CROSSING_WITNESS_WEIGHT).
      const crossing = face ? armIntersectionPoint(arms) : null;
      if (crossing && face) {
        const distance = Math.hypot(
          (crossing.x - face.mouth.x) * aspect,
          crossing.y - face.mouth.y);
        if (distance >= VALVE_HAND_MIN_EAR_SPANS * earSpan &&
            distance <= VALVE_HAND_MAX_EAR_SPANS * earSpan) {
          sumX += crossing.x * aspect * ARM_CROSSING_WITNESS_WEIGHT;
          sumY += crossing.y * ARM_CROSSING_WITNESS_WEIGHT;
          sumWeight += ARM_CROSSING_WITNESS_WEIGHT;
          best = Math.max(best, ARM_CROSSING_CONFIDENCE);
        }
      }
      return sumWeight > 0
        ? { x: sumX / sumWeight, y: sumY / sumWeight, confidence: best }
        : null;
    })();
    const facing = this.facing.update({
      normal: normal ? { x: normal.x, y: normal.y } : null,
      pipe: pipe
        ? { dirX: pipe.dirX, dirY: pipe.dirY, coasted: pipe.coasted === true }
        : null,
      witness,
      mouthX,
      mouthY,
      earSpan,
      witnessRaiseEarSpans: VALVE_GRIP_RAISE_EAR_SPANS,
      minWitnessEarSpans: VALVE_MIN_WITNESS_EAR_SPANS,
      directionBlend: VALVE_DIRECTION_BLEND,
      biasBlend: VALVE_BIAS_BLEND,
      maxBiasRadians: MAX_BIAS_RADIANS,
      minForeshortening: VALVE_MIN_FORESHORTENING,
    });
    this.facingScore = facing.confidence;
    const direction = facing.direction;
    if (direction === null) {
      this.hide();
      return;
    }
    // THE STEM SEAT — along the FOLLOWED TUBE from its measured contact
    // when one is located: the tube is measured in the image, so its
    // reach is NOT foreshortened, and the followed reach (where the tube
    // ran out at the valve block) refines the held stem reach inside its
    // bounds. Without a tube, the fixed reach from the mouth along the
    // smoothed facing direction, foreshortened into the image by the
    // face normal's planar magnitude.
    if (pipe && Number.isFinite(pipe.reachEarSpans)) {
      const measured = Math.min(VALVE_STEM_REACH_MAX_EAR_SPANS,
        Math.max(VALVE_STEM_REACH_MIN_EAR_SPANS, pipe.reachEarSpans));
      this.stemReachEarSpans +=
        (measured - this.stemReachEarSpans) * VALVE_STEM_REACH_BLEND;
    }
    let stemOriginX = mouthX;
    let stemOriginY = mouthY;
    let stemDirection = direction;
    let stemReach =
      this.stemReachEarSpans * earSpan * facing.foreshortening;
    if (pipe) {
      const pipeNorm = Math.hypot(pipe.dirX, pipe.dirY);
      if (pipeNorm > 1e-6) {
        stemOriginX = pipe.anchor.x * aspect;
        stemOriginY = pipe.anchor.y;
        stemDirection = { x: pipe.dirX / pipeNorm, y: pipe.dirY / pipeNorm };
        stemReach = this.stemReachEarSpans * earSpan;
      }
    }
    const stemSeatX = stemOriginX + stemDirection.x * stemReach;
    const stemSeatY = stemOriginY + stemDirection.y * stemReach;
    // THE SEAT: the fixed reach from the mouth along the facing
    // direction, foreshortened into the image — the valve block is rigid
    // to the mouthpiece on the lips, so the valves and the fingers on
    // them sit here no matter which way the horn points.
    // Keep the seat geometry anchored to the mouth, but place the captured
    // square higher on screen to leave more room for the buttons/fingers.
    // The preview can ride a pose prediction; the reader instead looks a
    const hornMidX = (mouthX + stemSeatX) / 2;
    const hornMidY = (mouthY + stemSeatY) / 2;
    const cropCenterVideo01 = toScenePoint({
      x: hornMidX / aspect,
      y: hornMidY + VALVE_CROP_UP_EAR_SPANS * earSpan,
      z: 0,
    });
    const crop = Math.min(HORN_CROP_EAR_SPANS * earSpan * videoHeight,
      videoWidth, videoHeight);
    const sourceX = Math.min(
      Math.max(cropCenterVideo01.x * videoWidth - crop / 2, 0), videoWidth - crop);
    const sourceY = Math.min(
      Math.max(cropCenterVideo01.y * videoHeight - crop / 2, 0),
      videoHeight - crop);
    const valveBlockVideoX =
      (0.5 - stemSeatX / aspect) * videoWidth;
    const valveBlockVideoY =
      (0.5 - stemSeatY) * videoHeight;
    const stemWindowSideVideo =
      VALVE_STEM_WINDOW_EAR_SPANS * earSpan * videoHeight;
    this.valveStemWindow = {
      centerX: VALVE_CROP_PIXELS -
        ((valveBlockVideoX - sourceX) * VALVE_CROP_PIXELS / crop),
      centerY:
        (valveBlockVideoY - sourceY) * VALVE_CROP_PIXELS / crop,
      side: stemWindowSideVideo * VALVE_CROP_PIXELS / crop,
    };
    if (face) {
      const rayOrigin = face.mouth;
      const mouthVideoX = (0.5 - rayOrigin.x) * videoWidth;
      const mouthVideoY = (0.5 - rayOrigin.y) * videoHeight;
      const valveBlockVideoX =
        (0.5 - stemSeatX / aspect) * videoWidth;
      const valveBlockVideoY =
        (0.5 - stemSeatY) * videoHeight;
      const endVideoX = valveBlockVideoX;
      const endVideoY = valveBlockVideoY;
      const toInsetX = (videoX: number) =>
        VALVE_CROP_PIXELS -
        ((videoX - sourceX) * VALVE_CROP_PIXELS / crop);
      const toInsetY = (videoY: number) =>
        (videoY - sourceY) * VALVE_CROP_PIXELS / crop;
      this.facingRay = {
        startX: toInsetX(mouthVideoX),
        startY: toInsetY(mouthVideoY),
        endX: toInsetX(endVideoX),
        endY: toInsetY(endVideoY),
      };
    } else {
      this.facingRay = null;
    }
    // The frame-boundary clamp can change how far the actual seat is from
    // the square centre, so give the reader its measured in-window offset.
    this.canvas.classList.add('live');
    if (!leftWrist && rawLeftArm) leftWrist = rawLeftArm.wrist;
    if (!leftPalm && rawLeftArm) leftPalm = rawLeftArm.palm;
    if ((!leftIndex || !leftPinky) && rawLeftArm?.valveGrip) {
      if (!leftIndex && rawLeftArm.valveGrip.index) {
        leftIndex = { x: rawLeftArm.valveGrip.index.x,
          y: rawLeftArm.valveGrip.index.y };
      }
      if (!leftPinky && rawLeftArm.valveGrip.pinky) {
        leftPinky = { x: rawLeftArm.valveGrip.pinky.x,
          y: rawLeftArm.valveGrip.pinky.y };
      }
    }
    const sceneToInset = (point: { x: number; y: number }) => {
      const videoX = (0.5 - point.x) * videoWidth;
      const videoY = (0.5 - point.y) * videoHeight;
      return {
        x: Math.max(0, Math.min(VALVE_CROP_PIXELS,
          VALVE_CROP_PIXELS -
          ((videoX - sourceX) * VALVE_CROP_PIXELS / crop))),
        y: Math.max(0, Math.min(VALVE_CROP_PIXELS,
          ((videoY - sourceY) * VALVE_CROP_PIXELS / crop))),
      };
    };
    this.leftHandLandmarks = leftWrist && leftPalm
      ? {
          wrist: sceneToInset(leftWrist),
          palm: sceneToInset(leftPalm),
          index: leftIndex ? sceneToInset(leftIndex) : null,
          pinky: leftPinky ? sceneToInset(leftPinky) : null,
        }
      : null;
    if (visibleElbow || this.leftHandLandmarks?.palm) {
      const leftArrowStart = rawLeftArm
        ? sceneToInset(rawLeftArm.elbow)
        : visibleElbow
          ? sceneToInset(visibleElbow)
          : this.leftHandLandmarks?.palm;
      const leftArrowEnd = rawLeftArm
        ? sceneToInset(rawLeftArm.wrist)
        : leftArrowStart ?? null;
      if (!leftArrowStart) {
        this.leftValveRay = null;
      } else {
      this.leftValveRay = {
        startX: leftArrowStart.x,
        startY: leftArrowStart.y,
        endX: leftArrowEnd?.x ?? leftArrowStart.x,
        endY: leftArrowEnd?.y ?? leftArrowStart.y,
      };
      }
    } else {
      this.leftValveRay = null;
    }
    const rightElbowSource = rawRightArm?.elbow ?? visibleElbow;
    if (rightElbowSource) {
      const rightElbow = sceneToInset(rightElbowSource);
        const rightWrist = rawRightArm
          ? sceneToInset(rawRightArm.wrist)
          : rightElbow;
        this.rightHandRay = {
          startX: rightElbow.x,
          startY: rightElbow.y,
          endX: rightWrist.x,
          endY: rightWrist.y,
        };
    } else {
      this.rightHandRay = null;
    }
    const fingerWitness = leftPalmWeight > 0
      ? {
          left: {
            x: 0.5 - leftPalmX / leftPalmWeight,
            y: 0.5 - leftPalmY / leftPalmWeight,
          },
          handTopY: this.leftHandLandmarks
            ? Math.min(
                this.leftHandLandmarks.wrist.y,
                this.leftHandLandmarks.palm.y,
                this.leftHandLandmarks.index?.y ?? Infinity,
                this.leftHandLandmarks.pinky?.y ?? Infinity,
              )
            : 0,
          facingX: stemDirection.x,
          facingY: stemDirection.y,
          mouthX: face ? 0.5 - face.mouth.x : 0.5 - mouthX / aspect,
          mouthY: face ? 0.5 - face.mouth.y : 0.5 - mouthY,
        }
      : null;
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
    const stemWindow = this.valveStemWindow;
    if (stemWindow) {
      const half = stemWindow.side / 2;
      const x = Math.max(0, Math.min(
        VALVE_CROP_PIXELS - stemWindow.side,
        stemWindow.centerX - half));
      const y = Math.max(0, Math.min(
        VALVE_CROP_PIXELS - stemWindow.side,
        stemWindow.centerY - half));
      context.save();
      context.strokeStyle = 'rgba(0, 0, 0, 0.95)';
      context.lineWidth = 7;
      context.strokeRect(x, y, stemWindow.side, stemWindow.side);
      context.strokeStyle = '#00ffff';
      context.lineWidth = 3;
      context.setLineDash([6, 4]);
      context.strokeRect(x, y, stemWindow.side, stemWindow.side);
      context.restore();
    }
    const facingRay = this.facingRay;
    if (facingRay) {
      const startX = Math.max(0, Math.min(VALVE_CROP_PIXELS, facingRay.startX));
      const startY = Math.max(0, Math.min(VALVE_CROP_PIXELS, facingRay.startY));
      const endX = Math.max(0, Math.min(VALVE_CROP_PIXELS, facingRay.endX));
      const endY = Math.max(0, Math.min(VALVE_CROP_PIXELS, facingRay.endY));
      context.save();
      context.lineCap = 'round';
      context.strokeStyle = 'rgba(0, 0, 0, 0.95)';
      context.lineWidth = 6;
      context.beginPath();
      context.moveTo(startX, startY);
      context.lineTo(endX, endY);
      context.stroke();
      context.strokeStyle = '#ff00ff';
      context.lineWidth = 3;
      context.stroke();
      const dx = endX - startX;
      const dy = endY - startY;
      const length = Math.hypot(dx, dy);
      if (length > 8) {
        const ux = dx / length;
        const uy = dy / length;
        const nx = -uy;
        const ny = ux;
        const arrowLength = 10;
        context.beginPath();
        context.moveTo(endX, endY);
        context.lineTo(
          endX - ux * arrowLength + nx * arrowLength * 0.55,
          endY - uy * arrowLength + ny * arrowLength * 0.55);
        context.moveTo(endX, endY);
        context.lineTo(
          endX - ux * arrowLength - nx * arrowLength * 0.55,
          endY - uy * arrowLength - ny * arrowLength * 0.55);
        context.stroke();
      }
      context.restore();
    }
    const leftValveRay = this.leftValveRay;
    if (leftValveRay) {
      const startX = Math.max(0, Math.min(VALVE_CROP_PIXELS, leftValveRay.startX));
      const startY = Math.max(0, Math.min(VALVE_CROP_PIXELS, leftValveRay.startY));
      const endX = Math.max(0, Math.min(VALVE_CROP_PIXELS, leftValveRay.endX));
      const endY = Math.max(0, Math.min(VALVE_CROP_PIXELS, leftValveRay.endY));
      context.save();
      context.lineCap = 'round';
      context.strokeStyle = 'rgba(0, 0, 0, 0.95)';
      context.lineWidth = 7;
      context.beginPath();
      context.moveTo(startX, startY);
      context.lineTo(endX, endY);
      context.stroke();
      context.strokeStyle = '#00aaff';
      context.lineWidth = 3.5;
      context.stroke();
      const dx = endX - startX;
      const dy = endY - startY;
      const length = Math.hypot(dx, dy);
      if (length > 8) {
        const ux = dx / length;
        const uy = dy / length;
        const nx = -uy;
        const ny = ux;
        const arrowLength = 11;
        context.beginPath();
        context.moveTo(endX, endY);
        context.lineTo(
          endX - ux * arrowLength + nx * arrowLength * 0.55,
          endY - uy * arrowLength + ny * arrowLength * 0.55);
        context.moveTo(endX, endY);
        context.lineTo(
          endX - ux * arrowLength - nx * arrowLength * 0.55,
          endY - uy * arrowLength - ny * arrowLength * 0.55);
        context.stroke();
      }
      context.restore();
    }
    const rightHandRay = this.rightHandRay;
    if (rightHandRay) {
      const startX = Math.max(0, Math.min(VALVE_CROP_PIXELS, rightHandRay.startX));
      const startY = Math.max(0, Math.min(VALVE_CROP_PIXELS, rightHandRay.startY));
      const endX = Math.max(0, Math.min(VALVE_CROP_PIXELS, rightHandRay.endX));
      const endY = Math.max(0, Math.min(VALVE_CROP_PIXELS, rightHandRay.endY));
      context.save();
      context.lineCap = 'round';
      context.strokeStyle = 'rgba(0, 0, 0, 0.95)';
      context.lineWidth = 7;
      context.beginPath();
      context.moveTo(startX, startY);
      context.lineTo(endX, endY);
      context.stroke();
      context.strokeStyle = '#ffb000';
      context.lineWidth = 3.5;
      context.stroke();
      const dx = endX - startX;
      const dy = endY - startY;
      const length = Math.hypot(dx, dy);
      if (length > 8) {
        const ux = dx / length;
        const uy = dy / length;
        const nx = -uy;
        const ny = ux;
        const arrowLength = 11;
        context.beginPath();
        context.moveTo(endX, endY);
        context.lineTo(
          endX - ux * arrowLength + nx * arrowLength * 0.55,
          endY - uy * arrowLength + ny * arrowLength * 0.55);
        context.moveTo(endX, endY);
        context.lineTo(
          endX - ux * arrowLength - nx * arrowLength * 0.55,
          endY - uy * arrowLength - ny * arrowLength * 0.55);
        context.stroke();
      }
      context.restore();
    }
  }
}
