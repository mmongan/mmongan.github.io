// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keeps arms tracked through brief occlusions: when the pose tracker loses
// an arm (blocked by the instrument, the body, or the frame edge), the arm
// dead-reckons from its last tracked pose instead of vanishing. Per-point
// velocity (elbow, wrist, palm) is measured between consecutive tracked
// frames and decays exponentially while coasting, so total drift is bounded
// (at most velocity × VELOCITY_DECAY_MS) and an arm obscured at rest holds
// its spot. Predicted poses are marked `coasted` — consumers render them as
// ghosts — and an arm obscured longer than COAST_MS is released. THE
// MOTION-ENERGY GATE can FREEZE THAT CLOCK: when the optional `still`
// callback reports the image holding still around the lost arm (the
// MotionGate in motionGate.ts — a lost arm in a still window is a player
// holding the pose behind the instrument, not an arm gone), the frozen
// time counts against neither the coast window nor the drift, so an arm
// obscured at rest stays held INDEFINITELY and only unfrozen (moving)
// time ages it toward release. Predictions are computed fresh from the
// last tracked anchor each frame, keyed on frame timestamps alone (never
// the wall clock), so identical frame sequences coast identically and the
// standalone checks can assert exact positions.

import type { ArmPose, ScenePoint, Side } from './bodyPose';
import { ARM_POINT_KEYS } from './bodyPose';

export const COAST_MS = 700;
export const VELOCITY_DECAY_MS = 150;
// Velocity is only trusted between tracked frames this close together; an
// arm reappearing after a longer gap rebases with zero velocity.
export const VELOCITY_GAP_MS = 250;

type ArmPointKey = (typeof ARM_POINT_KEYS)[number];

interface CoastState {
  pose: ArmPose;
  velocities: Record<ArmPointKey, ScenePoint>; // scene units per millisecond
  // Milliseconds of the miss spent provably STILL (the motion gate):
  // subtracted from the coast clock, so frozen time neither drifts nor
  // expires the arm.
  frozenMs: number;
  // The last timestamp this missing side was aged at, so each slice of
  // miss time is classified (still or moving) exactly once.
  lastMissMs: number;
}

const ZERO: ScenePoint = { x: 0, y: 0, z: 0 };

function pointVelocity(current: ScenePoint, prior: ScenePoint, gap: number): ScenePoint {
  return {
    x: (current.x - prior.x) / gap,
    y: (current.y - prior.y) / gap,
    z: (current.z - prior.z) / gap,
  };
}

export class ArmCoaster {
  private states = new Map<Side, CoastState>();

  // Passes tracked arms through and appends a coasted pose for each known
  // arm missing from this frame, until its coast window expires. The
  // optional `still` callback is the MOTION-ENERGY GATE: handed the lost
  // arm's last tracked pose, a true answer marks this slice of the miss as
  // provably still, freezing the coast clock (no drift, no aging) for it.
  apply(
    arms: ArmPose[], timestampMs: number,
    still?: (pose: ArmPose) => boolean,
  ): ArmPose[] {
    const result: ArmPose[] = [];
    const present = new Set<Side>();
    for (const arm of arms) {
      present.add(arm.side);
      const last = this.states.get(arm.side);
      const gap = last ? arm.timestampMs - last.pose.timestampMs : Infinity;
      const trusted = last && gap > 0 && gap < VELOCITY_GAP_MS;
      const velocities = {
        shoulder: trusted ? pointVelocity(arm.shoulder, last.pose.shoulder, gap) : ZERO,
        elbow: trusted ? pointVelocity(arm.elbow, last.pose.elbow, gap) : ZERO,
        wrist: trusted ? pointVelocity(arm.wrist, last.pose.wrist, gap) : ZERO,
        palm: trusted ? pointVelocity(arm.palm, last.pose.palm, gap) : ZERO,
      };
      this.states.set(arm.side, {
        pose: arm, velocities, frozenMs: 0, lastMissMs: arm.timestampMs,
      });
      result.push(arm);
    }
    for (const [side, state] of this.states) {
      if (present.has(side)) continue;
      // Each slice of miss time is classified exactly once: still slices
      // freeze the clock, moving slices age it.
      const slice = timestampMs - state.lastMissMs;
      if (slice <= 0) continue;
      if (still?.(state.pose)) state.frozenMs += slice;
      state.lastMissMs = timestampMs;
      const sinceTracked = Math.max(
        0, timestampMs - state.pose.timestampMs - state.frozenMs);
      if (sinceTracked > COAST_MS) {
        this.states.delete(side);
        continue;
      }
      // Decaying velocity integrates to a bounded drift from the anchor.
      const drift = VELOCITY_DECAY_MS * (1 - Math.exp(-sinceTracked / VELOCITY_DECAY_MS));
      const predict = (key: ArmPointKey): ScenePoint => ({
        x: state.pose[key].x + state.velocities[key].x * drift,
        y: state.pose[key].y + state.velocities[key].y * drift,
        z: state.pose[key].z + state.velocities[key].z * drift,
      });
      result.push({
        side,
        shoulder: predict('shoulder'),
        elbow: predict('elbow'),
        wrist: predict('wrist'),
        palm: predict('palm'),
        timestampMs,
        coasted: true,
      });
    }
    return result;
  }

  forget(): void {
    this.states.clear();
  }
}
