// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE FACING DIRECTION — the one smoothed direction from the mouth toward
// the valve stem block, fused from three sources in strict order of
// trust. THE FOLLOWED TUBE (the tube follower's measured mouth-to-block
// chord) is the truth whenever it is locked: the horn IS where the
// pixels say it is. THE HAND WITNESS (the valve-candidate grips, fused
// and raised onto the valve block) is next: the hands hang on the horn,
// so their direction out of the mouth reads the pipe when no tube can be
// followed. THE FACE NORMAL is the prior that is always there — and the
// measurements never replace it so much as CALIBRATE it: whenever a
// measurement and the prior are both present, the estimator learns the
// quasi-static ANGLE BIAS between them (the horn's mounting angle
// against the face — snap on the first measurement, then a slow blend),
// so when every measurement drops out the facing is the prior ROTATED BY
// THE LEARNED BIAS: the frame keeps turning with the head through
// occlusion instead of jumping back to the uncorrected normal. The
// delivered direction is smoothed with an ADAPTIVE blend — slow against
// jitter, opening continuously with the size of the turn, so a real
// swing of the horn passes quickly while near-frontal flicker cannot
// swing the seat. No hand or tube ever supplies a POSITION here: sources
// only TURN the direction about the mouth.

export interface FacingPipe {
  dirX: number;
  dirY: number;
  coasted: boolean;
}

export interface FacingWitness {
  x: number;
  y: number;
  confidence: number;
}

export interface FacingDirectionInput {
  // The face normal's PLANAR part, unnormalized, in aspect-corrected
  // scene axes: its direction is the prior, its magnitude the
  // foreshortening of real lengths into the image.
  normal: { x: number; y: number } | null;
  // The followed tube's direction (the tube follower's held aim —
  // coasted marks a bridged miss, trusted slightly less).
  pipe: FacingPipe | null;
  // The fused grip point in absolute aspect-corrected scene coordinates,
  // with the fused confidence; raised onto the valve block here.
  witness: FacingWitness | null;
  mouthX: number;
  mouthY: number;
  earSpan: number;
  witnessRaiseEarSpans: number;
  minWitnessEarSpans: number;
  directionBlend: number;
  biasBlend: number;
  maxBiasRadians: number;
  minForeshortening: number;
}

export interface FacingDirectionResult {
  direction: { x: number; y: number } | null;
  targetDirection: { x: number; y: number } | null;
  foreshortening: number;
  confidence: number;
  bias: number | null;
}

// The adaptive blend: the base blend against jitter, opening
// CONTINUOUSLY with the size of the turn — from the base below the quiet
// angle up to the fast ceiling at the hard-turn angle — so there is no
// threshold for a hovering delta to flicker across.
const QUIET_TURN_RADIANS = (10 * Math.PI) / 180;
const HARD_TURN_RADIANS = (60 * Math.PI) / 180;
const HARD_TURN_BLEND = 0.85;

export function adaptiveDirectionBlend(
  current: { x: number; y: number },
  target: { x: number; y: number },
  baseBlend: number,
): number {
  const dot = Math.max(-1, Math.min(1,
    current.x * target.x + current.y * target.y));
  const delta = Math.acos(dot);
  if (delta <= QUIET_TURN_RADIANS) return baseBlend;
  const ramp = Math.min(1,
    (delta - QUIET_TURN_RADIANS) / (HARD_TURN_RADIANS - QUIET_TURN_RADIANS));
  return baseBlend + (HARD_TURN_BLEND - baseBlend) * ramp;
}

const wrapAngle = (angle: number): number =>
  Math.atan2(Math.sin(angle), Math.cos(angle));

export class FacingDirectionEstimator {
  private direction: { x: number; y: number } | null = null;
  private bias: number | null = null;
  private foreshortening: number | null = null;

  reset(): void {
    this.direction = null;
    this.bias = null;
    this.foreshortening = null;
  }

