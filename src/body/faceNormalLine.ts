// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE FACE-NORMAL LINE — all that remains of the instrument drawing after
// EVERY piece of instrument detection was removed (the geometric trumpet
// and its valve-press detection, the horn-line detector, the gold
// enclosing cylinder, the valve reader's comb, and finally the tube
// tracker's pixel detection with its lime reference line, gold instrument
// box, finger-region sphere, holding-hand gating, and aim calibration:
// none of it worked reliably): a magenta line out of the delivered mouth
// (the calibrated lips — see MouthCalibration in bodyPose.ts) along the
// PROJECTED facing direction (faceNormal in bodyPose.ts — pure face
// geometry recovered from the rigid five-landmark head template, no
// pixel measurement, pitched down toward the chin by the fixed
// head-relative angle and clamped never to point above that angle below
// the horizontal), STEADIED here across frames before it shapes the
// line — a slack cone that stationary jitter never escapes, then an
// exponential blend (the first sample snaps, reset() forgets). THE LINE FOLLOWS THE FACE NORMAL TO THE
// GRIPPING HAND: no hand ever steers its ANCHOR or its ANGLE — the
// GRIPPING HAND ENDS IT: the drawn line runs out to the gripping
// palm's PROJECTION onto its own direction (aimHand in bodyPose.ts — the
// qualifying hand nearest the mouth — its SIDE remembered, so an obscured
// hand, coasted or memory-ridden, still ends the line where the
// still-tracked arm holds it; reset() forgets the side on camera stop),
// spanning mouthpiece to grip. A small magenta SPHERE (a mouthpiece-rim's
// width on the ear ruler) rides the line's anchor, SEEKING THE
// MOUTHPIECE: the scan's measured contact when the pipe is found, else
// the delivered mouth (the calibrated lips). Without a locatable grip a
// found pipe draws the FULL reach on the ear ruler, and when the scan
// finds nothing the geometric prior stands: the line leaves the lips on
// the pure pitched normal and the planar part's UNNORMALIZED length
// (NORMAL_LINE_EAR_SPANS at full profile, on the ear ruler) reads the
// head's tilt, collapsing toward nothing as the face turns to the camera
// (the built-in downward pitch keeps a small stub even then). Built from
// the FacePose and ArmPoses alone (never raw tracker output); tracked
// points go through landmarkToWorld, the one scene placement of a tracked
// point. Hidden without a face, a usable ear span, or a drawable planar
// direction. One line system, created once and reposed per frame, never
// rebuilt.

import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { ArmPose, FacePose, Side } from '../tracking/bodyPose';
import {
  aimHand, faceNormal, FACE_LEFT_EAR, FACE_RIGHT_EAR,
} from '../tracking/bodyPose';
import type { PipeAim } from '../tracking/tubeFollower';
import { landmarkToWorld } from './armVisualization';
import type { AimLine } from './armVisualization';

// Magenta: the face's own pointing.
const NORMAL_COLOR = '#ff5ad1';
// Floor for the ear span (and the drawn planar length), in world units: a
// shorter one is degenerate geometry, not a ruler.
const MIN_WORLD_SPAN = 1e-3;
// The line's length at FULL profile, on the ear ruler (an adult ear-to-ear
// span is about 5.5 inches; camera distance cancels); the drawn line is
// this scaled by the normal's planar magnitude, so it reads the tilt —
// except along a FOUND PIPE, which draws this full reach unscaled: the
// line follows the pipe.
const NORMAL_LINE_EAR_SPANS = 2;
// The contact sphere's diameter on the ear ruler: a trumpet mouthpiece rim
// is about an inch across, an ear-to-ear span about 5.5.
const CONTACT_SPHERE_EAR_SPANS = 1 / 5.5;
// The drawn facing is STEADIED across frames before it shapes the line:
// it is a derived direction (differences of stabilized keypoints over
// sub-ear-span levers), so residual keypoint jitter amplifies into
// visible swing at the tip of a two-ear-span line. The app's
// stabilize-then-smooth pattern, here on the unit sphere: a SLACK ROPE
// first — jitter inside this cone never moves the held direction AT ALL,
// and larger motion drags it with at most the slack as angular lag —
// then a fixed per-frame exponential blend toward the slack-held
// direction, renormalized to unit so the planar magnitude keeps reading
// the tilt (the first sample snaps; reset() forgets both). A still head
// draws a frozen line; a real turn passes within a few frames, trailing
// by at most the slack. Only the geometric prior is steadied — a
// followed tube supplies its own steadied aim.
const NORMAL_SLACK_RADIANS = (4 * Math.PI) / 180;
const NORMAL_SMOOTH_BLEND = 0.3;

