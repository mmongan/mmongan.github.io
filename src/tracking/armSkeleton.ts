// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// A SKELETON stabilizes the body pose: real bones do not change length, but
// each tracked landmark jitters independently, stretching and shrinking the
// limbs frame to frame. Per side, the skeleton LEARNS the arm's segment
// lengths — upper arm (shoulder→elbow), forearm (elbow→wrist), and hand
// (wrist→palm) — with a slow blend, then REFITS every tracked pose onto
// those bones: the shoulder anchors the chain, and each joint keeps its
// tracked DIRECTION while taking the learned LENGTH. Directions stay
// responsive; lengths cannot jitter. FINGERS are deliberately NOT
// length-constrained — fingertips bend, so their wrist distance genuinely
// changes — they instead translate with the wrist's correction so the hand
// stays attached. Pure and dependency-free so the
// standalone check can drive it with synthetic poses.

import type { ArmPose, ScenePoint, Side } from './bodyPose';

// How fast the learned bone lengths adapt per tracked frame: slow, because
// real bones do not change — only the player's distance to the camera does,
// and that drifts over seconds.
export const LENGTH_BLEND = 0.02;
// Below this length a segment is degenerate: it neither teaches the
// skeleton nor gets refit (the raw point passes through).
export const MIN_SEGMENT = 1e-4;

interface BoneLengths {
  upperArm: number;
  forearm: number;
  hand: number;
}

const distance = (a: ScenePoint, b: ScenePoint): number =>
  Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// The next joint: the raw segment's DIRECTION from the corrected anchor, at
// the learned length. A degenerate direction or length passes the raw point
// through unchanged.
function refit(
  anchor: ScenePoint, rawFrom: ScenePoint, rawTo: ScenePoint, length: number,
): ScenePoint {
  const dx = rawTo.x - rawFrom.x;
  const dy = rawTo.y - rawFrom.y;
  const dz = rawTo.z - rawFrom.z;
  const raw = Math.hypot(dx, dy, dz);
  if (raw < MIN_SEGMENT || length < MIN_SEGMENT) {
    return { x: rawTo.x, y: rawTo.y, z: rawTo.z };
  }
  const scale = length / raw;
  return {
    x: anchor.x + dx * scale,
    y: anchor.y + dy * scale,
    z: anchor.z + dz * scale,
  };
}

// One learned bone length: a degenerate measurement teaches nothing, the
// first real one is adopted, and later ones blend in slowly.
function learn(current: number, measured: number): number {
  if (measured < MIN_SEGMENT) return current;
  if (current < MIN_SEGMENT) return measured;
  return lerp(current, measured, LENGTH_BLEND);
}

export class ArmSkeleton {
  private bones = new Map<Side, BoneLengths>();

  // Learns from the tracked pose and returns it refit onto the skeleton.
  constrain(pose: ArmPose): ArmPose {
    let bones = this.bones.get(pose.side);
    if (!bones) {
      bones = { upperArm: 0, forearm: 0, hand: 0 };
      this.bones.set(pose.side, bones);
    }
    bones.upperArm = learn(bones.upperArm, distance(pose.shoulder, pose.elbow));
    bones.forearm = learn(bones.forearm, distance(pose.elbow, pose.wrist));
    bones.hand = learn(bones.hand, distance(pose.wrist, pose.palm));
    const elbow = refit(pose.shoulder, pose.shoulder, pose.elbow, bones.upperArm);
    const wrist = refit(elbow, pose.elbow, pose.wrist, bones.forearm);
    const palm = refit(wrist, pose.wrist, pose.palm, bones.hand);
    // Fingers articulate freely but stay attached: they translate with the
    // wrist's correction.
    const dx = wrist.x - pose.wrist.x;
    const dy = wrist.y - pose.wrist.y;
    const dz = wrist.z - pose.wrist.z;
    const carry = (point: ScenePoint): ScenePoint =>
      ({ x: point.x + dx, y: point.y + dy, z: point.z + dz });
    return {
      ...pose, elbow, wrist, palm,
      thumb: carry(pose.thumb),
      index: carry(pose.index),
      pinky: carry(pose.pinky),
      hand: pose.hand?.map(carry),
    };
  }

  forget(): void {
    this.bones.clear();
  }
}
