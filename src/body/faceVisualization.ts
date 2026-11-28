// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Shows the face detection in the scene: BlazeFace's six keypoints — eyes,
// nose tip, mouth centre, ear tragions — as lavender dots joined by a face
// outline (ear–eye–nose–eye–ear, plus nose-to-mouth), with the mouth, the
// trumpet's anchor, marked by a larger coral sphere. Built from the smoothed
// scene-convention FacePose, never raw detector output. Meshes are created
// once and reposed per frame; the whole rig hides when no face is detected.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { FacePose } from '../tracking/bodyPose';
import { FACE_KEYPOINT_COUNT, FACE_NOSE } from '../tracking/bodyPose';
import { landmarkToWorld } from './armVisualization';

const KEYPOINT_DIAMETER = 0.12;
const MOUTH_DIAMETER = 0.22;
const FACE_COLOR = '#b388ff';
const MOUTH_COLOR = '#ff7a66';
// Outline order across the face: right ear, right eye, nose, left eye,
// left ear (keypoint indices), plus a nose-to-mouth segment.
const PROFILE: readonly number[] = [4, 0, FACE_NOSE, 1, 5];

export class FaceVisualization {
  private root: TransformNode;
  private dots: Mesh[];
  private mouthAnchor: Mesh;
  private outline: LinesMesh;
  private outlinePoints: Vector3[][];

  constructor(private scene: Scene) {
    this.root = new TransformNode('faceDetection', this.scene);
    this.root.setEnabled(false);
    const faceMaterial = new StandardMaterial('faceKeypointMaterial', this.scene);
    faceMaterial.emissiveColor = Color3.FromHexString(FACE_COLOR);
    faceMaterial.disableLighting = true;
    faceMaterial.alpha = 0.9;
    this.dots = Array.from({ length: FACE_KEYPOINT_COUNT }, (_, index) => {
      const dot = CreateSphere(`faceKeypoint-${index}`, {
        diameter: KEYPOINT_DIAMETER, segments: 8,
      }, this.scene);
      dot.parent = this.root;
      dot.material = faceMaterial;
      dot.isPickable = false;
      return dot;
    });
    const mouthMaterial = new StandardMaterial('faceMouthMaterial', this.scene);
    mouthMaterial.emissiveColor = Color3.FromHexString(MOUTH_COLOR);
    mouthMaterial.disableLighting = true;
    mouthMaterial.alpha = 0.85;
    this.mouthAnchor = CreateSphere('faceMouthAnchor', {
      diameter: MOUTH_DIAMETER, segments: 10,
    }, this.scene);
    this.mouthAnchor.parent = this.root;
    this.mouthAnchor.material = mouthMaterial;
    this.mouthAnchor.isPickable = false;
    // Profile segments plus the nose-to-mouth drop.
    this.outlinePoints = Array.from(
      { length: PROFILE.length }, () => [new Vector3(), new Vector3()]);
    this.outline = CreateLineSystem('faceOutline', {
      lines: this.outlinePoints, updatable: true,
    }, this.scene);
    this.outline.parent = this.root;
    this.outline.color = Color3.FromHexString(FACE_COLOR);
    this.outline.alpha = 0.6;
    this.outline.isPickable = false;
  }

  update(face: FacePose | null, aspect: number): void {
    if (!face) {
      this.root.setEnabled(false);
      return;
    }
    this.root.setEnabled(true);
    face.keypoints.forEach((point, index) => {
      const dot = this.dots[index];
      if (dot) landmarkToWorld(point, aspect, dot.position);
    });
    landmarkToWorld(face.mouth, aspect, this.mouthAnchor.position);
    for (let segment = 0; segment < PROFILE.length - 1; segment++) {
      const from = this.dots[PROFILE[segment] ?? 0];
      const to = this.dots[PROFILE[segment + 1] ?? 0];
      const points = this.outlinePoints[segment];
      if (!from || !to || !points) continue;
      points[0]?.copyFrom(from.position);
      points[1]?.copyFrom(to.position);
    }
    const nose = this.dots[FACE_NOSE];
    const drop = this.outlinePoints[PROFILE.length - 1];
    if (nose && drop) {
      drop[0]?.copyFrom(nose.position);
      drop[1]?.copyFrom(this.mouthAnchor.position);
    }
    CreateLineSystem(this.outline.name, {
      lines: this.outlinePoints, instance: this.outline,
    }, this.scene);
  }
}
