// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// 3D visualization of the tracked arms as PURE LINE WORK — no joint
// spheres anywhere: a shoulder–elbow–wrist–palm bone line, and the hand as
// lines. When the pose carries the full 21-landmark tracked hand, all five
// fingers are drawn with their phalanges and the palm web
// (HAND_CONNECTIONS); without it, a simple glyph stands in — palm→index,
// palm→pinky, wrist→thumb. Built
// from scene-space ArmPose frames (never raw tracker output). Visuals exist for both sides (left
// cyan, right amber); WHICH arms appear is the caller's policy — main.ts
// passes every remembered arm, so both show.
// A coasted (obscured) arm renders as a ghost — the lines fade.
// Meshes are created once and
// repositioned per frame; an arm that leaves tracking is disabled, not
// disposed. This module also owns the one landmark-to-world mapping shared
// by everything that renders at tracked positions.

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
// are already camera-projected image coordinates, so letting a noisy depth
// carry a point toward the render camera magnifies it a second time — a
// face or hand balloons until it fills the frame and clips the near plane.
// Depth keeps its ordering and parallax up to this bound (the same
// clearance the trumpet bell keeps).
export const NEAREST_Z = -VIEW_HEIGHT / 2;

// The one scene placement of a tracked point, shared by everything that
// renders at tracked positions (arms, face).
export function landmarkToWorld(point: ScenePoint, aspect: number, out: Vector3): Vector3 {
  const width = VIEW_HEIGHT * aspect;
  return out.set(point.x * width, point.y * VIEW_HEIGHT,
    Math.max(point.z * width, NEAREST_Z));
}

// The Hand Landmarker's 21-landmark skeleton: thumb, index, middle, ring,
// and pinky phalange chains plus the palm web.
const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];
// Bone line layout: three arm segments, three simple-glyph finger segments,
// then one segment per hand connection.
const ARM_SEGMENTS = 3;
const GLYPH_SEGMENTS = 3;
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
  wristWorld: Vector3;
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
      { length: ARM_SEGMENTS + GLYPH_SEGMENTS + HAND_CONNECTIONS.length },
      () => [new Vector3(), new Vector3()]);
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
      wristWorld: new Vector3(),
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
      const wristWorld = landmarkToWorld(arm.wrist, aspect, visual.wristWorld);
      const palmWorld = landmarkToWorld(arm.palm, aspect, visual.palmWorld);
      visual.bonePoints[0]?.[0]?.copyFrom(shoulderWorld);
      visual.bonePoints[0]?.[1]?.copyFrom(elbowWorld);
      visual.bonePoints[1]?.[0]?.copyFrom(elbowWorld);
      visual.bonePoints[1]?.[1]?.copyFrom(wristWorld);
      visual.bonePoints[2]?.[0]?.copyFrom(wristWorld);
      visual.bonePoints[2]?.[1]?.copyFrom(palmWorld);
      // The hand — pure lines: the full 21-landmark skeleton when tracked,
      // the simple glyph otherwise; whichever is unused collapses onto the
      // palm so its zero-length lines draw nothing.
      const fullHand = arm.hand && arm.hand.length >= 21 ? arm.hand : null;
      const collapse = (segment: number) => {
        visual.bonePoints[segment]?.[0]?.copyFrom(palmWorld);
        visual.bonePoints[segment]?.[1]?.copyFrom(palmWorld);
      };
      const fingerLine = (segment: number, start: Vector3, finger: ScenePoint) => {
        visual.bonePoints[segment]?.[0]?.copyFrom(start);
        const end = visual.bonePoints[segment]?.[1];
        if (end) landmarkToWorld(finger, aspect, end);
      };
      if (fullHand) {
        for (let segment = 0; segment < GLYPH_SEGMENTS; segment++) {
          collapse(ARM_SEGMENTS + segment);
        }
        HAND_CONNECTIONS.forEach(([from, to], connection) => {
          const segment = ARM_SEGMENTS + GLYPH_SEGMENTS + connection;
          const start = fullHand[from];
          const end = fullHand[to];
          const line = visual.bonePoints[segment];
          if (!start || !end || !line?.[0] || !line[1]) {
            collapse(segment);
            return;
          }
          landmarkToWorld(start, aspect, line[0]);
          landmarkToWorld(end, aspect, line[1]);
        });
      } else {
        fingerLine(3, palmWorld, arm.index);
        fingerLine(4, palmWorld, arm.pinky);
        fingerLine(5, wristWorld, arm.thumb);
        for (let connection = 0; connection < HAND_CONNECTIONS.length; connection++) {
          collapse(ARM_SEGMENTS + GLYPH_SEGMENTS + connection);
        }
      }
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
