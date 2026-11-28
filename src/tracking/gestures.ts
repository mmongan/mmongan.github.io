// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Gesture recognition over HandPose frames. Gestures expose events, not
// per-frame booleans, and use hysteresis — the enter threshold is tighter
// than the exit threshold — so a hand hovering at the boundary cannot
// machine-gun start/end events. Distances are normalized by the hand's own
// palm size (wrist to middle knuckle), keeping thresholds independent of how
// close the hand is to the camera. Pure per-frame logic: no wall-clock
// state, so the standalone checks drive it with synthetic frames.

import type { Handedness, HandPose } from './handPose';
import { INDEX_TIP, MIDDLE_MCP, THUMB_TIP, WRIST, distance } from './handPose';

export interface PinchEvents {
  onPinchStart?: (handedness: Handedness) => void;
  onPinchEnd?: (handedness: Handedness) => void;
}

export class PinchDetector {
  private pinching = new Set<Handedness>();

  constructor(
    private events: PinchEvents,
    private enterRatio = 0.35,
    private exitRatio = 0.55,
  ) {}

  update(pose: HandPose): void {
    const thumb = pose.landmarks[THUMB_TIP];
    const index = pose.landmarks[INDEX_TIP];
    const wrist = pose.landmarks[WRIST];
    const knuckle = pose.landmarks[MIDDLE_MCP];
    if (!thumb || !index || !wrist || !knuckle) return;
    const palm = distance(wrist, knuckle);
    if (palm < 1e-6) return;
    const ratio = distance(thumb, index) / palm;
    if (!this.pinching.has(pose.handedness) && ratio < this.enterRatio) {
      this.pinching.add(pose.handedness);
      this.events.onPinchStart?.(pose.handedness);
    } else if (this.pinching.has(pose.handedness) && ratio > this.exitRatio) {
      this.pinching.delete(pose.handedness);
      this.events.onPinchEnd?.(pose.handedness);
    }
  }

  // A hand that leaves tracking ends its pinch rather than wedging it on.
  lost(handedness: Handedness): void {
    if (this.pinching.delete(handedness)) this.events.onPinchEnd?.(handedness);
  }

  isPinching(handedness: Handedness): boolean {
    return this.pinching.has(handedness);
  }
}