export class FaceNormalLine {
  private line: LinesMesh;
  private sphere: Mesh;
  private points = [[new Vector3(), new Vector3()]];
  private anchorWorld = new Vector3();
  private palmWorld = new Vector3();
  private rightEarWorld = new Vector3();
  private leftEarWorld = new Vector3();
  // THE GRIPPING SIDE, remembered from the last aim hand seen, so an
  // obscured hand (coasted, memory-ridden — no aim hand) still ends the
  // line at that arm's landmark-placed palm.
  private side: Side | null = null;
  // The slack rope's held unit facing, and the blend's behind it
  // (steadyNormal — see NORMAL_SLACK_RADIANS).
  private ropeNormal: { x: number; y: number; z: number } | null = null;
  private smoothedNormal: { x: number; y: number; z: number } | null = null;

  constructor(scene: Scene) {
    this.line = CreateLineSystem('face-normal-line', {
      lines: this.points, updatable: true,
    }, scene);
    this.line.color = Color3.FromHexString(NORMAL_COLOR);
    this.line.isPickable = false;
    this.line.setEnabled(false);
    // THE CONTACT SPHERE: marks the resolved mouthpiece-lips contact; one
    // unit mesh created once, scaled to the ear ruler per frame.
    this.sphere = CreateSphere('mouthpiece-contact', { diameter: 1 }, scene);
    const material = new StandardMaterial('mouthpiece-contact-material', scene);
    material.emissiveColor = Color3.FromHexString(NORMAL_COLOR);
    material.disableLighting = true;
    this.sphere.material = material;
    this.sphere.isPickable = false;
    this.sphere.setEnabled(false);
  }

  private hide(): void {
    this.line.setEnabled(false);
    this.sphere.setEnabled(false);
  }

  // Forgets the remembered gripping side and the steadied facing (camera
  // stop: the horn is down).
  reset(): void {
    this.side = null;
    this.ropeNormal = null;
    this.smoothedNormal = null;
  }

  // The slack rope, then the blend (see NORMAL_SLACK_RADIANS): returns
  // the steadied unit facing.
  private steadyNormal(
    measured: { x: number; y: number; z: number },
  ): { x: number; y: number; z: number } {
    let rope = this.ropeNormal;
    if (!rope) {
      rope = { x: measured.x, y: measured.y, z: measured.z };
      this.ropeNormal = rope;
    } else {
      const dot = Math.min(1, Math.max(-1,
        rope.x * measured.x + rope.y * measured.y + rope.z * measured.z));
      const angle = Math.acos(dot);
      if (angle > NORMAL_SLACK_RADIANS) {
        // Rotate the held direction toward the measurement by the excess
        // over the slack (a spherical interpolation), so it trails real
        // motion by at most the slack; an antipodal measurement snaps.
        const sinAngle = Math.sin(angle);
        const keep = sinAngle > 1e-9
          ? Math.sin(NORMAL_SLACK_RADIANS) / sinAngle : 0;
        const take = sinAngle > 1e-9
          ? Math.sin(angle - NORMAL_SLACK_RADIANS) / sinAngle : 1;
        rope.x = rope.x * keep + measured.x * take;
        rope.y = rope.y * keep + measured.y * take;
        rope.z = rope.z * keep + measured.z * take;
        const norm = Math.hypot(rope.x, rope.y, rope.z);
        if (norm > 1e-9) {
          rope.x /= norm;
          rope.y /= norm;
          rope.z /= norm;
        }
      }
    }
    let held = this.smoothedNormal;
    if (!held) {
      held = { x: rope.x, y: rope.y, z: rope.z };
      this.smoothedNormal = held;
    } else {
      held.x += (rope.x - held.x) * NORMAL_SMOOTH_BLEND;
      held.y += (rope.y - held.y) * NORMAL_SMOOTH_BLEND;
      held.z += (rope.z - held.z) * NORMAL_SMOOTH_BLEND;
      const norm = Math.hypot(held.x, held.y, held.z);
      if (norm > 1e-9) {
        held.x /= norm;
        held.y /= norm;
        held.z /= norm;
      }
    }
    return held;
  }

