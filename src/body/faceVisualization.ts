// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The drawn face — pure line work, no dots, built from the POSE MODEL'S
// five face keypoints alone (the dedicated face mesh and its traced
// contours — oval, eyes, lips — were REMOVED with the face landmarker for
// its inference cost): a NOSE BRIDGE from between the tracked eye centres
// down to the tracked nose tip, with a small base bar across the tip along
// the ear line, sized on the ear span. The glyph turns, tilts, and scales
// with the tracked head, so it lies ON the camera image like everything
// else drawn. Built from the smoothed scene-convention FacePose, never raw
// detector output; tracked points go through landmarkToWorld, the one
// scene placement of a tracked point. One line system of fixed topology,
// created once and reposed per frame, never rebuilt; the whole face hides
// when no face is tracked or the ear span is degenerate.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { FacePose } from '../tracking/bodyPose';
import {
  FACE_KEYPOINT_COUNT, FACE_LEFT_EAR, FACE_LEFT_EYE, FACE_NOSE,
  FACE_RIGHT_EAR, FACE_RIGHT_EYE,
} from '../tracking/bodyPose';
import { landmarkToWorld } from './armVisualization';

const FACE_COLOR = '#b388ff';
// Half-width of the little bar under the nose tip, in ear-span fractions.
const NOSE_BASE = 0.07;

export class FaceVisualization {
  private features: LinesMesh;
  // The bridge (eye midpoint → nose tip) and the base bar across the tip.
  private featurePoints = [
    [new Vector3(), new Vector3()],
    [new Vector3(), new Vector3()],
  ];
  private world = Array.from(
    { length: FACE_KEYPOINT_COUNT }, () => new Vector3());

  constructor(private scene: Scene) {
    this.features = CreateLineSystem('faceFeatures', {
      lines: this.featurePoints, updatable: true,
    }, this.scene);
    this.features.color = Color3.FromHexString(FACE_COLOR);
    this.features.alpha = 0.8;
    this.features.isPickable = false;
    this.features.setEnabled(false);
  }

  update(face: FacePose | null, aspect: number): void {
    if (!face) {
      this.features.setEnabled(false);
      return;
    }
    face.keypoints.forEach((point, index) => {
      const slot = this.world[index];
      if (slot) landmarkToWorld(point, aspect, slot);
    });
    const rightEar = this.world[FACE_RIGHT_EAR];
    const leftEar = this.world[FACE_LEFT_EAR];
    const rightEye = this.world[FACE_RIGHT_EYE];
    const leftEye = this.world[FACE_LEFT_EYE];
    const nose = this.world[FACE_NOSE];
    if (!rightEar || !leftEar || !rightEye || !leftEye || !nose) {
      this.features.setEnabled(false);
      return;
    }
    // The ear line sizes the nose base bar and guards a degenerate face.
    let sideX = leftEar.x - rightEar.x;
    let sideY = leftEar.y - rightEar.y;
    const span = Math.hypot(sideX, sideY);
    if (span < 1e-6) {
      this.features.setEnabled(false);
      return;
    }
    sideX /= span;
    sideY /= span;
    // The bridge: from between the tracked eye centres down to the tracked
    // nose tip; the base bar crosses the tip along the ear line.
    const bridge = this.featurePoints[0];
    bridge?.[0]?.set(
      (rightEye.x + leftEye.x) / 2, (rightEye.y + leftEye.y) / 2,
      (rightEye.z + leftEye.z) / 2);
    bridge?.[1]?.copyFrom(nose);
    const base = this.featurePoints[1];
    const baseHalf = span * NOSE_BASE;
    base?.[0]?.set(
      nose.x - sideX * baseHalf, nose.y - sideY * baseHalf, nose.z);
    base?.[1]?.set(
      nose.x + sideX * baseHalf, nose.y + sideY * baseHalf, nose.z);
    CreateLineSystem('faceFeatures', {
      lines: this.featurePoints, instance: this.features,
    }, this.scene);
    this.features.setEnabled(true);
  }
}
