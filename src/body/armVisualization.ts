// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// 3D visualization of the tracked arms as PURE LINE WORK — no joint
// spheres anywhere, and NO WRIST JOINT: the palm is attached along the
// forearm, so each arm draws as a shoulder–elbow–palm bone line with no
// vertex at the wrist. There is NO hand or finger drawing at all — the app
// deliberately tracks no hands (a playing grip wrapped around an
// instrument is exactly what a hand model loses), so the figure ends at
// the palm. Built from scene-space ArmPose frames (never raw tracker
// output). Visuals exist for both sides (left cyan, right amber); WHICH
// arms appear is the caller's policy — main.ts passes every remembered
// arm, so both show. A coasted (obscured) arm renders as a ghost — the
// lines fade. Meshes are created once and repositioned per frame; an arm
// that leaves tracking is disabled, not disposed. This module also owns
// the one landmark-to-world mapping shared by everything that renders at
// tracked positions.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { ArmPose, ScenePoint, Side } from '../tracking/bodyPose';

// Scene units spanned by the camera view's height; width follows the video's
// aspect ratio so bodies keep their on-camera proportions.
export const VIEW_HEIGHT = 7;

// Nothing tracked ever comes nearer the camera than this plane: tracked x/y
// are already camera-projected image coordinates (which is why the render
// camera is ORTHOGRAPHIC — a perspective camera would re-project depth into
// a second magnification), so depth only orders what draws in front; this
// bound keeps a noisy depth from ever crossing the near plane (the same
// clearance the tracked horn's far end keeps).
export const NEAREST_Z = -VIEW_HEIGHT / 2;

// The one scene placement of a tracked point, shared by everything that
// renders at tracked positions (arms, face).
export function landmarkToWorld(point: ScenePoint, aspect: number, out: Vector3): Vector3 {
  const width = VIEW_HEIGHT * aspect;
  return out.set(point.x * width, point.y * VIEW_HEIGHT,
    Math.max(point.z * width, NEAREST_Z));
}

// Bone line layout: shoulder→elbow and elbow→palm.
const ARM_SEGMENTS = 2;
const GHOST_BONE_ALPHA = 0.25;
const ARM_COLORS: Record<Side, string> = {
  left: '#4fd9e0',
  right: '#ffc83d',
};

interface ArmVisual {
  root: TransformNode;
  bones: LinesMesh;
  bonePoints: Vector3[][];
  shoulderWorld: Vector3;
  elbowWorld: Vector3;
  palmWorld: Vector3;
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
    const bonePoints = Array.from(
      { length: ARM_SEGMENTS }, () => [new Vector3(), new Vector3()]);
    const bones = CreateLineSystem(`arm-${side}-bones`, {
      lines: bonePoints, updatable: true,
    }, this.scene);
    bones.parent = root;
    bones.color = Color3.FromHexString(ARM_COLORS[side]);
    bones.isPickable = false;
    return {
      root, bones, bonePoints,
      shoulderWorld: new Vector3(),
      elbowWorld: new Vector3(),
      palmWorld: new Vector3(),
    };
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
      const shoulderWorld = landmarkToWorld(arm.shoulder, aspect, visual.shoulderWorld);
      const elbowWorld = landmarkToWorld(arm.elbow, aspect, visual.elbowWorld);
      const palmWorld = landmarkToWorld(arm.palm, aspect, visual.palmWorld);
      visual.bonePoints[0]?.[0]?.copyFrom(shoulderWorld);
      visual.bonePoints[0]?.[1]?.copyFrom(elbowWorld);
      // NO WRIST JOINT: the palm is attached along the forearm, so the arm
      // line runs elbow → palm directly, with no vertex at the wrist.
      visual.bonePoints[1]?.[0]?.copyFrom(elbowWorld);
      visual.bonePoints[1]?.[1]?.copyFrom(palmWorld);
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
