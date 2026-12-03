// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// STYLIZED face drawn from the six tracked keypoints — no dots: a head
// ellipse passing through the ears (tilting with the ear line), a circle at
// each eye, a nose bridge from between the eyes down to the nose tip with a
// small base bar, and a coral SMILE arc through the mouth centre. Pure line
// work, consistent with the arms. Everything is sized by the ear-to-ear
// span so the face scales with the player, built from the smoothed
// scene-convention FacePose, never raw detector output. Line systems are
// created once and reposed per frame; the whole face hides when no face is
// detected or the ear span is degenerate.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { FacePose } from '../tracking/bodyPose';
import {
  FACE_KEYPOINT_COUNT, FACE_LEFT_EAR, FACE_NOSE, FACE_RIGHT_EAR,
} from '../tracking/bodyPose';
import { landmarkToWorld } from './armVisualization';

const FACE_COLOR = '#b388ff';
const MOUTH_COLOR = '#ff7a66';
// BlazeFace keypoints 0/1 are the right and left eye.
const FACE_RIGHT_EYE = 0;
const FACE_LEFT_EYE = 1;
// Feature proportions, as fractions of the ear-to-ear span.
const HEAD_WIDTH = 0.55;   // head ellipse semi-axis along the ear line
const HEAD_HEIGHT = 0.66;  // …and across it
const EYE_RADIUS = 0.09;
const NOSE_BASE = 0.07;    // half-width of the little bar under the nose
const MOUTH_WIDTH = 0.22;  // half-width of the smile
const MOUTH_CURL = 0.08;   // how far the smile's corners curl up
// Sampling of the curved features.
const HEAD_SEGMENTS = 24;
const EYE_SEGMENTS = 12;
const MOUTH_SEGMENTS = 12;

const polyline = (points: number) =>
  Array.from({ length: points }, () => new Vector3());

export class FaceVisualization {
  private root: TransformNode;
  private features: LinesMesh;
  private featurePoints: Vector3[][];
  private mouthLine: LinesMesh;
  private mouthPoints: Vector3[][];
  private world = Array.from({ length: FACE_KEYPOINT_COUNT }, () => new Vector3());
  private mouthWorld = new Vector3();

  constructor(private scene: Scene) {
    this.root = new TransformNode('faceDetection', this.scene);
    this.root.setEnabled(false);
    // Head ring, two eye rings, nose bridge, nose base — one lavender
    // system; the smile is its own coral system.
    this.featurePoints = [
      polyline(HEAD_SEGMENTS + 1),
      polyline(EYE_SEGMENTS + 1),
      polyline(EYE_SEGMENTS + 1),
      polyline(2),
      polyline(2),
    ];
    this.features = CreateLineSystem('faceFeatures', {
      lines: this.featurePoints, updatable: true,
    }, this.scene);
    this.features.parent = this.root;
    this.features.color = Color3.FromHexString(FACE_COLOR);
    this.features.alpha = 0.8;
    this.features.isPickable = false;
    this.mouthPoints = [polyline(MOUTH_SEGMENTS + 1)];
    this.mouthLine = CreateLineSystem('faceMouth', {
      lines: this.mouthPoints, updatable: true,
    }, this.scene);
    this.mouthLine.parent = this.root;
    this.mouthLine.color = Color3.FromHexString(MOUTH_COLOR);
    this.mouthLine.isPickable = false;
  }

  update(face: FacePose | null, aspect: number): void {
    if (!face) {
      this.root.setEnabled(false);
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
      this.root.setEnabled(false);
      return;
    }
    const mouth = landmarkToWorld(face.mouth, aspect, this.mouthWorld);
    // The face's frame: SIDE along the ear line, UP perpendicular to it in
    // the view plane (screen-up), so every feature tilts with the head. All
    // features draw at the ears' depth.
    let sideX = leftEar.x - rightEar.x;
    let sideY = leftEar.y - rightEar.y;
    const span = Math.hypot(sideX, sideY);
    if (span < 1e-6) {
      this.root.setEnabled(false);
      return;
    }
    sideX /= span;
    sideY /= span;
    let upX = -sideY;
    let upY = sideX;
    if (upY < 0) {
      upX = -upX;
      upY = -upY;
    }
    const depth = (rightEar.z + leftEar.z) / 2;
    const set = (
      target: Vector3 | undefined,
      baseX: number, baseY: number, alongSide: number, alongUp: number,
    ) => target?.set(
      baseX + sideX * alongSide + upX * alongUp,
      baseY + sideY * alongSide + upY * alongUp,
      depth);
    // Head: an ellipse through the ears, centred between them.
    const headX = (rightEar.x + leftEar.x) / 2;
    const headY = (rightEar.y + leftEar.y) / 2;
    const head = this.featurePoints[0];
    for (let segment = 0; segment <= HEAD_SEGMENTS; segment++) {
      const angle = (segment / HEAD_SEGMENTS) * Math.PI * 2;
      set(head?.[segment], headX, headY,
        Math.cos(angle) * span * HEAD_WIDTH,
        Math.sin(angle) * span * HEAD_HEIGHT);
    }
    // Eyes: a circle at each eye keypoint.
    const drawEye = (ring: Vector3[] | undefined, eye: Vector3) => {
      for (let segment = 0; segment <= EYE_SEGMENTS; segment++) {
        const angle = (segment / EYE_SEGMENTS) * Math.PI * 2;
        set(ring?.[segment], eye.x, eye.y,
          Math.cos(angle) * span * EYE_RADIUS,
          Math.sin(angle) * span * EYE_RADIUS);
      }
    };
    drawEye(this.featurePoints[1], rightEye);
    drawEye(this.featurePoints[2], leftEye);
    // Nose: the bridge from between the eyes to the tip, and a base bar.
    const bridge = this.featurePoints[3];
    bridge?.[0]?.set(
      (rightEye.x + leftEye.x) / 2, (rightEye.y + leftEye.y) / 2, depth);
    bridge?.[1]?.set(nose.x, nose.y, depth);
    const base = this.featurePoints[4];
    set(base?.[0], nose.x, nose.y, -span * NOSE_BASE, 0);
    set(base?.[1], nose.x, nose.y, span * NOSE_BASE, 0);
    // The smile: an arc through the mouth centre, corners curling up.
    const smile = this.mouthPoints[0];
    for (let segment = 0; segment <= MOUTH_SEGMENTS; segment++) {
      const t = (segment / MOUTH_SEGMENTS) * 2 - 1;
      set(smile?.[segment], mouth.x, mouth.y,
        t * span * MOUTH_WIDTH, t * t * span * MOUTH_CURL);
    }
    CreateLineSystem(this.features.name, {
      lines: this.featurePoints, instance: this.features,
    }, this.scene);
    CreateLineSystem(this.mouthLine.name, {
      lines: this.mouthPoints, instance: this.mouthLine,
    }, this.scene);
    this.root.setEnabled(true);
  }
}
