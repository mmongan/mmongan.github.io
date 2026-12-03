// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keeps arms tracked through brief occlusions: when the pose tracker loses
// an arm (blocked by the instrument, the body, or the frame edge), the arm
// dead-reckons from its last tracked pose instead of vanishing. Per-point
// velocity (elbow, wrist, palm) is measured between consecutive tracked
// frames and decays exponentially while coasting, so total drift is bounded
// (at most velocity × VELOCITY_DECAY_MS) and an arm obscured at rest holds
// its spot. Predicted poses are marked `coasted` — consumers render them as
// ghosts — and an arm obscured longer than COAST_MS is released. Predictions
// are computed fresh from the last tracked anchor each frame, keyed on frame
// timestamps alone (never the wall clock), so identical frame sequences
// coast identically and the standalone checks can assert exact positions.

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
  // arm missing from this frame, until its coast window expires.
  apply(arms: ArmPose[], timestampMs: number): ArmPose[] {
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
        thumb: trusted ? pointVelocity(arm.thumb, last.pose.thumb, gap) : ZERO,
        index: trusted ? pointVelocity(arm.index, last.pose.index, gap) : ZERO,
        pinky: trusted ? pointVelocity(arm.pinky, last.pose.pinky, gap) : ZERO,
      };
      this.states.set(arm.side, { pose: arm, velocities });
      result.push(arm);
    }
    for (const [side, state] of this.states) {
      if (present.has(side)) continue;
      const sinceTracked = timestampMs - state.pose.timestampMs;
      if (sinceTracked <= 0) continue;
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
        thumb: predict('thumb'),
        index: predict('index'),
        pinky: predict('pinky'),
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
