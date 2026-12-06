// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// A gold CYLINDER aligned with the MOST CONFIDENT HAND THAT CAN BE SEEN:
// among this frame's poses, the arm with the highest `handConfidence`
// (the tracker's visibility-based hand score) that is NOT coasted and NOT
// at zero confidence — a coasted prediction or a memory-ridden wrist is
// not a seen hand. The cylinder's axis starts AT the tracked mouth and
// runs toward that hand's palm — ROTATED ONTO THE DETECTED TUBE while the
// tube tracker sees one (the closest long tube emanating from the mouth
// toward the hands), straight THROUGH the palm otherwise — and the
// cylinder is LARGE ENOUGH TO
// CONTAIN A 24-INCH-LONG, 3-INCH-RADIUS INSTRUMENT: its dimensions come
// from the EAR RULER (an adult ear-to-ear span is about 5.5 inches, so the
// instrument is 4.4 ear spans long with a 0.55-span radius, and camera
// distance cancels), the length stretching past that floor to
// THROUGH_HAND_FACTOR × the mouth→palm reach whenever the hand is far
// enough — the hand holds the instrument about a THIRD of the way along,
// so the palm sits at 1/THROUGH_HAND_FACTOR of the length. Built from
// scene-space poses and the FacePose (never raw tracker output); both
// endpoints go through landmarkToWorld, the one scene placement of a
// tracked point. Hidden without a face, without a seen hand, or on a
// degenerate ear span or axis. One mesh, created once and reposed per
// frame.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { ArmPose, FacePose } from '../tracking/bodyPose';
import {
  FACE_LEFT_EAR, FACE_RIGHT_EAR, mostConfidentHand,
} from '../tracking/bodyPose';
import type { TubeFit } from '../tracking/tubeTracker';
import { landmarkToWorld } from './armVisualization';

// The instrument the cylinder must CONTAIN — 24 inches long, 3 inches in
// radius — measured by the ear ruler: an adult ear-to-ear span is about
// 5.5 inches, so 24 inches is 4.4 ear spans and a 3-inch radius is 0.55.
export const INSTRUMENT_LENGTH_EAR_SPANS = 4.4;
export const INSTRUMENT_RADIUS_EAR_SPANS = 0.55;
// The hand holds the instrument about A THIRD of the way along, so the
// palm sits at 1/THROUGH_HAND_FACTOR of the cylinder's length: when the
// hand reaches farther than the instrument floor covers, the length grows
// to keep the palm there — the axis always passes THROUGH the hand with
// two thirds of the cylinder beyond it.
export const THROUGH_HAND_FACTOR = 3;
const CYLINDER_COLOR = '#d9a441';
const CYLINDER_ALPHA = 0.55;
// Floor for the ear span and the mouth→palm reach, in world units: a
// shorter one is degenerate geometry, not a drawable cylinder.
const MIN_WORLD_SPAN = 1e-3;

export class HandCylinder {
  private mesh: Mesh;
  private material: StandardMaterial;
  private orientation = new Quaternion();
  private mouthWorld = new Vector3();
  private palmWorld = new Vector3();
  private rightEarWorld = new Vector3();
  private leftEarWorld = new Vector3();
  private axis = new Vector3();

  constructor(scene: Scene) {
    // A unit cylinder (height 1, diameter 1), y-aligned: per frame it is
    // scaled to the measured length and radius, rotated onto the
    // mouth→palm axis, and centered halfway along that axis.
    this.mesh = CreateCylinder('hand-cylinder', { height: 1, diameter: 1 }, scene);
    this.material = new StandardMaterial('hand-cylinder-material', scene);
    // Emissive and unlit, like the line work: the scene light never shades
    // the tracked figure.
    this.material.emissiveColor = Color3.FromHexString(CYLINDER_COLOR);
    this.material.disableLighting = true;
    this.material.alpha = CYLINDER_ALPHA;
    this.mesh.material = this.material;
    this.mesh.isPickable = false;
    this.mesh.rotationQuaternion = this.orientation;
    this.mesh.setEnabled(false);
  }

  // Reposes the cylinder from this frame's face and arm poses, plus the
  // detected tube fit (null or unseen falls back to the pure geometric
  // aim). `aspect` is the video's width/height.
  update(
    face: FacePose | null, arms: readonly ArmPose[], aspect: number,
    tube: TubeFit | null = null,
  ): void {
    const hand = mostConfidentHand(arms);
    const rightEar = face?.keypoints[FACE_RIGHT_EAR];
    const leftEar = face?.keypoints[FACE_LEFT_EAR];
    if (!face || !hand || !rightEar || !leftEar) {
      this.mesh.setEnabled(false);
      return;
    }
    const earSpan = Vector3.Distance(
      landmarkToWorld(rightEar, aspect, this.rightEarWorld),
      landmarkToWorld(leftEar, aspect, this.leftEarWorld));
    const mouth = landmarkToWorld(face.mouth, aspect, this.mouthWorld);
    const palm = landmarkToWorld(hand.palm, aspect, this.palmWorld);
    this.axis.copyFrom(palm).subtractInPlace(mouth);
    const reach = this.axis.length();
    if (!(earSpan > MIN_WORLD_SPAN) || !(reach > MIN_WORLD_SPAN)) {
      this.mesh.setEnabled(false);
      return;
    }
    this.axis.scaleInPlace(1 / reach);
    // THE DETECTED TUBE rotates the aim, pivoting at the mouth: the fit's
    // angle is the same numeric planar rotation in world axes as in the
    // image (both frames scale x by the video's aspect, and world negates
    // both image axes — itself a rotation, which commutes). Depth is
    // untouched; the rotation preserves the planar magnitude, so the axis
    // stays unit length.
    if (tube?.seen) {
      const cos = Math.cos(tube.angle);
      const sin = Math.sin(tube.angle);
      const rotatedX = this.axis.x * cos - this.axis.y * sin;
      const rotatedY = this.axis.x * sin + this.axis.y * cos;
      this.axis.x = rotatedX;
      this.axis.y = rotatedY;
    }
    Quaternion.FromUnitVectorsToRef(Vector3.UpReadOnly, this.axis, this.orientation);
    // Never shorter than the 24-inch instrument, and always reaching past
    // the hand that holds it.
    const length = Math.max(
      reach * THROUGH_HAND_FACTOR, earSpan * INSTRUMENT_LENGTH_EAR_SPANS);
    const diameter = earSpan * INSTRUMENT_RADIUS_EAR_SPANS * 2;
    this.mesh.scaling.set(diameter, length, diameter);
    // Centered halfway along the axis, so one end sits exactly at the
    // mouth and the chosen palm lies on the axis at its measured reach.
    this.mesh.position.copyFrom(mouth);
    this.axis.scaleAndAddToRef(length / 2, this.mesh.position);
    this.mesh.setEnabled(true);
  }
}