  // Reposes the line from this frame's face and arm poses. `aspect` is
  // the video's width/height; `pipe`, when given, is THE FOLLOWED TUBE
  // (the tube follower's held aim): its measured contact moves the line's
  // anchor along the lip column and its angle pivots the line onto the
  // tube, drawn at the FULL reach — the line follows the tube to the
  // gripping hand. Without one the geometric prior stands: the mouth and
  // the projected face normal, the planar length reading the head's
  // tilt. The gripping hand among `arms` only ENDS the line. Returns the
  // drawn INSTRUMENT LINE (world anchor and unit planar direction) for
  // the arm visualization to extend onto — null whenever the line is
  // hidden.
  update(
    face: FacePose | null, arms: readonly ArmPose[], aspect: number,
    pipe: PipeAim | null = null,
  ): AimLine | null {
    const rightEar = face?.keypoints[FACE_RIGHT_EAR];
    const leftEar = face?.keypoints[FACE_LEFT_EAR];
    if (!face || !rightEar || !leftEar) {
      this.hide();
      return null;
    }
    const earSpan = Vector3.Distance(
      landmarkToWorld(rightEar, aspect, this.rightEarWorld),
      landmarkToWorld(leftEar, aspect, this.leftEarWorld));
    // The projected normal's planar part (in aspect-corrected scene axes —
    // exactly the world render axes) scales the full-profile reach: the
    // drawn length reads the head's tilt — except along a FOLLOWED TUBE,
    // which draws the full reach unscaled: the line follows the tube.
    const measured = earSpan > MIN_WORLD_SPAN
      ? faceNormal(face, aspect)
      : null;
    // Steady the measured facing: the slack cone, then the blend (see
    // NORMAL_SLACK_RADIANS).
    const normal = measured ? this.steadyNormal(measured) : null;
    const planar = normal ? Math.hypot(normal.x, normal.y) : 0;
    let length = planar * NORMAL_LINE_EAR_SPANS * earSpan;
    const pipeNorm = pipe ? Math.hypot(pipe.dirX, pipe.dirY) : 0;
    const pipeDir = pipe && pipeNorm > 1e-6
      ? { x: pipe.dirX / pipeNorm, y: pipe.dirY / pipeNorm }
      : null;
    if (!(earSpan > MIN_WORLD_SPAN) ||
        (!pipeDir && (!normal || !(length > MIN_WORLD_SPAN)))) {
      this.hide();
      return null;
    }
    // THE GEOMETRIC PRIOR: out of the delivered mouth (the calibrated
    // lips) along the projected normal — unless the followed tube moves
    // the contact and the angle onto the measured pipe. NO HAND EVER
    // STEERS THE LINE.
    let aimAnchor = face.mouth;
    let dirX = pipeDir ? pipeDir.x : (normal?.x ?? 0) / (planar || 1);
    let dirY = pipeDir ? pipeDir.y : (normal?.y ?? 0) / (planar || 1);
    if (pipeDir && pipe) {
      aimAnchor = pipe.anchor;
      length = NORMAL_LINE_EAR_SPANS * earSpan;
    }
    // THE GRIPPING HAND (the aim hand when one is seen, its SIDE
    // remembered so an obscured hand — coasted, memory-ridden — still
    // counts): it never steers the line, only ENDS the drawn line below.
    const hand = aimHand(face, arms, aspect);
    if (hand) this.side = hand.side;
    const grip = hand ?? (this.side === null ? null :
      arms.find(arm => arm.side === this.side) ?? null);
    const anchor = landmarkToWorld(aimAnchor, aspect, this.anchorWorld);
    // THE CONTACT SPHERE rides the final anchor — where the mouthpiece
    // presses on the face: the delivered mouth (the calibrated lips).
    this.sphere.position.copyFrom(anchor);
    this.sphere.scaling.setAll(CONTACT_SPHERE_EAR_SPANS * earSpan);
    this.sphere.setEnabled(true);
    // THE LINE ENDS AT THE GRIPPING HAND: the hand never steers the anchor
    // or angle — it only ends the line at the palm's projection.
    let drawnLength = length;
    if (grip) {
      const palm = landmarkToWorld(grip.palm, aspect, this.palmWorld);
      const along = (palm.x - anchor.x) * dirX + (palm.y - anchor.y) * dirY;
      if (along > MIN_WORLD_SPAN) drawnLength = along;
    }
    const points = this.points[0];
    if (points) {
      points[0]?.copyFrom(anchor);
      points[1]?.set(anchor.x + dirX * drawnLength,
        anchor.y + dirY * drawnLength, anchor.z);
    }
    CreateLineSystem('face-normal-line', {
      lines: this.points, instance: this.line,
    });
    this.line.setEnabled(true);
    return { x: anchor.x, y: anchor.y, dirX, dirY };
  }
}
