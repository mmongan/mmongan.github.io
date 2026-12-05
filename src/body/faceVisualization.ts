// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The REAL face traced from the tracked CONTOURS — pure line work, no dots:
// the FACE OVAL and both EYE outlines in lavender, the LIPS rings in coral,
// and a nose bridge from between the tracked eye centres down to the
// tracked nose tip with a small base bar across it. Every curve is the face
// mesh's own tracked outline, so the drawn face LIES ON the camera image
// and turns, tilts, and scales with it — nothing is seated or clamped
// except the GUARDED LIPS (under the mouthpiece guard the tracker delivers
// the lips rings at their remembered head-frame seats), because the
// contours are measurements of one connected face. Built from
// the smoothed scene-convention FacePose, never raw detector output. The
// line systems are (re)built when the contour ring sizes first arrive or
// change (the sizes come from the tracker's data, never hardcoded here) and
// reposed in place every other frame; the whole face hides when no face is
// tracked, a contour is missing, or the ear span is degenerate.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { FaceContours, FacePose, ScenePoint } from '../tracking/bodyPose';
import {
  FACE_KEYPOINT_COUNT, FACE_LEFT_EAR, FACE_LEFT_EYE, FACE_NOSE,
  FACE_RIGHT_EAR, FACE_RIGHT_EYE,
} from '../tracking/bodyPose';
import { landmarkToWorld } from './armVisualization';

const FACE_COLOR = '#b388ff';
const MOUTH_COLOR = '#ff7a66';
// Half-width of the little bar under the nose tip, in ear-span fractions
// (the one drawn element the mesh has no outline for).
const NOSE_BASE = 0.07;

const polyline = (points: number) =>
  Array.from({ length: points }, () => new Vector3());

export class FaceVisualization {
  private root: TransformNode;
  // Lavender: the face oval, the two eye outlines, the nose bridge, and the
  // nose base bar. Coral: the lips rings. Built lazily from the first
  // contours' ring sizes and rebuilt if those sizes ever change.
  private features: LinesMesh | null = null;
  private featurePoints: Vector3[][] = [];
  private mouthLine: LinesMesh | null = null;
  private mouthPoints: Vector3[][] = [];
  private signature = '';
  private world = Array.from({ length: FACE_KEYPOINT_COUNT }, () => new Vector3());

  constructor(private scene: Scene) {
    this.root = new TransformNode('faceDetection', this.scene);
    this.root.setEnabled(false);
  }

  update(face: FacePose | null, aspect: number): void {
    const contours = face?.contours;
    if (!face || !contours || contours.oval.length < 2 ||
        contours.rightEye.length < 2 || contours.leftEye.length < 2 ||
        contours.lips.length === 0) {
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
    // The ear line sizes the nose base bar and guards a degenerate face.
    let sideX = leftEar.x - rightEar.x;
    let sideY = leftEar.y - rightEar.y;
    const span = Math.hypot(sideX, sideY);
    if (span < 1e-6) {
      this.root.setEnabled(false);
      return;
    }
    sideX /= span;
    sideY /= span;
    this.ensureSystems(contours);
    // The traced outlines: each ring filled point-for-point and closed back
    // onto its first point.
    const fillRing = (line: Vector3[] | undefined, ring: ScenePoint[]) => {
      ring.forEach((point, index) => {
        const slot = line?.[index];
        if (slot) landmarkToWorld(point, aspect, slot);
      });
      const closing = line?.[ring.length];
      const first = ring[0];
      if (closing && first) landmarkToWorld(first, aspect, closing);
    };
    fillRing(this.featurePoints[0], contours.oval);
    fillRing(this.featurePoints[1], contours.rightEye);
    fillRing(this.featurePoints[2], contours.leftEye);
    // The nose: a bridge from between the tracked eye centres down to the
    // tracked nose tip, and a base bar across the tip along the ear line.
    const bridge = this.featurePoints[3];
    bridge?.[0]?.set(
      (rightEye.x + leftEye.x) / 2, (rightEye.y + leftEye.y) / 2,
      (rightEye.z + leftEye.z) / 2);
    bridge?.[1]?.copyFrom(nose);
    const base = this.featurePoints[4];
    const baseHalf = span * NOSE_BASE;
    base?.[0]?.set(
      nose.x - sideX * baseHalf, nose.y - sideY * baseHalf, nose.z);
    base?.[1]?.set(
      nose.x + sideX * baseHalf, nose.y + sideY * baseHalf, nose.z);
    contours.lips.forEach((ring, index) =>
      fillRing(this.mouthPoints[index], ring));
    if (this.features) {
      CreateLineSystem(this.features.name, {
        lines: this.featurePoints, instance: this.features,
      }, this.scene);
    }
    if (this.mouthLine) {
      CreateLineSystem(this.mouthLine.name, {
        lines: this.mouthPoints, instance: this.mouthLine,
      }, this.scene);
    }
    this.root.setEnabled(true);
  }

  // (Re)builds the line systems to the contours' ring sizes: built on the
  // first tracked face, rebuilt only if the ring sizes ever change (the
  // instance repose above needs identical topology).
  private ensureSystems(contours: FaceContours): void {
    const signature = [
      contours.oval.length, contours.rightEye.length, contours.leftEye.length,
      ...contours.lips.map(ring => ring.length),
    ].join(',');
    if (signature === this.signature && this.features && this.mouthLine) return;
    this.features?.dispose();
    this.mouthLine?.dispose();
    this.featurePoints = [
      polyline(contours.oval.length + 1),
      polyline(contours.rightEye.length + 1),
      polyline(contours.leftEye.length + 1),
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
    this.mouthPoints = contours.lips.map(ring => polyline(ring.length + 1));
    this.mouthLine = CreateLineSystem('faceMouth', {
      lines: this.mouthPoints, updatable: true,
    }, this.scene);
    this.mouthLine.parent = this.root;
    this.mouthLine.color = Color3.FromHexString(MOUTH_COLOR);
    this.mouthLine.isPickable = false;
    this.signature = signature;
  }
}
