// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// 3D visualization of the tracked arms: elbow, wrist and palm joints with a
// two-segment elbow–wrist–palm bone line per side, built from scene-space
// ArmPose frames (never raw tracker output). Left is always cyan, right
// always gold. A coasted (obscured) arm renders as a ghost — the bones and
// inner joints fade while the palm stays bright, since the palm is what
// keeps being tracked through the occlusion. Meshes are created once and
// repositioned per frame; an arm that leaves tracking is disabled, not
// disposed. This module also owns the one landmark-to-world mapping shared
// by everything that renders at tracked positions.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { ArmPose, ScenePoint, Side } from '../tracking/bodyPose';
import { ARM_POINT_KEYS } from '../tracking/bodyPose';

// Scene units spanned by the camera view's height; width follows the video's
// aspect ratio so bodies keep their on-camera proportions.
export const VIEW_HEIGHT = 7;

// The one scene placement of a tracked point, shared by everything that
// renders at tracked positions (arms, face, the trumpet).
export function landmarkToWorld(point: ScenePoint, aspect: number, out: Vector3): Vector3 {
  const width = VIEW_HEIGHT * aspect;
  return out.set(point.x * width, point.y * VIEW_HEIGHT, point.z * width);
}

const JOINT_DIAMETERS: Record<(typeof ARM_POINT_KEYS)[number], number> = {
  elbow: 0.2,
  wrist: 0.16,
  palm: 0.24,
};
const GHOST_JOINT_VISIBILITY = 0.3;
const GHOST_BONE_ALPHA = 0.25;
const ARM_COLORS: Record<Side, string> = {
  left: '#4fd9e0',
  right: '#ffc83d',
};

interface ArmVisual {
  root: TransformNode;
  joints: Record<(typeof ARM_POINT_KEYS)[number], Mesh>;
  bones: LinesMesh;
  bonePoints: Vector3[][];
}

export class ArmVisualization {
  private visuals = new Map<Side, ArmVisual>();

  constructor(private scene: Scene) {
    (['left', 'right'] as const).forEach(side => {
      this.visuals.set(side, this.createArm(side));
    });
  }

  private createArm(side: Side): ArmVisual {
    const root = new TransformNode(`arm-${side}`, this.scene);
    root.setEnabled(false);
    const baseColor = Color3.FromHexString(ARM_COLORS[side]);
    const material = new StandardMaterial(`arm-${side}-material`, this.scene);
    material.diffuseColor = baseColor;
    material.emissiveColor = baseColor.scale(0.35);
    material.specularColor = Color3.Black();
    const joints = Object.fromEntries(ARM_POINT_KEYS.map(key => {
      const joint = CreateSphere(`arm-${side}-${key}`, {
        diameter: JOINT_DIAMETERS[key], segments: 8,
      }, this.scene);
      joint.parent = root;
      joint.material = material;
      joint.isPickable = false;
      return [key, joint];
    })) as ArmVisual['joints'];
    const bonePoints = [0, 1].map(() => [new Vector3(), new Vector3()]);
    const bones = CreateLineSystem(`arm-${side}-bones`, {
      lines: bonePoints, updatable: true,
    }, this.scene);
    bones.parent = root;
    bones.color = baseColor;
    bones.isPickable = false;
    return { root, joints, bones, bonePoints };
  }

  // Repositions both arms from this frame's poses; arms absent from the
  // frame are hidden. `aspect` is the video's width/height.
  update(arms: ArmPose[], aspect: number): void {
    const present = new Set<Side>();
    for (const arm of arms) {
      const visual = this.visuals.get(arm.side);
      if (!visual) continue;
      present.add(arm.side);
      visual.root.setEnabled(true);
      const ghost = arm.coasted === true;
      for (const key of ARM_POINT_KEYS) {
        const joint = visual.joints[key];
        landmarkToWorld(arm[key], aspect, joint.position);
        joint.visibility = ghost && key !== 'palm' ? GHOST_JOINT_VISIBILITY : 1;
      }
      visual.bonePoints[0]?.[0]?.copyFrom(visual.joints.elbow.position);
      visual.bonePoints[0]?.[1]?.copyFrom(visual.joints.wrist.position);
      visual.bonePoints[1]?.[0]?.copyFrom(visual.joints.wrist.position);
      visual.bonePoints[1]?.[1]?.copyFrom(visual.joints.palm.position);
      visual.bones.alpha = ghost ? GHOST_BONE_ALPHA : 1;
      CreateLineSystem(visual.bones.name, {
        lines: visual.bonePoints, instance: visual.bones,
      }, this.scene);
    }
    for (const [side, visual] of this.visuals) {
      if (!present.has(side)) visual.root.setEnabled(false);
    }
  }
}