  update(input: FacingDirectionInput): FacingDirectionResult {
    // THE PRIOR: the planar face normal's direction; its magnitude only
    // feeds the foreshortening below.
    const planar = input.normal
      ? Math.hypot(input.normal.x, input.normal.y)
      : 0;
    const prior = input.normal && planar > 1e-6
      ? { x: input.normal.x / planar, y: input.normal.y / planar }
      : null;

    // THE WITNESS: the fused grip raised onto the valve block, taken
    // relative to the mouth — a raised witness still on the lips (a
    // head-on grip) has no usable angle and is dropped.
    let witness: FacingWitness | null = null;
    if (input.witness) {
      const relX = input.witness.x - input.mouthX;
      const relY = input.witness.y - input.mouthY +
        input.witnessRaiseEarSpans * input.earSpan;
      const norm = Math.hypot(relX, relY);
      if (norm >= input.minWitnessEarSpans * input.earSpan &&
          Number.isFinite(norm) && norm > 1e-6) {
        witness = {
          x: relX / norm,
          y: relY / norm,
          confidence: input.witness.confidence,
        };
      }
    }

    // THE MEASUREMENT, in order of trust: the followed tube, else the
    // hand witness. Either one both SETS the target and TEACHES the bias
    // against the prior.
    let measured: { x: number; y: number } | null = null;
    let confidence = 0;
    if (input.pipe) {
      const norm = Math.hypot(input.pipe.dirX, input.pipe.dirY);
      if (norm > 1e-6) {
        measured = { x: input.pipe.dirX / norm, y: input.pipe.dirY / norm };
        confidence = input.pipe.coasted ? 0.85 : 0.95;
      }
    }
    if (!measured && witness) {
      measured = { x: witness.x, y: witness.y };
      confidence = 0.55 + 0.3 * Math.max(0, Math.min(1, witness.confidence));
    }

    // THE BIAS: the horn's quasi-static mounting angle against the face —
    // snap on the first measurement, then a slow blend, clamped. It is
    // what survives occlusion: with no measurement the target is the
    // prior rotated by the learned bias.
    if (measured && prior) {
      const measuredBias = wrapAngle(
        Math.atan2(measured.y, measured.x) - Math.atan2(prior.y, prior.x));
      const clamped = Math.max(-input.maxBiasRadians,
        Math.min(input.maxBiasRadians, measuredBias));
      if (this.bias === null) {
        this.bias = clamped;
      } else {
        const delta = wrapAngle(clamped - this.bias);
        this.bias = Math.max(-input.maxBiasRadians,
          Math.min(input.maxBiasRadians,
            wrapAngle(this.bias + delta * input.biasBlend)));
      }
    }

    let target: { x: number; y: number } | null = measured;
    if (!target && prior) {
      const bias = this.bias ?? 0;
      const cos = Math.cos(bias);
      const sin = Math.sin(bias);
      target = {
        x: prior.x * cos - prior.y * sin,
        y: prior.x * sin + prior.y * cos,
      };
      confidence = 0.5;
    }
    if (!target && this.direction) {
      // Nothing at all this frame: hold the smoothed direction.
      confidence = 0.3;
    }

    if (target) {
      if (!this.direction) {
        this.direction = { x: target.x, y: target.y };
      } else {
        const blend = adaptiveDirectionBlend(
          this.direction, target, input.directionBlend);
        const blendedX = this.direction.x +
          blend * (target.x - this.direction.x);
        const blendedY = this.direction.y +
          blend * (target.y - this.direction.y);
        const blendedNorm = Math.hypot(blendedX, blendedY);
        if (blendedNorm > 1e-6) {
          this.direction = {
            x: blendedX / blendedNorm,
            y: blendedY / blendedNorm,
          };
        }
      }
    }

    // THE FORESHORTENING: real lengths along the horn project into the
    // image by the normal's planar magnitude, floored (a frontal face
    // cannot tell a camera-pointed bell from a side-angled horn) and
    // smoothed on the same slow blend.
    if (input.normal) {
      const targetForeshortening = Math.max(
        Math.min(1, planar), input.minForeshortening);
      this.foreshortening = this.foreshortening === null
        ? targetForeshortening
        : this.foreshortening +
          input.directionBlend *
          (targetForeshortening - this.foreshortening);
    }

    return {
      direction: this.direction
        ? { x: this.direction.x, y: this.direction.y }
        : null,
      targetDirection: target
        ? { x: target.x, y: target.y }
        : null,
      foreshortening: this.foreshortening ?? 1,
      confidence,
      bias: this.bias,
    };
  }
}
