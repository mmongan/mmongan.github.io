// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// 3D visualization of tracked hands: 21 joint spheres and a skeleton line
// system per hand, built from scene-space HandPose frames (never raw
// MediaPipe results). Left is always cyan, right always gold. Meshes are
// created once and repositioned per frame; a hand that leaves tracking is
// disabled, not disposed.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { HandPose, Handedness } from '../tracking/handPose';
import { HAND_CONNECTIONS, HAND_LANDMARK_COUNT } from '../tracking/handPose';

// Scene units spanned by the camera view's height; width follows the video's
// aspect ratio so hands keep their on-camera proportions.
const VIEW_HEIGHT = 7;
const JOINT_DIAMETER = 0.16;
const HAND_COLORS: Record<Handedness, string> = {
  left: '#4fd9e0',
  right: '#ffc83d',
};

interface HandVisual {
  root: TransformNode;
  joints: Mesh[];
  bones: LinesMesh;
  bonePoints: Vector3[][];
  material: StandardMaterial;
  baseColor: Color3;
}

export class HandVisualization {
  private visuals = new Map<Handedness, HandVisual>();

  constructor(private scene: Scene) {
    (['left', 'right'] as const).forEach(handedness => {
      this.visuals.set(handedness, this.createHand(handedness));
    });
  }

  private createHand(handedness: Handedness): HandVisual {
    const root = new TransformNode(`hand-${handedness}`, this.scene);
    root.setEnabled(false);
    const baseColor = Color3.FromHexString(HAND_COLORS[handedness]);
    const material = new StandardMaterial(`hand-${handedness}-material`, this.scene);
    material.diffuseColor = baseColor;
    material.emissiveColor = baseColor.scale(0.35);
    material.specularColor = Color3.Black();
    const joints = Array.from({ length: HAND_LANDMARK_COUNT }, (_, index) => {
      const joint = CreateSphere(`hand-${handedness}-joint-${index}`, {
        diameter: JOINT_DIAMETER,
        segments: 8,
      }, this.scene);
      joint.parent = root;
      joint.material = material;
      joint.isPickable = false;
      return joint;
    });
    const bonePoints = HAND_CONNECTIONS.map(() => [new Vector3(), new Vector3()]);
    const bones = CreateLineSystem(`hand-${handedness}-bones`, {
      lines: bonePoints,
      updatable: true,
    }, this.scene);
    bones.parent = root;
    bones.color = baseColor;
    bones.isPickable = false;
    return { root, joints, bones, bonePoints, material, baseColor };
  }

  // Repositions both hands from this frame's poses; hands absent from the
  // frame are hidden. `aspect` is the video's width/height.
  update(hands: HandPose[], aspect: number): void {
    const present = new Set<Handedness>();
    for (const hand of hands) {
      const visual = this.visuals.get(hand.handedness);
      if (!visual) continue;
      present.add(hand.handedness);
      visual.root.setEnabled(true);
      const width = VIEW_HEIGHT * aspect;
      hand.landmarks.forEach((point, index) => {
        visual.joints[index]?.position.set(
          point.x * width, point.y * VIEW_HEIGHT, point.z * width);
      });
      HAND_CONNECTIONS.forEach(([from, to], index) => {
        const segment = visual.bonePoints[index];
        const start = visual.joints[from];
        const end = visual.joints[to];
        if (!segment || !start || !end) return;
        segment[0]?.copyFrom(start.position);
        segment[1]?.copyFrom(end.position);
      });
      CreateLineSystem(visual.bones.name, {
        lines: visual.bonePoints,
        instance: visual.bones,
      }, this.scene);
    }
    for (const [handedness, visual] of this.visuals) {
      if (!present.has(handedness)) visual.root.setEnabled(false);
    }
  }

  // Pinch feedback: the pinching hand burns brighter; the hue never changes.
  setPinching(handedness: Handedness, pinching: boolean): void {
    const visual = this.visuals.get(handedness);
    visual?.material.emissiveColor.copyFrom(
      visual.baseColor.scale(pinching ? 0.9 : 0.35));
  }
}
